use std::collections::BTreeMap;
use std::sync::Arc;

use axum::http::{HeaderMap, HeaderValue, StatusCode};
use dkls23_secp256k1::{compute_btc_address, compute_eth_address, compute_tron_address};
use hmac::{Hmac, KeyInit, Mac};
use k256::ecdsa::VerifyingKey;
use sha2::{Digest, Sha256};
use tempfile::TempDir;

use wayones_custody_signer::api::{build_gateway_router, process_gateway_sign, serve_router, GatewayAppState};
use wayones_custody_signer::config::{
    GatewayConfig, PeerDaemonConfig, PeerEndpointConfig, SecretHexString, TlsMaterialPaths,
};
use wayones_custody_signer::mpc::{
    derive_child_from_package, derive_public_bundle, export_account_extended_pubkey,
    run_complete_share_refresh, run_dkg_ceremony, run_lost_peer_repair_and_refresh,
    sign_digest_with_party_quorum,
};
use wayones_custody_signer::peer::{build_peer_router, InProcessPeerTransport, PeerDaemonState};
use wayones_custody_signer::policy::{
    compute_canonical_signing_intent_digest, verify_low_s_and_pubkey, verify_signing_intent_policy,
    CustodySigningPolicyContext, CustodyUtxoInputSpec, CustodyUtxoOutputSpec,
    GatewaySignRequest, SigningIntentContract,
};
use wayones_custody_signer::share_store::{
    party_compressed_pk_hex, seal_party_share, unseal_party_share, ShareKek,
};
use wayones_custody_signer::state::DurableState;
use wayones_custody_signer::transport::{HttpPeerTransport, PeerTransport};

type HmacSha256 = Hmac<Sha256>;

fn test_kek(byte: u8) -> ShareKek {
    ShareKek::from_bytes([byte; 32]).expect("valid test kek")
}

fn setup_sealed_3of3(dir: &TempDir, key_id: &str) -> (String, String, [u8; 32], Vec<ShareKek>, dkls23_secp256k1::PublicKeyPackage) {
    let (parties, pkg) = run_dkg_ceremony(2, 3).expect("dkg 2-of-3 succeeds");
    let keks = vec![test_kek(0x11), test_kek(0x22), test_kek(0x33)];
    for (p, k) in parties.iter().zip(keks.iter()) {
        let share_dir = dir.path().join(format!("peer-{}", p.party_index.as_u8()));
        let path = share_dir.join(format!("{key_id}.party{}.sealed.json", p.party_index.as_u8()));
        seal_party_share(key_id, p, k, &path).expect("seal succeeds");
    }
    let pk_hex = party_compressed_pk_hex(&parties[0]);
    let eth = compute_eth_address(&parties[0].pk);
    let cc = parties[0].derivation_data.chain_code;
    (pk_hex, eth, cc, keks, pkg)
}

fn make_signed_headers(
    hmac_secret: &str,
    request_id: &str,
    idempotency_key: Option<&str>,
    intent_digest: &str,
    raw_body: &str,
    ts_offset_secs: i64,
) -> HeaderMap {
    let ts = (chrono::Utc::now().timestamp() + ts_offset_secs).to_string();
    let mut mac = <HmacSha256 as KeyInit>::new_from_slice(hmac_secret.as_bytes()).unwrap();
    mac.update(format!("{ts}.{request_id}.{intent_digest}.{raw_body}").as_bytes());
    let sig_hex = hex::encode(mac.finalize().into_bytes());

    let mut hdrs = HeaderMap::new();
    hdrs.insert("X-Wayones-Signer-Request-Id", HeaderValue::from_str(request_id).unwrap());
    hdrs.insert("X-Wayones-Signer-Timestamp", HeaderValue::from_str(&ts).unwrap());
    hdrs.insert("X-Wayones-Signer-Signature", HeaderValue::from_str(&sig_hex).unwrap());
    if let Some(idem) = idempotency_key {
        hdrs.insert("X-Wayones-Signer-Idempotency-Key", HeaderValue::from_str(idem).unwrap());
    }
    hdrs
}

fn build_erc20_intent(
    src_eth: &str,
    dest_eth: &str,
    key_id: &str,
    op_id: &str,
    amount: &str,
) -> SigningIntentContract {
    let clean_dest = dest_eth.trim().trim_start_matches("0x").to_lowercase();
    let amt_u128: u128 = amount.parse().unwrap();
    let mut amt_be = [0u8; 32];
    amt_be[16..32].copy_from_slice(&amt_u128.to_be_bytes());
    let calldata = format!(
        "0xa9059cbb{}{}{}",
        "0".repeat(24),
        clean_dest,
        hex::encode(amt_be)
    );
    let now = chrono::Utc::now();
    SigningIntentContract {
        request_id: Some(format!("req-{op_id}")),
        idempotency_key: Some(format!("idem-{op_id}")),
        key_id: Some(key_id.to_string()),
        operation_id: op_id.to_string(),
        operation_type: "WITHDRAWAL".to_string(),
        asset: "USDT".to_string(),
        network_code: "ERC20".to_string(),
        chain_id: Some(1),
        token_contract: Some("0xdAC17F958D2ee523a2206206994597C13D831ec7".to_string()),
        token_decimals: Some(6),
        source_hot_wallet_address: src_eth.to_string(),
        destination_address: dest_eth.to_string(),
        amount_base_units: amount.to_string(),
        max_fee_base_units: "5000000000000000".to_string(),
        tx_nonce: Some(42),
        nonce_or_utxo_digest: hex::encode(Sha256::digest(b"nonce-42")),
        approval_digest: hex::encode(Sha256::digest(b"approval-1")),
        expires_at_iso: (now + chrono::Duration::minutes(10)).to_rfc3339(),
        policy_context: Some(CustodySigningPolicyContext {
            initiator_user_id: None,
            wallet_id: None,
            usd_amount: Some(serde_json::Number::from(100)),
            per_tx_limit_usd: Some(serde_json::Number::from(5000)),
            daily_window_limit_usd: None,
            daily_spent_usd: None,
            dual_approval_threshold_usd: None,
            allowlisted_destinations: None,
            kyt_decision: Some("APPROVED".to_string()),
            kyt_outcome: Some("APPROVED".to_string()),
            kyt_screening_id: Some("11111111-1111-4111-8111-111111111111".to_string()),
            kyt_policy_version: Some("stage6-v1".to_string()),
            kyt_evaluated_at_iso: Some(now.to_rfc3339()),
            kyt_max_age_ms: Some(900_000),
            approvals: None,
            calldata_hex: Some(calldata),
            gas_parameters: Some(serde_json::json!({
                "type": 2,
                "gasLimit": "80000",
                "maxFeePerGas": "20000000000",
                "maxPriorityFeePerGas": "1500000000"
            })),
            utxo_inputs: None,
            utxo_outputs: None,
            psbt_base64: None,
            psbt_digest: None,
            tron_raw_data_hex: None,
            tron_contract_type: None,
            tron_metadata: None,
            derivation_index: None,
            derivation_path: None,
            expected_signer_public_key_hex: None,
        }),
    }
}

fn build_inprocess_gateway(
    dir: &TempDir,
    key_id: &str,
    keks: &[ShareKek],
    online_peers: &[u8],
    hmac_secret: &str,
) -> GatewayAppState {
    let peer_secret = "peer-shared-internal-auth-secret-32chars-minimum";
    let mut peer_map: BTreeMap<u8, Arc<PeerDaemonState>> = BTreeMap::new();
    let mut endpoints = Vec::new();
    for idx in 1..=3u8 {
        endpoints.push(PeerEndpointConfig {
            party_index: idx,
            base_url: format!("http://127.0.0.1:{}", 19100u16 + u16::from(idx)),
        });
        if online_peers.contains(&idx) {
            let cfg = PeerDaemonConfig {
                party_index: idx,
                listen_addr: format!("127.0.0.1:{}", 19100u16 + u16::from(idx)),
                peer_auth_secret: SecretHexString {
                    value: peer_secret.to_string(),
                },
                share_dir: dir.path().join(format!("peer-{idx}")),
                allowed_key_ids: vec![key_id.to_string()],
                state_db_path: dir.path().join(format!("peer-{idx}.db")),
                tls: None,
                production_mode: false,
            };
            let db = Arc::new(DurableState::open(&cfg.state_db_path).unwrap());
            peer_map.insert(idx, Arc::new(PeerDaemonState::new(&cfg, keks[(idx - 1) as usize].clone(), db)));
        }
    }

    let transport: Arc<dyn PeerTransport> = Arc::new(InProcessPeerTransport::new(peer_map));
    let gw_db = Arc::new(DurableState::open(&dir.path().join("gateway.db")).unwrap());
    let gw_cfg = GatewayConfig {
        listen_addr: "127.0.0.1:19000".to_string(),
        hmac_secret: SecretHexString {
            value: hmac_secret.to_string(),
        },
        peer_auth_secret: SecretHexString {
            value: peer_secret.to_string(),
        },
        allowed_key_ids: vec![key_id.to_string()],
        peers: endpoints,
        threshold_required: 2,
        max_timestamp_drift_secs: 60,
        max_body_bytes: 262_144,
        state_db_path: dir.path().join("gateway.db"),
        tls: None,
        allow_insecure_http_loopback: true,
        production_mode: false,
    };
    GatewayAppState {
        config: gw_cfg,
        db: gw_db,
        transport,
    }
}

#[test]
fn test_dkg_2of3_quorums_refresh_and_repair_recovery() {
    let (parties, pkg) = run_dkg_ceremony(2, 3).expect("dkg succeeds");
    let group_pk = parties[0].pk;
    let msg: [u8; 32] = Sha256::digest(b"wayones-quorum-check").into();

    // Every 2-of-3 quorum subset produces valid low-S ECDSA signature under group_pk
    for pair in [&[0usize, 1][..], &[0, 2], &[1, 2]] {
        let q = [&parties[pair[0]], &parties[pair[1]]];
        let (r, s, rid) = sign_digest_with_party_quorum(&q, msg, b"sid-q").expect("quorum sign succeeds");
        verify_low_s_and_pubkey(&msg, &r, &s, rid, &group_pk).expect("signature verifies");
    }

    // Less than threshold (1 peer) fails closed
    assert!(sign_digest_with_party_quorum(&[&parties[0]], msg, b"sid-1").is_err());

    // Complete Share Refresh rotates poly_points + PublicKeyPackage verifying_shares while keeping pk and chain_code identical
    let (refreshed, refreshed_pkg) = run_complete_share_refresh(&parties).expect("refresh succeeds");
    assert_eq!(refreshed[0].pk, group_pk);
    assert_eq!(refreshed[0].derivation_data.chain_code, parties[0].derivation_data.chain_code);
    assert_ne!(refreshed[0].poly_point, parties[0].poly_point);
    let (r, s, rid) = sign_digest_with_party_quorum(&[&refreshed[1], &refreshed[2]], msg, b"sid-ref")
        .expect("refreshed quorum signs");
    verify_low_s_and_pubkey(&msg, &r, &s, rid, &group_pk).expect("refreshed sig verifies");

    // Stale pre-refresh PublicKeyPackage must fail closed with ShareMismatch
    assert!(
        run_lost_peer_repair_and_refresh(&[&refreshed[0], &refreshed[2]], &pkg, 2)
            .unwrap_err()
            .contains("ShareMismatch")
    );

    // Simulate total loss of party 2, repair from {1, 3} against updated refreshed_pkg + refresh_complete
    let (repaired, repaired_pkg) =
        run_lost_peer_repair_and_refresh(&[&refreshed[0], &refreshed[2]], &refreshed_pkg, 2)
            .expect("repair + refresh succeeds");
    assert_eq!(repaired[1].party_index.as_u8(), 2);
    assert_eq!(repaired[1].pk, group_pk);
    assert_eq!(repaired_pkg.verifying_key(), &group_pk);
    let (r2, s2, rid2) = sign_digest_with_party_quorum(&[&repaired[0], &repaired[1]], msg, b"sid-rep")
        .expect("repaired peer 2 signs with peer 1");
    verify_low_s_and_pubkey(&msg, &r2, &s2, rid2, &group_pk).expect("repaired sig verifies");
}

#[test]
fn test_sealed_share_store_encryption_and_tamper_detection() {
    let dir = TempDir::new().unwrap();
    let (parties, _) = run_dkg_ceremony(2, 3).unwrap();
    let kek = test_kek(0x55);
    let path = dir.path().join("main-k1.party1.sealed.json");
    seal_party_share("main-k1", &parties[0], &kek, &path).expect("seal succeeds");

    // Correct unseal works
    let loaded = unseal_party_share(&path, 1, "main-k1", &kek).expect("unseal succeeds");
    assert_eq!(loaded.pk, parties[0].pk);
    assert_eq!(loaded.poly_point, parties[0].poly_point);

    // Raw file does not contain secret scalar hex or poly_point field
    let raw = std::fs::read_to_string(&path).unwrap();
    assert!(!raw.contains("poly_point"));
    assert!(!raw.contains("zero_share"));

    // Wrong KEK fails AEAD auth
    assert!(unseal_party_share(&path, 1, "main-k1", &test_kek(0x99)).is_err());
    // Wrong party index rejected
    assert!(unseal_party_share(&path, 2, "main-k1", &kek).is_err());
    // Wrong key id rejected
    assert!(unseal_party_share(&path, 1, "other-k", &kek).is_err());

    // Tampered ciphertext rejected
    let mutated = raw.replacen("\"version\": 1", "\"version\": 2", 1);
    std::fs::write(&path, mutated).unwrap();
    assert!(unseal_party_share(&path, 1, "main-k1", &kek).is_err());
}

#[test]
fn test_bip32_child_derivation_and_signing() {
    let (parties, pkg) = run_dkg_ceremony(2, 3).unwrap();
    let cc = parties[0].derivation_data.chain_code;

    for idx in [0u32, 1, 7, 42] {
        let b_party = derive_public_bundle(&parties[0], idx).unwrap();
        let b_pkg = derive_child_from_package(&pkg, idx, &cc).unwrap();
        assert_eq!(b_party.compressed_public_key_hex, b_pkg.compressed_public_key_hex);
        assert_eq!(b_party.eth_address, b_pkg.eth_address);
        assert_eq!(b_party.tron_address, b_pkg.tron_address);
        assert_eq!(b_party.btc_address, b_pkg.btc_address);

        let c1 = parties[0].derive_from_path(&format!("m/0/{idx}"), |pk| compute_eth_address(pk)).unwrap();
        let c3 = parties[2].derive_from_path(&format!("m/0/{idx}"), |pk| compute_eth_address(pk)).unwrap();
        let digest: [u8; 32] = Sha256::digest(format!("child-{idx}").as_bytes()).into();
        let (r, s, rid) = sign_digest_with_party_quorum(&[&c1, &c3], digest, format!("s-{idx}").as_bytes()).unwrap();
        verify_low_s_and_pubkey(&digest, &r, &s, rid, &c1.pk).unwrap();
        assert!(compute_tron_address(&c1.pk).starts_with('T'));
        assert!(compute_btc_address(&c1.pk).starts_with("bc1q"));
    }

    let xpub = export_account_extended_pubkey(&parties[0].pk, &cc, false).unwrap();
    let zpub = export_account_extended_pubkey(&parties[0].pk, &cc, true).unwrap();
    assert!(xpub.starts_with("xpub"));
    assert!(zpub.starts_with("zpub"));
}

#[test]
fn test_production_config_fails_closed_without_tls_and_mtls() {
    let dir = TempDir::new().unwrap();
    let bad_gw = GatewayConfig {
        listen_addr: "0.0.0.0:9000".to_string(),
        hmac_secret: SecretHexString { value: "a".repeat(40) },
        peer_auth_secret: SecretHexString { value: "b".repeat(40) },
        allowed_key_ids: vec!["k1".to_string()],
        peers: vec![
            PeerEndpointConfig { party_index: 1, base_url: "https://p1:9443".to_string() },
            PeerEndpointConfig { party_index: 2, base_url: "https://p2:9443".to_string() },
        ],
        threshold_required: 2,
        max_timestamp_drift_secs: 60,
        max_body_bytes: 262_144,
        state_db_path: dir.path().join("g.db"),
        tls: None,
        allow_insecure_http_loopback: false,
        production_mode: true,
    };
    assert_eq!(bad_gw.validate().unwrap_err(), "CUSTODY_PRODUCTION_REQUIRES_GATEWAY_TLS");

    let no_mtls_gw = GatewayConfig {
        tls: Some(TlsMaterialPaths {
            cert_pem_path: dir.path().join("c.pem"),
            key_pem_path: dir.path().join("k.pem"),
            client_ca_pem_path: None,
        }),
        ..bad_gw.clone()
    };
    assert_eq!(no_mtls_gw.validate().unwrap_err(), "CUSTODY_PRODUCTION_REQUIRES_MTLS_CLIENT_CA");

    let bad_peer = PeerDaemonConfig {
        party_index: 1,
        listen_addr: "0.0.0.0:9101".to_string(),
        peer_auth_secret: SecretHexString { value: "b".repeat(40) },
        share_dir: dir.path().to_path_buf(),
        allowed_key_ids: vec!["k1".to_string()],
        state_db_path: dir.path().join("p.db"),
        tls: None,
        production_mode: true,
    };
    assert_eq!(bad_peer.validate().unwrap_err(), "CUSTODY_PRODUCTION_REQUIRES_PEER_TLS");
}

#[tokio::test]
async fn test_gateway_adversarial_attacks_replay_failover_and_chains() {
    let dir = TempDir::new().unwrap();
    let key_id = "wayones-main-2026";
    let hmac_secret = "gateway-hmac-secret-at-least-32-bytes-long";
    let (_pk_hex, src_eth, _cc, keks, _pkg) = setup_sealed_3of3(&dir, key_id);

    // Peers 1 and 3 online, Peer 2 offline -> proves automatic quorum failover {1,3}
    let gw = build_inprocess_gateway(&dir, key_id, &keks, &[1, 3], hmac_secret);

    let dest_eth = "0x1111111111111111111111111111111111111111";
    let intent = build_erc20_intent(&src_eth, dest_eth, key_id, "wd-adversarial-1", "25000000");
    let digest = compute_canonical_signing_intent_digest(&intent);
    verify_signing_intent_policy(&intent, Some(&digest), chrono::Utc::now().timestamp_millis()).unwrap();

    let req_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-ok-1".to_string(),
        idempotency_key: Some("idem-ok-1".to_string()),
        key_id: key_id.to_string(),
        intent_digest: digest.clone(),
        intent: intent.clone(),
    })
    .unwrap();

    // 1. Tampered HMAC -> 401
    let mut bad_hdrs = make_signed_headers(hmac_secret, "req-ok-1", Some("idem-ok-1"), &digest, &req_body, 0);
    bad_hdrs.insert("X-Wayones-Signer-Signature", HeaderValue::from_static("0000000000000000000000000000000000000000000000000000000000000000"));
    let (st, _) = process_gateway_sign(&gw, &bad_hdrs, req_body.as_bytes()).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    // 2. Expired timestamp (> 60s) -> 401
    let exp_hdrs = make_signed_headers(hmac_secret, "req-ok-1", Some("idem-ok-1"), &digest, &req_body, -120);
    let (st, _) = process_gateway_sign(&gw, &exp_hdrs, req_body.as_bytes()).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    // 3. Valid request signs cleanly using failover quorum [1, 3]!
    let good_hdrs = make_signed_headers(hmac_secret, "req-ok-1", Some("idem-ok-1"), &digest, &req_body, 0);
    let (st, body_val) = process_gateway_sign(&gw, &good_hdrs, req_body.as_bytes()).await;
    assert_eq!(st, StatusCode::OK, "expected OK, got: {body_val:?}");
    assert_eq!(body_val["participatingPeers"], serde_json::json!([1, 3]));
    let first_tx_hash = body_val["txHash"].as_str().unwrap().to_string();
    assert!(first_tx_hash.starts_with("0x") && first_tx_hash.len() == 66);

    // 4. Request replay -> 409
    let (st, err_v) = process_gateway_sign(&gw, &good_hdrs, req_body.as_bytes()).await;
    assert_eq!(st, StatusCode::CONFLICT);
    assert_eq!(err_v["error"], "CUSTODY_GATEWAY_REQUEST_REPLAY_DETECTED");

    // 5. Idempotent retry with new request_id & same idempotency_key + digest -> returns identical envelope!
    let retry_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-retry-2".to_string(),
        idempotency_key: Some("idem-ok-1".to_string()),
        key_id: key_id.to_string(),
        intent_digest: digest.clone(),
        intent: intent.clone(),
    })
    .unwrap();
    let retry_hdrs = make_signed_headers(hmac_secret, "req-retry-2", Some("idem-ok-1"), &digest, &retry_body, 0);
    let (st, retry_val) = process_gateway_sign(&gw, &retry_hdrs, retry_body.as_bytes()).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(retry_val["txHash"], first_tx_hash);

    // 6. Idempotency conflict (different digest) -> 409
    let mut mutated_intent = intent.clone();
    mutated_intent.amount_base_units = "26000000".to_string();
    let mut_calldata = mutated_intent.policy_context.as_ref().unwrap().calldata_hex.clone().unwrap();
    let mut mutated2 = build_erc20_intent(&src_eth, dest_eth, key_id, "wd-adversarial-1", "26000000");
    mutated2.expires_at_iso = intent.expires_at_iso.clone();
    let _ = mut_calldata;
    let d_conf = compute_canonical_signing_intent_digest(&mutated2);
    let conf_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-conf-3".to_string(),
        idempotency_key: Some("idem-ok-1".to_string()),
        key_id: key_id.to_string(),
        intent_digest: d_conf.clone(),
        intent: mutated2,
    })
    .unwrap();
    let conf_hdrs = make_signed_headers(hmac_secret, "req-conf-3", Some("idem-ok-1"), &d_conf, &conf_body, 0);
    let (st, conf_v) = process_gateway_sign(&gw, &conf_hdrs, conf_body.as_bytes()).await;
    assert_eq!(st, StatusCode::CONFLICT);
    assert_eq!(conf_v["error"], "CUSTODY_GATEWAY_IDEMPOTENCY_DIGEST_CONFLICT");

    // 7. Operation replay (different idempotency_key, same operation_id + intent_digest) -> 409
    let op_rep_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-oprep-4".to_string(),
        idempotency_key: Some("idem-brand-new-4".to_string()),
        key_id: key_id.to_string(),
        intent_digest: digest.clone(),
        intent: intent.clone(),
    })
    .unwrap();
    let op_rep_hdrs = make_signed_headers(hmac_secret, "req-oprep-4", Some("idem-brand-new-4"), &digest, &op_rep_body, 0);
    let (st, op_rep_v) = process_gateway_sign(&gw, &op_rep_hdrs, op_rep_body.as_bytes()).await;
    assert_eq!(st, StatusCode::CONFLICT);
    assert_eq!(op_rep_v["error"], "CUSTODY_GATEWAY_OPERATION_REPLAY_DETECTED");

    // 8. Destination substitution / intent digest tamper -> 422
    let mut dest_sub = build_erc20_intent(&src_eth, "0x9999999999999999999999999999999999999999", key_id, "wd-tamper-5", "1000000");
    dest_sub.destination_address = dest_eth.to_string(); // calldata disagrees with destinationAddress!
    let d_sub = compute_canonical_signing_intent_digest(&dest_sub);
    let sub_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-sub-5".to_string(),
        idempotency_key: None,
        key_id: key_id.to_string(),
        intent_digest: d_sub.clone(),
        intent: dest_sub,
    })
    .unwrap();
    let sub_hdrs = make_signed_headers(hmac_secret, "req-sub-5", None, &d_sub, &sub_body, 0);
    let (st, sub_v) = process_gateway_sign(&gw, &sub_hdrs, sub_body.as_bytes()).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(sub_v["error"].as_str().unwrap().contains("CALLDATA_RECIPIENT_MISMATCH"));

    // 9. Unauthorized key_id -> 403
    let unauth_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-key-6".to_string(),
        idempotency_key: None,
        key_id: "rogue-key".to_string(),
        intent_digest: digest.clone(),
        intent: intent.clone(),
    })
    .unwrap();
    let unauth_hdrs = make_signed_headers(hmac_secret, "req-key-6", None, &digest, &unauth_body, 0);
    let (st, _) = process_gateway_sign(&gw, &unauth_hdrs, unauth_body.as_bytes()).await;
    assert_eq!(st, StatusCode::FORBIDDEN);

    // 10. LTC fail-closed block -> 422
    let mut ltc_intent = build_erc20_intent(&src_eth, dest_eth, key_id, "wd-ltc-7", "100000");
    ltc_intent.asset = "LTC".to_string();
    ltc_intent.network_code = "LTC".to_string();
    ltc_intent.token_contract = None;
    let d_ltc = compute_canonical_signing_intent_digest(&ltc_intent);
    let ltc_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-ltc-7".to_string(),
        idempotency_key: None,
        key_id: key_id.to_string(),
        intent_digest: d_ltc.clone(),
        intent: ltc_intent,
    })
    .unwrap();
    let ltc_hdrs = make_signed_headers(hmac_secret, "req-ltc-7", None, &d_ltc, &ltc_body, 0);
    let (st, ltc_v) = process_gateway_sign(&gw, &ltc_hdrs, ltc_body.as_bytes()).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(ltc_v["error"].as_str().unwrap().contains("LTC_MAINNET_DISABLED"));

    // 11. Stale KYT evidence (> 15 minutes) -> 422
    let mut stale_kyt = build_erc20_intent(&src_eth, dest_eth, key_id, "wd-stale-8", "1000000");
    stale_kyt.policy_context.as_mut().unwrap().kyt_evaluated_at_iso =
        Some((chrono::Utc::now() - chrono::Duration::minutes(20)).to_rfc3339());
    let d_stale = compute_canonical_signing_intent_digest(&stale_kyt);
    let stale_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-stale-8".to_string(),
        idempotency_key: None,
        key_id: key_id.to_string(),
        intent_digest: d_stale.clone(),
        intent: stale_kyt,
    })
    .unwrap();
    let stale_hdrs = make_signed_headers(hmac_secret, "req-stale-8", None, &d_stale, &stale_body, 0);
    let (st, stale_v) = process_gateway_sign(&gw, &stale_hdrs, stale_body.as_bytes()).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(stale_v["error"].as_str().unwrap().contains("KYT_EVIDENCE_STALE"));

    // 12. Audit hash chain integrity verified with zero breaks
    let count = gw.db.verify_audit_chain().expect("audit hash chain valid");
    assert!(count >= 4);
}

#[tokio::test]
async fn test_insufficient_quorum_single_peer_online_fails_closed() {
    let dir = TempDir::new().unwrap();
    let key_id = "wayones-quorum-fail";
    let hmac_secret = "gateway-hmac-secret-at-least-32-bytes-long";
    let (_pk, src_eth, _cc, keks, _pkg) = setup_sealed_3of3(&dir, key_id);

    // Only peer 1 online (< 2 threshold) -> MUST fail closed 502!
    let gw = build_inprocess_gateway(&dir, key_id, &keks, &[1], hmac_secret);
    let intent = build_erc20_intent(&src_eth, "0x1111111111111111111111111111111111111111", key_id, "wd-single-1", "1000000");
    let digest = compute_canonical_signing_intent_digest(&intent);
    let body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-single-1".to_string(),
        idempotency_key: Some("idem-single-1".to_string()),
        key_id: key_id.to_string(),
        intent_digest: digest.clone(),
        intent,
    })
    .unwrap();
    let hdrs = make_signed_headers(hmac_secret, "req-single-1", Some("idem-single-1"), &digest, &body, 0);
    let (st, v) = process_gateway_sign(&gw, &hdrs, body.as_bytes()).await;
    assert_eq!(st, StatusCode::BAD_GATEWAY);
    assert!(v["error"].as_str().unwrap().contains("CUSTODY_GATEWAY_SIGNING_FAILED"));
}

#[tokio::test]
async fn test_btc_p2wpkh_and_tron_trc20_signing_over_real_mtls_sockets() {
    let dir = TempDir::new().unwrap();
    let key_id = "wayones-mtls-2026";
    let hmac_secret = "gateway-hmac-secret-at-least-32-bytes-long";
    let peer_secret = "peer-shared-internal-auth-secret-32chars-minimum";
    let (parties, _) = run_dkg_ceremony(2, 3).unwrap();
    let keks = [test_kek(0x41), test_kek(0x42), test_kek(0x43)];
    for (p, k) in parties.iter().zip(keks.iter()) {
        let share_dir = dir.path().join(format!("peer-{}", p.party_index.as_u8()));
        let path = share_dir.join(format!("{key_id}.party{}.sealed.json", p.party_index.as_u8()));
        seal_party_share(key_id, p, k, &path).unwrap();
    }

    // Generate real loopback TLS CA + server/client certs with rcgen
    let mut ca_params = rcgen::CertificateParams::new(vec!["wayones-test-ca".to_string()]).unwrap();
    ca_params.is_ca = rcgen::IsCa::Ca(rcgen::BasicConstraints::Unconstrained);
    let ca_key = rcgen::KeyPair::generate().unwrap();
    let ca_cert = ca_params.self_signed(&ca_key).unwrap();
    let ca_pem_path = dir.path().join("ca.pem");
    std::fs::write(&ca_pem_path, ca_cert.pem()).unwrap();

    let server_key = rcgen::KeyPair::generate().unwrap();
    let mut server_params = rcgen::CertificateParams::new(vec!["127.0.0.1".to_string(), "localhost".to_string()]).unwrap();
    server_params.extended_key_usages = vec![rcgen::ExtendedKeyUsagePurpose::ServerAuth, rcgen::ExtendedKeyUsagePurpose::ClientAuth];
    let server_cert = server_params.signed_by(&server_key, &ca_cert, &ca_key).unwrap();
    let srv_cert_path = dir.path().join("srv.pem");
    let srv_key_path = dir.path().join("srv.key");
    let client_bundle_path = dir.path().join("client-identity.pem");
    std::fs::write(&srv_cert_path, server_cert.pem()).unwrap();
    std::fs::write(&srv_key_path, server_key.serialize_pem()).unwrap();
    std::fs::write(
        &client_bundle_path,
        format!("{}\n{}", server_cert.pem(), server_key.serialize_pem()),
    )
    .unwrap();

    // Find 2 ephemeral free ports and boot Peer 1 & Peer 2 over HTTPS + mTLS
    let l1 = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let p1_port = l1.local_addr().unwrap().port();
    drop(l1);
    let l2 = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let p2_port = l2.local_addr().unwrap().port();
    drop(l2);

    let tls_cfg = TlsMaterialPaths {
        cert_pem_path: srv_cert_path.clone(),
        key_pem_path: srv_key_path.clone(),
        client_ca_pem_path: Some(ca_pem_path.clone()),
    };

    for (idx, port) in [(1u8, p1_port), (2u8, p2_port)] {
        let cfg = PeerDaemonConfig {
            party_index: idx,
            listen_addr: format!("127.0.0.1:{port}"),
            peer_auth_secret: SecretHexString { value: peer_secret.to_string() },
            share_dir: dir.path().join(format!("peer-{idx}")),
            allowed_key_ids: vec![key_id.to_string()],
            state_db_path: dir.path().join(format!("mtls-peer-{idx}.db")),
            tls: Some(tls_cfg.clone()),
            production_mode: true,
        };
        assert!(cfg.validate().is_ok());
        let db = Arc::new(DurableState::open(&cfg.state_db_path).unwrap());
        let st = Arc::new(PeerDaemonState::new(&cfg, keks[(idx - 1) as usize].clone(), db));
        let router = build_peer_router(st);
        let addr = cfg.listen_addr.clone();
        let t = tls_cfg.clone();
        tokio::spawn(async move {
            let _ = serve_router(&addr, router, Some(&t)).await;
        });
    }
    tokio::time::sleep(std::time::Duration::from_millis(150)).await;

    let endpoints = vec![
        PeerEndpointConfig { party_index: 1, base_url: format!("https://127.0.0.1:{p1_port}") },
        PeerEndpointConfig { party_index: 2, base_url: format!("https://127.0.0.1:{p2_port}") },
    ];
    let ca_bytes = std::fs::read(&ca_pem_path).unwrap();
    let client_id_bytes = std::fs::read(&client_bundle_path).unwrap();
    let transport: Arc<dyn PeerTransport> = Arc::new(
        HttpPeerTransport::new(&endpoints, peer_secret.to_string(), Some(&ca_bytes), Some(&client_id_bytes))
            .expect("mTLS HttpPeerTransport init"),
    );

    let gw_cfg = GatewayConfig {
        listen_addr: "127.0.0.1:0".to_string(),
        hmac_secret: SecretHexString { value: hmac_secret.to_string() },
        peer_auth_secret: SecretHexString { value: peer_secret.to_string() },
        allowed_key_ids: vec![key_id.to_string()],
        peers: endpoints,
        threshold_required: 2,
        max_timestamp_drift_secs: 60,
        max_body_bytes: 262_144,
        state_db_path: dir.path().join("mtls-gw.db"),
        tls: Some(tls_cfg),
        allow_insecure_http_loopback: false,
        production_mode: true,
    };
    assert!(gw_cfg.validate().is_ok());

    let gw = GatewayAppState {
        db: Arc::new(DurableState::open(&gw_cfg.state_db_path).unwrap()),
        config: gw_cfg,
        transport,
    };

    // BTC P2WPKH tx over real mTLS Peer 1 <-> Peer 2!
    let src_btc = compute_btc_address(&parties[0].pk);
    let dest_btc = compute_btc_address(&parties[1].derive_from_path("m/0/9", |_| String::new()).unwrap().pk);
    let utxo_txid = "a".repeat(64);
    let now = chrono::Utc::now();
    let btc_intent = SigningIntentContract {
        request_id: Some("req-btc-mtls-1".to_string()),
        idempotency_key: Some("idem-btc-mtls-1".to_string()),
        key_id: Some(key_id.to_string()),
        operation_id: "wd-btc-mtls-1".to_string(),
        operation_type: "WITHDRAWAL".to_string(),
        asset: "BTC".to_string(),
        network_code: "BTC".to_string(),
        chain_id: None,
        token_contract: None,
        token_decimals: Some(8),
        source_hot_wallet_address: src_btc.clone(),
        destination_address: dest_btc.clone(),
        amount_base_units: "50000".to_string(),
        max_fee_base_units: "2500".to_string(),
        tx_nonce: None,
        nonce_or_utxo_digest: hex::encode(Sha256::digest(b"utxo-set-1")),
        approval_digest: hex::encode(Sha256::digest(b"app-btc-1")),
        expires_at_iso: (now + chrono::Duration::minutes(10)).to_rfc3339(),
        policy_context: Some(CustodySigningPolicyContext {
            initiator_user_id: None,
            wallet_id: None,
            usd_amount: Some(serde_json::Number::from(50)),
            per_tx_limit_usd: Some(serde_json::Number::from(1000)),
            daily_window_limit_usd: None,
            daily_spent_usd: None,
            dual_approval_threshold_usd: None,
            allowlisted_destinations: None,
            kyt_decision: Some("APPROVED".to_string()),
            kyt_outcome: Some("APPROVED".to_string()),
            kyt_screening_id: Some("22222222-2222-4222-8222-222222222222".to_string()),
            kyt_policy_version: Some("stage6-v1".to_string()),
            kyt_evaluated_at_iso: Some(now.to_rfc3339()),
            kyt_max_age_ms: Some(900_000),
            approvals: None,
            calldata_hex: None,
            gas_parameters: None,
            utxo_inputs: Some(vec![CustodyUtxoInputSpec {
                txid: utxo_txid,
                vout: 0,
                value_sat: "100000".to_string(),
                script_pub_key_hex: None,
            }]),
            utxo_outputs: Some(vec![
                CustodyUtxoOutputSpec { address: dest_btc, value_sat: "50000".to_string(), role: "payout".to_string() },
                CustodyUtxoOutputSpec { address: src_btc, value_sat: "48500".to_string(), role: "change".to_string() },
            ]),
            psbt_base64: None,
            psbt_digest: None,
            tron_raw_data_hex: None,
            tron_contract_type: None,
            tron_metadata: None,
            derivation_index: None,
            derivation_path: None,
            expected_signer_public_key_hex: None,
        }),
    };
    let d_btc = compute_canonical_signing_intent_digest(&btc_intent);
    let btc_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-btc-mtls-1".to_string(),
        idempotency_key: Some("idem-btc-mtls-1".to_string()),
        key_id: key_id.to_string(),
        intent_digest: d_btc.clone(),
        intent: btc_intent,
    })
    .unwrap();
    let btc_hdrs = make_signed_headers(hmac_secret, "req-btc-mtls-1", Some("idem-btc-mtls-1"), &d_btc, &btc_body, 0);
    let (st, res_btc) = process_gateway_sign(&gw, &btc_hdrs, btc_body.as_bytes()).await;
    assert_eq!(st, StatusCode::OK, "BTC mTLS sign failed: {res_btc:?}");
    assert!(res_btc["txHash"].as_str().unwrap().len() == 64);

    // TRON TRC20 tx over real mTLS Peer 1 <-> Peer 2!
    let src_tron = compute_tron_address(&parties[0].pk);
    let dest_tron = compute_tron_address(&parties[1].derive_from_path("m/0/10", |_| String::new()).unwrap().pk);
    let raw_tron_bytes = hex::decode("0a021234220801020304050607084080c8afa0255a0801").unwrap();
    let tron_txid = hex::encode(Sha256::digest(&raw_tron_bytes));
    let tron_intent = SigningIntentContract {
        request_id: Some("req-tron-mtls-2".to_string()),
        idempotency_key: Some("idem-tron-mtls-2".to_string()),
        key_id: Some(key_id.to_string()),
        operation_id: "wd-tron-mtls-2".to_string(),
        operation_type: "WITHDRAWAL".to_string(),
        asset: "USDT".to_string(),
        network_code: "TRC20".to_string(),
        chain_id: None,
        token_contract: Some("TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t".to_string()),
        token_decimals: Some(6),
        source_hot_wallet_address: src_tron.clone(),
        destination_address: dest_tron,
        amount_base_units: "15000000".to_string(),
        max_fee_base_units: "100000000".to_string(),
        tx_nonce: None,
        nonce_or_utxo_digest: tron_txid.clone(),
        approval_digest: hex::encode(Sha256::digest(b"app-tron-2")),
        expires_at_iso: (now + chrono::Duration::minutes(10)).to_rfc3339(),
        policy_context: Some(CustodySigningPolicyContext {
            initiator_user_id: None,
            wallet_id: None,
            usd_amount: Some(serde_json::Number::from(15)),
            per_tx_limit_usd: Some(serde_json::Number::from(1000)),
            daily_window_limit_usd: None,
            daily_spent_usd: None,
            dual_approval_threshold_usd: None,
            allowlisted_destinations: None,
            kyt_decision: Some("APPROVED".to_string()),
            kyt_outcome: Some("APPROVED".to_string()),
            kyt_screening_id: Some("33333333-3333-4333-8333-333333333333".to_string()),
            kyt_policy_version: Some("stage6-v1".to_string()),
            kyt_evaluated_at_iso: Some(now.to_rfc3339()),
            kyt_max_age_ms: Some(900_000),
            approvals: None,
            calldata_hex: None,
            gas_parameters: None,
            utxo_inputs: None,
            utxo_outputs: None,
            psbt_base64: None,
            psbt_digest: None,
            tron_raw_data_hex: Some(hex::encode(&raw_tron_bytes)),
            tron_contract_type: Some("TriggerSmartContract".to_string()),
            tron_metadata: None,
            derivation_index: None,
            derivation_path: None,
            expected_signer_public_key_hex: None,
        }),
    };
    let d_tron = compute_canonical_signing_intent_digest(&tron_intent);
    let tron_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-tron-mtls-2".to_string(),
        idempotency_key: Some("idem-tron-mtls-2".to_string()),
        key_id: key_id.to_string(),
        intent_digest: d_tron.clone(),
        intent: tron_intent,
    })
    .unwrap();
    let tron_hdrs = make_signed_headers(hmac_secret, "req-tron-mtls-2", Some("idem-tron-mtls-2"), &d_tron, &tron_body, 0);
    let (st, res_tron) = process_gateway_sign(&gw, &tron_hdrs, tron_body.as_bytes()).await;
    assert_eq!(st, StatusCode::OK, "TRON mTLS sign failed: {res_tron:?}");
    assert_eq!(res_tron["txHash"], tron_txid);
    assert_eq!(res_tron["rawSignedTxHex"].as_str().unwrap().len(), 130);

    let _ = build_gateway_router;
    let _ = VerifyingKey::from_affine(parties[0].pk);
}
