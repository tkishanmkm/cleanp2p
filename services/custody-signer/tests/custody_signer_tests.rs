use std::collections::{BTreeMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use axum::http::{HeaderMap, HeaderValue, StatusCode};
use dkls23_secp256k1::{compute_btc_address, compute_eth_address, compute_tron_address};
use ed25519_dalek::{Signer as _, SigningKey};
use hmac::{Hmac, KeyInit, Mac};
use k256::ecdsa::VerifyingKey;
use sha2::{Digest, Sha256};
use tempfile::TempDir;
use tower::ServiceExt;

use wayones_custody_signer::api::{
    build_gateway_router, process_gateway_sign, propagate_dkls23_ban,
    reconcile_gateway_quarantine_once, serve_router, GatewayAppState,
};
use wayones_custody_signer::config::{
    ed25519_pubkey_hex_from_seed_hex, secp256k1_pubkey_hex_from_priv_hex, GatewayConfig,
    PeerDaemonConfig, PeerEndpointConfig, SecretHexString, TlsMaterialPaths, TrustedPeerIdentity,
};
use wayones_custody_signer::mpc::{
    derive_child_from_package, derive_public_bundle, export_account_extended_pubkey,
    run_complete_share_refresh, run_dkg_ceremony, run_lost_peer_repair_and_refresh,
    sign_digest_with_party_quorum,
};
use wayones_custody_signer::peer::{
    build_peer_router, verify_gateway_caller, InProcessPeerTransport, PeerDaemonState,
};
use wayones_custody_signer::policy::{
    canonical_policy_authorization_bytes, compute_canonical_signing_intent_digest,
    verify_low_s_and_pubkey, verify_signing_intent_policy, CustodyApprovalRecord,
    CustodySigningPolicyContext, CustodyUtxoInputSpec, CustodyUtxoOutputSpec, GatewaySignRequest,
    PolicyAuthorizationPayload, SignedPolicyAuthorization, SigningIntentContract,
    VerifiedAdminApprovalClaim,
};
use wayones_custody_signer::share_store::{
    party_compressed_pk_hex, seal_party_share, unseal_party_share, ShareKek, ShareKeyProtectionMode,
};
use wayones_custody_signer::state::DurableState;
use wayones_custody_signer::transport::{
    coordinate_distributed_dkg, coordinate_distributed_refresh, coordinate_distributed_repair,
    open_p2p_payload, peer_quarantine_digest, seal_p2p_payload, sign_caller_rpc_ed25519,
    verify_peer_quarantine_ack, HttpPeerTransport, PeerQuarantineRequest, PeerRound1Request,
    PeerTransport, VerifiedClientCert,
};

type HmacSha256 = Hmac<Sha256>;

async fn count_quarantine_http_request(
    axum::extract::State(counter): axum::extract::State<Arc<AtomicUsize>>,
    request: axum::http::Request<axum::body::Body>,
    next: axum::middleware::Next,
) -> axum::response::Response {
    counter.fetch_add(1, Ordering::SeqCst);
    next.run(request).await
}

fn test_seed_hex(label: &str) -> String {
    hex::encode(Sha256::digest(label.as_bytes()))
}

fn test_kek(byte: u8) -> ShareKek {
    ShareKek::from_bytes([byte; 32]).expect("valid test kek")
}

struct TestClusterIdentities {
    gw_ed_seed_hex: String,
    gw_ed_pub_hex: String,
    attestor_key_id: String,
    attestor_seed_hex: String,
    trusted_attestors: BTreeMap<String, String>,
    peer_ed_seeds: BTreeMap<u8, String>,
    peer_box_privs: BTreeMap<u8, String>,
    peer_directory: BTreeMap<u8, TrustedPeerIdentity>,
}

fn build_test_identities() -> TestClusterIdentities {
    let gw_ed_seed_hex = test_seed_hex("wayones-test-gateway-ed25519-v1");
    let gw_ed_pub_hex = ed25519_pubkey_hex_from_seed_hex(&gw_ed_seed_hex).unwrap();

    let attestor_key_id = "test-attestor-2026".to_string();
    let attestor_seed_hex = test_seed_hex("wayones-test-policy-attestor-ed25519-v1");
    let attestor_pub_hex = ed25519_pubkey_hex_from_seed_hex(&attestor_seed_hex).unwrap();
    let mut trusted_attestors = BTreeMap::new();
    trusted_attestors.insert(attestor_key_id.clone(), attestor_pub_hex);

    let mut peer_ed_seeds = BTreeMap::new();
    let mut peer_box_privs = BTreeMap::new();
    let mut peer_directory = BTreeMap::new();

    for idx in 1..=4u8 {
        let ed_seed = test_seed_hex(&format!("wayones-test-peer-{idx}-ed25519"));
        let box_priv = test_seed_hex(&format!("wayones-test-peer-{idx}-secp256k1-box"));
        let ed_pub = ed25519_pubkey_hex_from_seed_hex(&ed_seed).unwrap();
        let box_pub = secp256k1_pubkey_hex_from_priv_hex(&box_priv).unwrap();
        peer_ed_seeds.insert(idx, ed_seed);
        peer_box_privs.insert(idx, box_priv);
        peer_directory.insert(
            idx,
            TrustedPeerIdentity {
                party_index: idx,
                ed25519_pubkey_hex: ed_pub,
                box_pubkey_hex: box_pub,
            },
        );
    }

    TestClusterIdentities {
        gw_ed_seed_hex,
        gw_ed_pub_hex,
        attestor_key_id,
        attestor_seed_hex,
        trusted_attestors,
        peer_ed_seeds,
        peer_box_privs,
        peer_directory,
    }
}

fn sign_policy_auth(
    ids: &TestClusterIdentities,
    key_id: &str,
    intent: &SigningIntentContract,
    intent_digest: &str,
    attestation_id: &str,
) -> SignedPolicyAuthorization {
    let now = chrono::Utc::now();
    let ctx = intent.policy_context.as_ref();
    let payload = PolicyAuthorizationPayload {
        version: "wayones-policy-attestation-v1".to_string(),
        attestation_id: attestation_id.to_string(),
        key_id: key_id.to_string(),
        operation_id: intent.operation_id.clone(),
        operation_type: intent.operation_type.clone(),
        initiator_user_id: ctx.and_then(|c| c.initiator_user_id.clone()),
        asset: intent.asset.clone(),
        network_code: intent.network_code.clone(),
        chain_id: intent.chain_id,
        token_contract: intent.token_contract.clone(),
        source_hot_wallet_address: intent.source_hot_wallet_address.clone(),
        destination_address: intent.destination_address.clone(),
        amount_base_units: intent.amount_base_units.clone(),
        max_fee_base_units: intent.max_fee_base_units.clone(),
        intent_digest: intent_digest.to_string(),
        kyt_screening_id: ctx
            .and_then(|c| c.kyt_screening_id.clone())
            .unwrap_or_else(|| "11111111-1111-4111-8111-111111111111".to_string()),
        kyt_provider_name: "publicaml".to_string(),
        kyt_decision: "APPROVED".to_string(),
        kyt_outcome: "APPROVED".to_string(),
        kyt_evaluated_at_iso: ctx
            .and_then(|c| c.kyt_evaluated_at_iso.clone())
            .unwrap_or_else(|| now.to_rfc3339()),
        kyt_raw_response_sha256: hex::encode(Sha256::digest(b"publicaml-raw-evidence-v1")),
        kyt_verification_mode: "SERVER_DB_VERIFIED".to_string(),
        approvals_required: 1,
        approved_by: vec![VerifiedAdminApprovalClaim {
            approver_id: "admin-approver-1".to_string(),
            role: "super_admin".to_string(),
            approval_record_id: format!("apr-{attestation_id}"),
            aal2_session_verified_at_iso: (now - chrono::Duration::seconds(30)).to_rfc3339(),
            approval_digest: hex::encode(Sha256::digest(
                format!("apr-{attestation_id}").as_bytes(),
            )),
        }],
        policy_version: "stage7-v1".to_string(),
        issued_at_iso: (now - chrono::Duration::seconds(5)).to_rfc3339(),
        expires_at_iso: (now + chrono::Duration::minutes(5)).to_rfc3339(),
    };
    sign_policy_auth_payload(ids, payload)
}

fn sign_policy_auth_payload(
    ids: &TestClusterIdentities,
    payload: PolicyAuthorizationPayload,
) -> SignedPolicyAuthorization {
    let raw_seed = hex::decode(&ids.attestor_seed_hex).unwrap();
    let mut seed_arr = [0u8; 32];
    seed_arr.copy_from_slice(&raw_seed);
    let sk = SigningKey::from_bytes(&seed_arr);
    let msg = canonical_policy_authorization_bytes(&payload);
    let sig = sk.sign(&msg);
    SignedPolicyAuthorization {
        payload,
        attestor_key_id: ids.attestor_key_id.clone(),
        signature_hex: hex::encode(sig.to_bytes()),
    }
}

fn setup_sealed_3of3(
    dir: &TempDir,
    key_id: &str,
) -> (
    String,
    String,
    [u8; 32],
    Vec<ShareKek>,
    dkls23_secp256k1::PublicKeyPackage,
) {
    let (parties, pkg) = run_dkg_ceremony(2, 3).expect("dkg 2-of-3 succeeds");
    let keks = vec![test_kek(0x11), test_kek(0x22), test_kek(0x33)];
    for (p, k) in parties.iter().zip(keks.iter()) {
        let share_dir = dir.path().join(format!("peer-{}", p.party_index.as_u8()));
        let path = share_dir.join(format!(
            "{key_id}.party{}.sealed.json",
            p.party_index.as_u8()
        ));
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
    hdrs.insert(
        "X-Wayones-Signer-Request-Id",
        HeaderValue::from_str(request_id).unwrap(),
    );
    hdrs.insert(
        "X-Wayones-Signer-Timestamp",
        HeaderValue::from_str(&ts).unwrap(),
    );
    hdrs.insert(
        "X-Wayones-Signer-Signature",
        HeaderValue::from_str(&sig_hex).unwrap(),
    );
    if let Some(idem) = idempotency_key {
        hdrs.insert(
            "X-Wayones-Signer-Idempotency-Key",
            HeaderValue::from_str(idem).unwrap(),
        );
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
            initiator_user_id: Some("user-initiator-1".to_string()),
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
            approvals: Some(vec![CustodyApprovalRecord {
                approver_id: "admin-approver-1".to_string(),
                role: "super_admin".to_string(),
                totp_verified: true,
                approved_at_iso: now.to_rfc3339(),
                approval_signature_digest: hex::encode(Sha256::digest(b"approval-digest-1")),
            }]),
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
    ids: &TestClusterIdentities,
    key_id: &str,
    keks: &[ShareKek],
    online_peers: &[u8],
    hmac_secret: &str,
    revoked_attestations: HashSet<String>,
) -> (GatewayAppState, BTreeMap<u8, Arc<PeerDaemonState>>) {
    let mut dir_1to3 = BTreeMap::new();
    for idx in 1..=3u8 {
        dir_1to3.insert(idx, ids.peer_directory[&idx].clone());
    }
    let mut peer_map: BTreeMap<u8, Arc<PeerDaemonState>> = BTreeMap::new();
    let mut endpoints = Vec::new();
    for idx in 1..=3u8 {
        let p_id = &ids.peer_directory[&idx];
        endpoints.push(PeerEndpointConfig {
            party_index: idx,
            base_url: format!("http://127.0.0.1:{}", 19100u16 + u16::from(idx)),
            ed25519_pubkey_hex: p_id.ed25519_pubkey_hex.clone(),
            box_pubkey_hex: p_id.box_pubkey_hex.clone(),
            expected_tls_san: Some(format!("peer-{idx}.custody.internal")),
        });
        if online_peers.contains(&idx) {
            let cfg = PeerDaemonConfig {
                party_index: idx,
                listen_addr: format!("127.0.0.1:{}", 19100u16 + u16::from(idx)),
                peer_ed25519_signing_key_hex: SecretHexString {
                    value: ids.peer_ed_seeds[&idx].clone(),
                },
                peer_box_privkey_hex: SecretHexString {
                    value: ids.peer_box_privs[&idx].clone(),
                },
                trusted_gateway_ed25519_pubkey_hex: ids.gw_ed_pub_hex.clone(),
                expected_gateway_tls_san: None,
                peer_directory: dir_1to3.clone(),
                trusted_attestor_pubkeys: ids.trusted_attestors.clone(),
                revoked_attestation_ids: revoked_attestations.clone(),
                share_dir: dir.path().join(format!("peer-{idx}")),
                allowed_key_ids: vec![key_id.to_string()],
                state_db_path: dir.path().join(format!("peer-{idx}.db")),
                tls: None,
                key_protection_mode: ShareKeyProtectionMode::LocalTestFileOrEnv,
                enforce_mtls: false,
                production_mode: false,
            };
            let db = Arc::new(DurableState::open(&cfg.state_db_path).unwrap());
            let peer_state = PeerDaemonState::new(&cfg, keks[(idx - 1) as usize].clone(), db)
                .expect("peer init succeeds");
            peer_map.insert(idx, Arc::new(peer_state));
        }
    }

    let transport: Arc<dyn PeerTransport> = Arc::new(InProcessPeerTransport::new(peer_map.clone()));
    let gw_db = Arc::new(DurableState::open(&dir.path().join("gateway.db")).unwrap());
    let gw_cfg = GatewayConfig {
        listen_addr: "127.0.0.1:19000".to_string(),
        hmac_secret: SecretHexString {
            value: hmac_secret.to_string(),
        },
        gateway_ed25519_signing_key_hex: SecretHexString {
            value: ids.gw_ed_seed_hex.clone(),
        },
        trusted_attestor_pubkeys: ids.trusted_attestors.clone(),
        revoked_attestation_ids: revoked_attestations,
        allowed_key_ids: vec![key_id.to_string()],
        peers: endpoints,
        threshold_required: 2,
        max_timestamp_drift_secs: 60,
        max_body_bytes: 262_144,
        state_db_path: dir.path().join("gateway.db"),
        tls: None,
        peer_ca_cert_pem_path: None,
        peer_client_identity_pem_path: None,
        expected_client_sans: vec![],
        allow_insecure_http_loopback: true,
        enforce_mtls: false,
        production_mode: false,
    };
    let gw = GatewayAppState {
        config: gw_cfg,
        db: gw_db,
        transport,
        operation_gate: Arc::new(tokio::sync::RwLock::new(())),
    };
    (gw, peer_map)
}

#[test]
fn test_dkg_2of3_quorums_refresh_and_repair_recovery() {
    let (parties, pkg) = run_dkg_ceremony(2, 3).expect("dkg succeeds");
    let group_pk = parties[0].pk;
    let msg: [u8; 32] = Sha256::digest(b"wayones-quorum-check").into();

    for pair in [&[0usize, 1][..], &[0, 2], &[1, 2]] {
        let q = [&parties[pair[0]], &parties[pair[1]]];
        let (r, s, rid) =
            sign_digest_with_party_quorum(&q, msg, b"sid-q").expect("quorum sign succeeds");
        verify_low_s_and_pubkey(&msg, &r, &s, rid, &group_pk).expect("signature verifies");
    }

    assert!(sign_digest_with_party_quorum(&[&parties[0]], msg, b"sid-1").is_err());

    let (refreshed, refreshed_pkg) =
        run_complete_share_refresh(&parties).expect("refresh succeeds");
    assert_eq!(refreshed[0].pk, group_pk);
    assert_eq!(
        refreshed[0].derivation_data.chain_code,
        parties[0].derivation_data.chain_code
    );
    assert_ne!(refreshed[0].poly_point, parties[0].poly_point);
    let (r, s, rid) =
        sign_digest_with_party_quorum(&[&refreshed[1], &refreshed[2]], msg, b"sid-ref")
            .expect("refreshed quorum signs");
    verify_low_s_and_pubkey(&msg, &r, &s, rid, &group_pk).expect("refreshed sig verifies");

    assert!(
        run_lost_peer_repair_and_refresh(&[&refreshed[0], &refreshed[2]], &pkg, 2)
            .unwrap_err()
            .contains("ShareMismatch")
    );

    let (repaired, repaired_pkg) =
        run_lost_peer_repair_and_refresh(&[&refreshed[0], &refreshed[2]], &refreshed_pkg, 2)
            .expect("repair + refresh succeeds");
    assert_eq!(repaired[1].party_index.as_u8(), 2);
    assert_eq!(repaired[1].pk, group_pk);
    assert_eq!(repaired_pkg.verifying_key(), &group_pk);
    let (r2, s2, rid2) =
        sign_digest_with_party_quorum(&[&repaired[0], &repaired[1]], msg, b"sid-rep")
            .expect("repaired peer 2 signs with peer 1");
    verify_low_s_and_pubkey(&msg, &r2, &s2, rid2, &group_pk).expect("repaired sig verifies");
}

#[tokio::test]
async fn test_distributed_dkg_refresh_repair_and_p2p_e2e_isolation() {
    let dir = TempDir::new().unwrap();
    let ids = build_test_identities();
    let key_id = "wayones-distributed-2026";
    let mut dir_1to3 = BTreeMap::new();
    for idx in 1..=3u8 {
        dir_1to3.insert(idx, ids.peer_directory[&idx].clone());
    }

    let keks = [test_kek(0x71), test_kek(0x72), test_kek(0x73)];
    let mut peer_map = BTreeMap::new();
    for idx in 1..=3u8 {
        let cfg = PeerDaemonConfig {
            party_index: idx,
            listen_addr: format!("127.0.0.1:{}", 19200u16 + u16::from(idx)),
            peer_ed25519_signing_key_hex: SecretHexString {
                value: ids.peer_ed_seeds[&idx].clone(),
            },
            peer_box_privkey_hex: SecretHexString {
                value: ids.peer_box_privs[&idx].clone(),
            },
            trusted_gateway_ed25519_pubkey_hex: ids.gw_ed_pub_hex.clone(),
            expected_gateway_tls_san: None,
            peer_directory: dir_1to3.clone(),
            trusted_attestor_pubkeys: ids.trusted_attestors.clone(),
            revoked_attestation_ids: HashSet::new(),
            share_dir: dir.path().join(format!("dist-peer-{idx}")),
            allowed_key_ids: vec![key_id.to_string()],
            state_db_path: dir.path().join(format!("dist-peer-{idx}.db")),
            tls: None,
            key_protection_mode: ShareKeyProtectionMode::LocalTestFileOrEnv,
            enforce_mtls: false,
            production_mode: false,
        };
        let db = Arc::new(DurableState::open(&cfg.state_db_path).unwrap());
        let st =
            Arc::new(PeerDaemonState::new(&cfg, keks[(idx - 1) as usize].clone(), db).unwrap());
        peer_map.insert(idx, st);
    }

    let transport: Arc<dyn PeerTransport> = Arc::new(InProcessPeerTransport::new(peer_map.clone()));

    // 1. Distributed DKG: coordinator never touches private key shares!
    let dkg_res = coordinate_distributed_dkg(&transport, &[1, 2, 3], 2, key_id)
        .await
        .expect("distributed DKG succeeds");
    assert_eq!(dkg_res.key_id, key_id);
    assert!(dkg_res.account_xpub.starts_with("xpub"));
    assert!(dkg_res.account_zpub.starts_with("zpub"));

    // Verify each peer holds its own distinct poly_point and nobody stored plaintext scalars on disk
    let mut poly_points = Vec::new();
    for idx in 1..=3u8 {
        let share_path = peer_map[&idx].share_file_path(key_id);
        let raw_json = std::fs::read_to_string(&share_path).unwrap();
        assert!(!raw_json.contains("poly_point"));
        let p = unseal_party_share(&share_path, idx, key_id, &keks[(idx - 1) as usize]).unwrap();
        let p_pk = k256::PublicKey::from_affine(p.pk).unwrap();
        assert_eq!(hex::encode(p_pk.to_sec1_bytes()), dkg_res.pk_hex);
        poly_points.push(p.poly_point);
    }
    assert_ne!(poly_points[0], poly_points[1]);
    assert_ne!(poly_points[1], poly_points[2]);

    // 2. Verify E2E SealedPeerMessage confidentiality: gateway/wrong recipient cannot open ciphertext!
    let p1_ed =
        wayones_custody_signer::transport::parse_ed25519_signing_key(&ids.peer_ed_seeds[&1])
            .unwrap();
    let sealed = seal_p2p_payload(
        "dkg",
        "cid-test-1",
        "dkg-phase2-zero",
        1,
        2,
        &p1_ed,
        &ids.peer_directory[&2].box_pubkey_hex,
        b"super-secret-dkg-fragment",
    )
    .expect("seal P2P succeeds");
    // Peer 3 attempting to decrypt message addressed to Peer 2 fails closed!
    let wrong_decrypt = open_p2p_payload(
        &sealed,
        "dkg",
        "cid-test-1",
        "dkg-phase2-zero",
        2,
        &ids.peer_box_privs[&3],
        &ids.peer_directory[&1].ed25519_pubkey_hex,
    );
    assert!(wrong_decrypt.is_err());
    // Correct Peer 2 opens cleanly!
    let ok_decrypt = open_p2p_payload(
        &sealed,
        "dkg",
        "cid-test-1",
        "dkg-phase2-zero",
        2,
        &ids.peer_box_privs[&2],
        &ids.peer_directory[&1].ed25519_pubkey_hex,
    )
    .unwrap();
    assert_eq!(ok_decrypt.as_slice(), b"super-secret-dkg-fragment");

    // 3. Distributed Share Refresh across peers preserves pk + chain code while rotating shares
    let ref_res = coordinate_distributed_refresh(&transport, &[1, 2, 3], key_id)
        .await
        .expect("distributed RefreshComplete succeeds");
    assert_eq!(ref_res.pk_hex, dkg_res.pk_hex);
    assert_eq!(ref_res.chain_code_hex, dkg_res.chain_code_hex);
    let p1_after_ref =
        unseal_party_share(&peer_map[&1].share_file_path(key_id), 1, key_id, &keks[0]).unwrap();
    assert_ne!(p1_after_ref.poly_point, poly_points[0]);

    // 4. Simulate complete disk wipe of Peer 2, boot replacement Peer 2 (with brand-new KEK), and run Distributed Repair!
    let new_kek_2 = test_kek(0x99);
    std::fs::remove_dir_all(dir.path().join("dist-peer-2")).unwrap();
    let p2_new_cfg = PeerDaemonConfig {
        party_index: 2,
        listen_addr: "127.0.0.1:19202".to_string(),
        peer_ed25519_signing_key_hex: SecretHexString {
            value: ids.peer_ed_seeds[&2].clone(),
        },
        peer_box_privkey_hex: SecretHexString {
            value: ids.peer_box_privs[&2].clone(),
        },
        trusted_gateway_ed25519_pubkey_hex: ids.gw_ed_pub_hex.clone(),
        expected_gateway_tls_san: None,
        peer_directory: dir_1to3.clone(),
        trusted_attestor_pubkeys: ids.trusted_attestors.clone(),
        revoked_attestation_ids: HashSet::new(),
        share_dir: dir.path().join("dist-peer-2-recovered"),
        allowed_key_ids: vec![key_id.to_string()],
        state_db_path: dir.path().join("dist-peer-2-recovered.db"),
        tls: None,
        key_protection_mode: ShareKeyProtectionMode::LocalTestFileOrEnv,
        enforce_mtls: false,
        production_mode: false,
    };
    let p2_new_db = Arc::new(DurableState::open(&p2_new_cfg.state_db_path).unwrap());
    let mut recovered_map = peer_map.clone();
    recovered_map.insert(
        2,
        Arc::new(PeerDaemonState::new(&p2_new_cfg, new_kek_2.clone(), p2_new_db).unwrap()),
    );
    let repair_transport: Arc<dyn PeerTransport> =
        Arc::new(InProcessPeerTransport::new(recovered_map.clone()));

    let rep_res = coordinate_distributed_repair(
        &repair_transport,
        &[1, 2, 3],
        &[1, 3],
        2,
        key_id,
        &ref_res.public_package,
    )
    .await
    .expect("distributed repair + refresh succeeds");
    assert_eq!(rep_res.pk_hex, dkg_res.pk_hex);

    // Recovered Peer 2 + Peer 1 can now sign cleanly!
    let r_p1 = unseal_party_share(
        &recovered_map[&1].share_file_path(key_id),
        1,
        key_id,
        &keks[0],
    )
    .unwrap();
    let r_p2 = unseal_party_share(
        &recovered_map[&2].share_file_path(key_id),
        2,
        key_id,
        &new_kek_2,
    )
    .unwrap();
    assert_eq!(r_p2.pk, r_p1.pk);
    let digest: [u8; 32] = Sha256::digest(b"post-distributed-repair-sign").into();
    let (r, s, rid) =
        sign_digest_with_party_quorum(&[&r_p1, &r_p2], digest, b"sid-dist-rep").unwrap();
    verify_low_s_and_pubkey(&digest, &r, &s, rid, &r_p1.pk).unwrap();
}

#[test]
fn test_sealed_share_store_encryption_and_tamper_detection() {
    let dir = TempDir::new().unwrap();
    let (parties, _) = run_dkg_ceremony(2, 3).unwrap();
    let kek = test_kek(0x55);
    let path = dir.path().join("main-k1.party1.sealed.json");
    seal_party_share("main-k1", &parties[0], &kek, &path).expect("seal succeeds");

    let loaded = unseal_party_share(&path, 1, "main-k1", &kek).expect("unseal succeeds");
    assert_eq!(loaded.pk, parties[0].pk);
    assert_eq!(loaded.poly_point, parties[0].poly_point);

    let raw = std::fs::read_to_string(&path).unwrap();
    assert!(!raw.contains("poly_point"));
    assert!(!raw.contains("zero_share"));

    assert!(unseal_party_share(&path, 1, "main-k1", &test_kek(0x99)).is_err());
    assert!(unseal_party_share(&path, 2, "main-k1", &kek).is_err());
    assert!(unseal_party_share(&path, 1, "other-k", &kek).is_err());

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
        assert_eq!(
            b_party.compressed_public_key_hex,
            b_pkg.compressed_public_key_hex
        );
        assert_eq!(b_party.eth_address, b_pkg.eth_address);
        assert_eq!(b_party.tron_address, b_pkg.tron_address);
        assert_eq!(b_party.btc_address, b_pkg.btc_address);

        let c1 = parties[0]
            .derive_from_path(&format!("m/0/{idx}"), compute_eth_address)
            .unwrap();
        let c3 = parties[2]
            .derive_from_path(&format!("m/0/{idx}"), compute_eth_address)
            .unwrap();
        let digest: [u8; 32] = Sha256::digest(format!("child-{idx}").as_bytes()).into();
        let (r, s, rid) =
            sign_digest_with_party_quorum(&[&c1, &c3], digest, format!("s-{idx}").as_bytes())
                .unwrap();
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
fn test_production_config_fails_closed_without_tls_mtls_and_unique_identities() {
    let dir = TempDir::new().unwrap();
    let ids = build_test_identities();

    // DurableState::open must reject ":memory:"
    assert_eq!(
        DurableState::open(Path::new(":memory:")).err().unwrap(),
        "CUSTODY_STATE_FILE_PATH_REQUIRED"
    );

    let peers = vec![
        PeerEndpointConfig {
            party_index: 1,
            base_url: "https://peer-1.custody.internal:9443".to_string(),
            ed25519_pubkey_hex: ids.peer_directory[&1].ed25519_pubkey_hex.clone(),
            box_pubkey_hex: ids.peer_directory[&1].box_pubkey_hex.clone(),
            expected_tls_san: Some("peer-1.custody.internal".to_string()),
        },
        PeerEndpointConfig {
            party_index: 2,
            base_url: "https://peer-2.custody.internal:9443".to_string(),
            ed25519_pubkey_hex: ids.peer_directory[&2].ed25519_pubkey_hex.clone(),
            box_pubkey_hex: ids.peer_directory[&2].box_pubkey_hex.clone(),
            expected_tls_san: Some("peer-2.custody.internal".to_string()),
        },
    ];

    // 1. Reusing gateway Ed25519 key for peer MUST fail
    let mut reused_peers = peers.clone();
    reused_peers[0].ed25519_pubkey_hex = ids.gw_ed_pub_hex.clone();
    let reused_gw = GatewayConfig {
        listen_addr: "0.0.0.0:9000".to_string(),
        hmac_secret: SecretHexString {
            value: "a".repeat(40),
        },
        gateway_ed25519_signing_key_hex: SecretHexString {
            value: ids.gw_ed_seed_hex.clone(),
        },
        trusted_attestor_pubkeys: ids.trusted_attestors.clone(),
        revoked_attestation_ids: HashSet::new(),
        allowed_key_ids: vec!["k1".to_string()],
        peers: reused_peers,
        threshold_required: 2,
        max_timestamp_drift_secs: 60,
        max_body_bytes: 262_144,
        state_db_path: dir.path().join("g.db"),
        tls: Some(TlsMaterialPaths {
            cert_pem_path: dir.path().join("gw.pem"),
            key_pem_path: dir.path().join("gw.key"),
            client_ca_pem_path: Some(dir.path().join("ca.pem")),
        }),
        peer_ca_cert_pem_path: Some(dir.path().join("peer-ca.pem")),
        peer_client_identity_pem_path: Some(dir.path().join("gw-client.pem")),
        expected_client_sans: vec!["wayones-app.internal".to_string()],
        allow_insecure_http_loopback: false,
        enforce_mtls: true,
        production_mode: true,
    };
    assert_eq!(
        reused_gw.validate().unwrap_err(),
        "CUSTODY_IDENTITY_KEY_REUSE_FORBIDDEN"
    );

    // 2. Duplicate peer indices MUST fail
    let mut dup_idx_peers = peers.clone();
    dup_idx_peers[1].party_index = 1;
    let dup_idx_gw = GatewayConfig {
        peers: dup_idx_peers,
        ..reused_gw.clone()
    };
    assert_eq!(
        dup_idx_gw.validate().unwrap_err(),
        "CUSTODY_GATEWAY_DUPLICATE_OR_ZERO_PEER_INDEX"
    );

    // 3. Duplicate peer Ed25519 key MUST fail
    let mut dup_key_peers = peers.clone();
    dup_key_peers[1].ed25519_pubkey_hex = dup_key_peers[0].ed25519_pubkey_hex.clone();
    let dup_key_gw = GatewayConfig {
        peers: dup_key_peers,
        ..reused_gw.clone()
    };
    assert_eq!(
        dup_key_gw.validate().unwrap_err(),
        "CUSTODY_DUPLICATE_PEER_ED25519_PUBKEY"
    );

    // 4. Endpoint host mismatching expected_tls_san MUST fail
    let mut mismatch_peers = peers.clone();
    mismatch_peers[0].base_url = "https://wrong-host.custody.internal:9443".to_string();
    let mismatch_gw = GatewayConfig {
        peers: mismatch_peers,
        ..reused_gw.clone()
    };
    assert_eq!(
        mismatch_gw.validate().unwrap_err(),
        "CUSTODY_PEER_ENDPOINT_SAN_MISMATCH"
    );

    // 5. Empty expected_client_sans in production MUST fail
    let empty_sans_gw = GatewayConfig {
        peers: peers.clone(),
        expected_client_sans: vec![],
        ..reused_gw.clone()
    };
    assert_eq!(
        empty_sans_gw.validate().unwrap_err(),
        "CUSTODY_PRODUCTION_REQUIRES_GATEWAY_CLIENT_SANS"
    );

    // 6. Missing gateway TLS / client CA / peer CA / client identity MUST fail
    let bad_gw = GatewayConfig {
        peers: peers.clone(),
        tls: None,
        ..reused_gw.clone()
    };
    assert_eq!(
        bad_gw.validate().unwrap_err(),
        "CUSTODY_PRODUCTION_REQUIRES_GATEWAY_TLS"
    );

    let no_mtls_gw = GatewayConfig {
        tls: Some(TlsMaterialPaths {
            cert_pem_path: dir.path().join("c.pem"),
            key_pem_path: dir.path().join("k.pem"),
            client_ca_pem_path: None,
        }),
        ..bad_gw.clone()
    };
    assert_eq!(
        no_mtls_gw.validate().unwrap_err(),
        "CUSTODY_PRODUCTION_REQUIRES_MTLS_CLIENT_CA"
    );

    let no_peer_ca_gw = GatewayConfig {
        peers: peers.clone(),
        peer_ca_cert_pem_path: None,
        ..reused_gw.clone()
    };
    assert_eq!(
        no_peer_ca_gw.validate().unwrap_err(),
        "CUSTODY_PRODUCTION_REQUIRES_PEER_CA_CERT"
    );

    let no_peer_id_gw = GatewayConfig {
        peers,
        peer_client_identity_pem_path: None,
        ..reused_gw
    };
    assert_eq!(
        no_peer_id_gw.validate().unwrap_err(),
        "CUSTODY_PRODUCTION_REQUIRES_PEER_CLIENT_IDENTITY"
    );

    // 7. PeerDaemonConfig: production_mode rejects missing TLS AND rejects raw file/env KEK without HSM/KMS
    let bad_peer = PeerDaemonConfig {
        party_index: 1,
        listen_addr: "0.0.0.0:9101".to_string(),
        peer_ed25519_signing_key_hex: SecretHexString {
            value: ids.peer_ed_seeds[&1].clone(),
        },
        peer_box_privkey_hex: SecretHexString {
            value: ids.peer_box_privs[&1].clone(),
        },
        trusted_gateway_ed25519_pubkey_hex: ids.gw_ed_pub_hex.clone(),
        expected_gateway_tls_san: Some("gateway.custody.internal".to_string()),
        peer_directory: ids.peer_directory.clone(),
        trusted_attestor_pubkeys: ids.trusted_attestors.clone(),
        revoked_attestation_ids: HashSet::new(),
        share_dir: dir.path().to_path_buf(),
        allowed_key_ids: vec!["k1".to_string()],
        state_db_path: dir.path().join("p.db"),
        tls: None,
        key_protection_mode: ShareKeyProtectionMode::LocalTestFileOrEnv,
        enforce_mtls: true,
        production_mode: true,
    };
    assert_eq!(
        bad_peer.validate().unwrap_err(),
        "CUSTODY_PRODUCTION_REQUIRES_PEER_TLS"
    );

    let file_kek_prod_peer = PeerDaemonConfig {
        tls: Some(TlsMaterialPaths {
            cert_pem_path: dir.path().join("p1.pem"),
            key_pem_path: dir.path().join("p1.key"),
            client_ca_pem_path: Some(dir.path().join("ca.pem")),
        }),
        ..bad_peer.clone()
    };
    assert_eq!(
        file_kek_prod_peer.validate().unwrap_err(),
        "CUSTODY_PRODUCTION_FILE_OR_ENV_KEK_FORBIDDEN"
    );

    let unprovisioned_hsm_peer = PeerDaemonConfig {
        key_protection_mode: ShareKeyProtectionMode::ExternalKmsOrHsmUnprovisioned,
        ..file_kek_prod_peer
    };
    assert!(unprovisioned_hsm_peer
        .validate()
        .unwrap_err()
        .starts_with("CUSTODY_PRODUCTION_HSM_KMS_UNPROVISIONED"));
}

#[test]
fn test_peer_authentication_san_role_ed25519_and_nonce_replay() {
    let dir = TempDir::new().unwrap();
    let ids = build_test_identities();
    let cfg = PeerDaemonConfig {
        party_index: 2,
        listen_addr: "127.0.0.1:9442".to_string(),
        peer_ed25519_signing_key_hex: SecretHexString {
            value: ids.peer_ed_seeds[&2].clone(),
        },
        peer_box_privkey_hex: SecretHexString {
            value: ids.peer_box_privs[&2].clone(),
        },
        trusted_gateway_ed25519_pubkey_hex: ids.gw_ed_pub_hex.clone(),
        expected_gateway_tls_san: Some("gateway.custody.internal".to_string()),
        peer_directory: ids.peer_directory.clone(),
        trusted_attestor_pubkeys: ids.trusted_attestors.clone(),
        revoked_attestation_ids: HashSet::new(),
        share_dir: dir.path().to_path_buf(),
        allowed_key_ids: vec!["k1".to_string()],
        state_db_path: dir.path().join("peer-2-auth.db"),
        tls: Some(TlsMaterialPaths {
            cert_pem_path: dir.path().join("p2.pem"),
            key_pem_path: dir.path().join("p2.key"),
            client_ca_pem_path: Some(dir.path().join("ca.pem")),
        }),
        key_protection_mode: ShareKeyProtectionMode::LocalTestFileOrEnv,
        enforce_mtls: true,
        production_mode: false,
    };
    let db = Arc::new(DurableState::open(&cfg.state_db_path).unwrap());
    let peer_st = PeerDaemonState::new(&cfg, test_kek(0x12), db).unwrap();

    let gw_cert = VerifiedClientCert {
        dns_sans: vec!["gateway.custody.internal".to_string()],
        ip_sans: vec![],
    };
    let peer1_cert = VerifiedClientCert {
        dns_sans: vec!["peer-1.custody.internal".to_string()],
        ip_sans: vec![],
    };

    let gw_sk =
        wayones_custody_signer::transport::parse_ed25519_signing_key(&ids.gw_ed_seed_hex).unwrap();
    let peer1_sk =
        wayones_custody_signer::transport::parse_ed25519_signing_key(&ids.peer_ed_seeds[&1])
            .unwrap();
    let now = chrono::Utc::now().timestamp();
    let raw_body = "{\"sessionKey\":\"sess-1\"}";

    let build_hdrs = |role: &str, sk: &SigningKey, nonce: &str| {
        let sig = sign_caller_rpc_ed25519(sk, role, 2, now, nonce, "sess-1", raw_body);
        let mut h = HeaderMap::new();
        h.insert(
            "X-Wayones-Caller-Role",
            HeaderValue::from_str(role).unwrap(),
        );
        h.insert(
            "X-Wayones-Caller-Timestamp",
            HeaderValue::from_str(&now.to_string()).unwrap(),
        );
        h.insert(
            "X-Wayones-Caller-Nonce",
            HeaderValue::from_str(nonce).unwrap(),
        );
        h.insert("X-Wayones-Peer-Session", HeaderValue::from_static("sess-1"));
        h.insert(
            "X-Wayones-Caller-Ed25519-Sig",
            HeaderValue::from_str(&sig).unwrap(),
        );
        h
    };

    // 1. No client cert in production_mode -> 401 CUSTODY_MTLS_CLIENT_CERT_REQUIRED
    let ok_hdrs = build_hdrs("gateway", &gw_sk, "nonce-valid-000001");
    let err = verify_gateway_caller(&peer_st, None, &ok_hdrs, "sess-1", raw_body).unwrap_err();
    assert_eq!(
        err,
        (
            StatusCode::UNAUTHORIZED,
            "CUSTODY_MTLS_CLIENT_CERT_REQUIRED".to_string()
        )
    );

    // 2. Compromised Peer-1 cert (valid CA cert, wrong SAN) -> 403 CUSTODY_MTLS_SAN_ROLE_MISMATCH
    let err = verify_gateway_caller(&peer_st, Some(&peer1_cert), &ok_hdrs, "sess-1", raw_body)
        .unwrap_err();
    assert_eq!(
        err,
        (
            StatusCode::FORBIDDEN,
            "CUSTODY_MTLS_SAN_ROLE_MISMATCH".to_string()
        )
    );

    // 3. Wrong caller role header -> 403 CUSTODY_CALLER_ROLE_NOT_AUTHORIZED
    let peer_role_hdrs = build_hdrs("peer:1", &peer1_sk, "nonce-valid-000002");
    let err = verify_gateway_caller(
        &peer_st,
        Some(&gw_cert),
        &peer_role_hdrs,
        "sess-1",
        raw_body,
    )
    .unwrap_err();
    assert_eq!(
        err,
        (
            StatusCode::FORBIDDEN,
            "CUSTODY_CALLER_ROLE_NOT_AUTHORIZED".to_string()
        )
    );

    // 4. Spoofed gateway signed with Peer-1 Ed25519 key -> 401 CUSTODY_CALLER_ED25519_SIGNATURE_INVALID
    let forged_hdrs = build_hdrs("gateway", &peer1_sk, "nonce-valid-000003");
    let err = verify_gateway_caller(&peer_st, Some(&gw_cert), &forged_hdrs, "sess-1", raw_body)
        .unwrap_err();
    assert_eq!(
        err,
        (
            StatusCode::UNAUTHORIZED,
            "CUSTODY_CALLER_ED25519_SIGNATURE_INVALID".to_string()
        )
    );

    // 5. Short nonce (< 8 chars) rejected -> 409 PEER_CALLER_NONCE_INVALID
    let short_hdrs = build_hdrs("gateway", &gw_sk, "short-1");
    let short_err =
        verify_gateway_caller(&peer_st, Some(&gw_cert), &short_hdrs, "sess-1", raw_body)
            .unwrap_err();
    assert_eq!(
        short_err,
        (
            StatusCode::CONFLICT,
            "PEER_CALLER_NONCE_INVALID".to_string()
        )
    );

    // 6. Valid gateway SAN + valid gateway Ed25519 signature -> passes first time, replay rejected second time!
    verify_gateway_caller(&peer_st, Some(&gw_cert), &ok_hdrs, "sess-1", raw_body)
        .expect("first call accepted");
    let replay_err =
        verify_gateway_caller(&peer_st, Some(&gw_cert), &ok_hdrs, "sess-1", raw_body).unwrap_err();
    assert_eq!(
        replay_err,
        (
            StatusCode::CONFLICT,
            "CUSTODY_PEER_RPC_REPLAY_DETECTED".to_string()
        )
    );
}

#[tokio::test]
async fn test_peer_router_rejects_oversized_payload() {
    use tower::ServiceExt;
    use wayones_custody_signer::transport::MAX_PEER_MESSAGE_BYTES;

    let dir = TempDir::new().unwrap();
    let ids = build_test_identities();
    let cfg = PeerDaemonConfig {
        party_index: 1,
        listen_addr: "127.0.0.1:9441".to_string(),
        peer_ed25519_signing_key_hex: SecretHexString {
            value: ids.peer_ed_seeds[&1].clone(),
        },
        peer_box_privkey_hex: SecretHexString {
            value: ids.peer_box_privs[&1].clone(),
        },
        trusted_gateway_ed25519_pubkey_hex: ids.gw_ed_pub_hex.clone(),
        expected_gateway_tls_san: None,
        peer_directory: ids.peer_directory.clone(),
        trusted_attestor_pubkeys: ids.trusted_attestors.clone(),
        revoked_attestation_ids: HashSet::new(),
        share_dir: dir.path().to_path_buf(),
        allowed_key_ids: vec!["k1".to_string()],
        state_db_path: dir.path().join("peer-size.db"),
        tls: None,
        key_protection_mode: ShareKeyProtectionMode::LocalTestFileOrEnv,
        enforce_mtls: false,
        production_mode: false,
    };
    let db = Arc::new(DurableState::open(&cfg.state_db_path).unwrap());
    let router = build_peer_router(Arc::new(
        PeerDaemonState::new(&cfg, test_kek(0x11), db).unwrap(),
    ));

    let oversized = vec![b' '; MAX_PEER_MESSAGE_BYTES + 1];
    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/peer/sign/round1")
        .header("content-type", "application/json")
        .body(axum::body::Body::from(oversized))
        .unwrap();
    let resp = router.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::PAYLOAD_TOO_LARGE);
}

#[tokio::test]
async fn test_peer_http_quarantine_returns_bound_signed_ack_and_rejects_nonce_replay() {
    use dkls23_core::protocols::{Abort, AbortReason, PartyIndex};
    use wayones_custody_signer::transport::{
        parse_ed25519_verifying_key, PeerQuarantineAckEnvelope,
    };

    let dir = TempDir::new().unwrap();
    let ids = build_test_identities();
    let cfg = PeerDaemonConfig {
        party_index: 1,
        listen_addr: "127.0.0.1:0".to_string(),
        peer_ed25519_signing_key_hex: SecretHexString {
            value: ids.peer_ed_seeds[&1].clone(),
        },
        peer_box_privkey_hex: SecretHexString {
            value: ids.peer_box_privs[&1].clone(),
        },
        trusted_gateway_ed25519_pubkey_hex: ids.gw_ed_pub_hex.clone(),
        expected_gateway_tls_san: None,
        peer_directory: ids.peer_directory.clone(),
        trusted_attestor_pubkeys: ids.trusted_attestors.clone(),
        revoked_attestation_ids: HashSet::new(),
        share_dir: dir.path().to_path_buf(),
        allowed_key_ids: vec!["key-http-quarantine".to_string()],
        state_db_path: dir.path().join("peer-http-quarantine.db"),
        tls: None,
        key_protection_mode: ShareKeyProtectionMode::LocalTestFileOrEnv,
        enforce_mtls: false,
        production_mode: false,
    };
    let db = Arc::new(DurableState::open(&cfg.state_db_path).unwrap());
    let peer_state = Arc::new(PeerDaemonState::new(&cfg, test_kek(0x31), db.clone()).unwrap());
    let router = build_peer_router(peer_state);

    let local = PartyIndex::new(1).unwrap();
    let counterparty = PartyIndex::new(2).unwrap();
    let abort = Abort::ban(
        local,
        counterparty,
        AbortReason::OtConsistencyCheckFailed { counterparty },
    );
    let mut request = PeerQuarantineRequest {
        incident_id: "incident-http-quarantine-001".to_string(),
        key_id: "key-http-quarantine".to_string(),
        phase: "SIGN_PHASE2".to_string(),
        session_key: "session-http-quarantine-001".to_string(),
        incident_digest: String::new(),
        abort,
    };
    request.incident_digest = peer_quarantine_digest(&request).unwrap();
    let raw_body = serde_json::to_string(&request).unwrap();
    let ts = chrono::Utc::now().timestamp();
    let nonce = "http-quarantine-nonce-001";
    let gateway_seed = hex::decode(&ids.gw_ed_seed_hex).unwrap();
    let mut seed = [0u8; 32];
    seed.copy_from_slice(&gateway_seed);
    let gateway_signer = SigningKey::from_bytes(&seed);
    let signature = sign_caller_rpc_ed25519(
        &gateway_signer,
        "gateway",
        1,
        ts,
        nonce,
        &request.session_key,
        &raw_body,
    );
    let make_request = || {
        axum::http::Request::builder()
            .method("POST")
            .uri("/peer/quarantine")
            .header("content-type", "application/json")
            .header("X-Wayones-Caller-Role", "gateway")
            .header("X-Wayones-Caller-Timestamp", ts.to_string())
            .header("X-Wayones-Caller-Nonce", nonce)
            .header("X-Wayones-Peer-Session", &request.session_key)
            .header("X-Wayones-Caller-Ed25519-Sig", &signature)
            .body(axum::body::Body::from(raw_body.clone()))
            .unwrap()
    };

    let response = router.clone().oneshot(make_request()).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = axum::body::to_bytes(response.into_body(), 16_384)
        .await
        .unwrap();
    let ack: PeerQuarantineAckEnvelope = serde_json::from_slice(&body).unwrap();
    let peer_key = parse_ed25519_verifying_key(&ids.peer_directory[&1].ed25519_pubkey_hex).unwrap();
    assert!(verify_peer_quarantine_ack(&peer_key, &ack));
    assert_eq!(ack.payload.incident_id, request.incident_id);
    assert_eq!(ack.payload.key_id, request.key_id);
    assert_eq!(ack.payload.incident_digest, request.incident_digest);
    assert_eq!(ack.payload.party_index, 1);
    assert_eq!(ack.payload.request_nonce, nonce);
    assert_eq!(ack.payload.session_key, request.session_key);
    assert!(ack.payload.locked);
    assert!(db.is_key_quarantined(&request.key_id).unwrap());

    let replay = router.oneshot(make_request()).await.unwrap();
    assert_eq!(replay.status(), StatusCode::CONFLICT);
    assert!(db.is_key_quarantined(&request.key_id).unwrap());
}
#[tokio::test]
async fn test_gateway_quarantine_single_reconciliation_pass_is_callable_without_periodic_wait() {
    let dir = TempDir::new().unwrap();
    let ids = build_test_identities();
    let key_id = "key-quarantine-reconcile-empty";
    let (gateway, _) = build_inprocess_gateway(
        &dir,
        &ids,
        key_id,
        &[test_kek(0x41), test_kek(0x42), test_kek(0x43)],
        &[],
        "gateway-reconcile-test-secret-at-least-32-bytes",
        HashSet::new(),
    );

    // A single pass is deterministic and returns immediately when there is no
    // durable work; production still uses the same pass inside its 30s loop.
    reconcile_gateway_quarantine_once(&gateway).await;
    assert!(gateway
        .db
        .pending_gateway_quarantine_incidents()
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn test_gateway_quarantine_restart_retries_http_peers_and_persists_acks_once() {
    use dkls23_core::protocols::{Abort, AbortReason, PartyIndex};

    let dir = TempDir::new().unwrap();
    let ids = build_test_identities();
    let key_id = "key-quarantine-restart-http";
    let (mut initial_gateway, _) = build_inprocess_gateway(
        &dir,
        &ids,
        key_id,
        &[test_kek(0x51), test_kek(0x52), test_kek(0x53)],
        &[],
        "gateway-quarantine-restart-secret-at-least-32-bytes",
        HashSet::new(),
    );

    // Use two configured peers (the minimum valid reporter/counterparty roster),
    // with real loopback HTTP listeners held open before pinning their endpoints.
    initial_gateway.config.peers.truncate(2);
    let mut listeners = Vec::new();
    for peer in &mut initial_gateway.config.peers {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        peer.base_url = format!("http://{}", listener.local_addr().unwrap());
        listeners.push(listener);
    }

    let reporter = PartyIndex::new(1).unwrap();
    let counterparty = PartyIndex::new(2).unwrap();
    let abort = Abort::ban(
        reporter,
        counterparty,
        AbortReason::OtConsistencyCheckFailed { counterparty },
    );
    let first_attempt = propagate_dkls23_ban(&initial_gateway, key_id, "SIGN_PHASE2", abort)
        .await
        .expect_err("initial in-process transport has no quarantine implementation");
    assert!(first_attempt.contains("NOT_ACKNOWLEDGED"));

    let pending = initial_gateway
        .db
        .pending_gateway_quarantine_incidents()
        .unwrap();
    assert_eq!(pending.len(), 1);
    let incident_id = pending[0].incident_id.clone();
    assert_eq!(pending[0].pending_party_indices, vec![1, 2]);

    let mut peer_dbs = BTreeMap::new();
    let mut request_counts = BTreeMap::new();
    for (index, listener) in listeners.into_iter().enumerate() {
        let party_index = (index + 1) as u8;
        let config = PeerDaemonConfig {
            party_index,
            listen_addr: listener.local_addr().unwrap().to_string(),
            peer_ed25519_signing_key_hex: SecretHexString {
                value: ids.peer_ed_seeds[&party_index].clone(),
            },
            peer_box_privkey_hex: SecretHexString {
                value: ids.peer_box_privs[&party_index].clone(),
            },
            trusted_gateway_ed25519_pubkey_hex: ids.gw_ed_pub_hex.clone(),
            expected_gateway_tls_san: None,
            peer_directory: ids.peer_directory.clone(),
            trusted_attestor_pubkeys: ids.trusted_attestors.clone(),
            revoked_attestation_ids: HashSet::new(),
            share_dir: dir.path().join(format!("restart-peer-{party_index}")),
            allowed_key_ids: vec![key_id.to_string()],
            state_db_path: dir.path().join(format!("restart-peer-{party_index}.db")),
            tls: None,
            key_protection_mode: ShareKeyProtectionMode::LocalTestFileOrEnv,
            enforce_mtls: false,
            production_mode: false,
        };
        let peer_db = Arc::new(DurableState::open(&config.state_db_path).unwrap());
        let peer_state = Arc::new(
            PeerDaemonState::new(&config, test_kek(0x51 + index as u8), peer_db.clone()).unwrap(),
        );
        let request_count = Arc::new(AtomicUsize::new(0));
        let router = build_peer_router(peer_state).layer(axum::middleware::from_fn_with_state(
            request_count.clone(),
            count_quarantine_http_request,
        ));
        request_counts.insert(party_index, request_count);
        tokio::spawn(async move {
            axum::serve(listener, router).await.unwrap();
        });
        peer_dbs.insert(party_index, peer_db);
    }

    // Re-open the gateway database to model a process restart, then reconcile
    // the persisted outbox through the actual HTTP transport and peer handlers.
    let restarted_db = Arc::new(DurableState::open(&initial_gateway.config.state_db_path).unwrap());
    let http_transport = Arc::new(
        HttpPeerTransport::new(
            &initial_gateway.config.peers,
            &ids.gw_ed_seed_hex,
            None,
            None,
        )
        .unwrap(),
    );
    let restarted_gateway = GatewayAppState {
        config: initial_gateway.config,
        db: restarted_db,
        transport: http_transport,
        operation_gate: Arc::new(tokio::sync::RwLock::new(())),
    };

    reconcile_gateway_quarantine_once(&restarted_gateway).await;
    assert!(restarted_gateway
        .db
        .pending_gateway_quarantine_incidents()
        .unwrap()
        .is_empty());
    assert!(restarted_gateway
        .db
        .pending_gateway_quarantine_peers(&incident_id)
        .unwrap()
        .is_empty());
    for peer_db in peer_dbs.values() {
        assert!(peer_db.is_key_quarantined(key_id).unwrap());
    }

    for count in request_counts.values() {
        assert_eq!(
            count.load(Ordering::SeqCst),
            1,
            "each peer must receive exactly one quarantine request"
        );
    }

    // A second pass sees no pending rows and cannot resend already acknowledged
    // quarantine requests after restart/reconciliation.
    reconcile_gateway_quarantine_once(&restarted_gateway).await;
    assert!(restarted_gateway
        .db
        .pending_gateway_quarantine_incidents()
        .unwrap()
        .is_empty());
    for count in request_counts.values() {
        assert_eq!(
            count.load(Ordering::SeqCst),
            1,
            "acknowledged peers must not be contacted again"
        );
    }
}

#[tokio::test]
async fn test_gateway_adversarial_attacks_replay_failover_and_attestations() {
    let dir = TempDir::new().unwrap();
    let ids = build_test_identities();
    let key_id = "wayones-main-2026";
    let hmac_secret = "gateway-hmac-secret-at-least-32-bytes-long";
    let (_pk_hex, src_eth, _cc, keks, _pkg) = setup_sealed_3of3(&dir, key_id);

    let mut revoked = HashSet::new();
    revoked.insert("att-revoked-0000000000000001".to_string());

    // Peers 1 and 3 online, Peer 2 offline -> proves automatic quorum failover {1,3}
    let (gw, peer_map) =
        build_inprocess_gateway(&dir, &ids, key_id, &keks, &[1, 3], hmac_secret, revoked);

    let dest_eth = "0x1111111111111111111111111111111111111111";
    let intent = build_erc20_intent(&src_eth, dest_eth, key_id, "wd-adversarial-1", "25000000");
    let digest = compute_canonical_signing_intent_digest(&intent);
    verify_signing_intent_policy(
        &intent,
        Some(&digest),
        chrono::Utc::now().timestamp_millis(),
    )
    .unwrap();
    let valid_att = sign_policy_auth(&ids, key_id, &intent, &digest, "att-valid-0000000000000001");

    // A. Caller sends kytDecision="APPROVED" & totpVerified=true WITHOUT signed policyAuthorization -> MUST reject!
    let missing_att_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-no-att-0".to_string(),
        idempotency_key: None,
        key_id: key_id.to_string(),
        intent_digest: digest.clone(),
        intent: intent.clone(),
        policy_authorization: None,
    })
    .unwrap();
    let hdrs0 = make_signed_headers(
        hmac_secret,
        "req-no-att-0",
        None,
        &digest,
        &missing_att_body,
        0,
    );
    let (st, v0) =
        process_gateway_sign(&gw, None, &hdrs0, missing_att_body.as_bytes(), &mut None).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(v0["error"], "CUSTODY_GATEWAY_POLICY_ATTESTATION_REQUIRED");

    // B. Forged policyAuthorization signature -> MUST reject!
    let mut forged_att = valid_att.clone();
    forged_att.signature_hex = "ab".repeat(64);
    let forged_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-forged-att".to_string(),
        idempotency_key: None,
        key_id: key_id.to_string(),
        intent_digest: digest.clone(),
        intent: intent.clone(),
        policy_authorization: Some(forged_att),
    })
    .unwrap();
    let hdrs_f = make_signed_headers(
        hmac_secret,
        "req-forged-att",
        None,
        &digest,
        &forged_body,
        0,
    );
    let (st, vf) =
        process_gateway_sign(&gw, None, &hdrs_f, forged_body.as_bytes(), &mut None).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(vf["error"]
        .as_str()
        .unwrap()
        .contains("POLICY_ATTESTATION_SIGNATURE_INVALID"));

    // C. Revoked attestationId -> MUST reject!
    let rev_att = sign_policy_auth(
        &ids,
        key_id,
        &intent,
        &digest,
        "att-revoked-0000000000000001",
    );
    let rev_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-rev-att".to_string(),
        idempotency_key: None,
        key_id: key_id.to_string(),
        intent_digest: digest.clone(),
        intent: intent.clone(),
        policy_authorization: Some(rev_att),
    })
    .unwrap();
    let hdrs_rev = make_signed_headers(hmac_secret, "req-rev-att", None, &digest, &rev_body, 0);
    let (st, vrev) =
        process_gateway_sign(&gw, None, &hdrs_rev, rev_body.as_bytes(), &mut None).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(vrev["error"]
        .as_str()
        .unwrap()
        .contains("POLICY_ATTESTATION_REVOKED"));

    // D. Self-approval (approver_id == initiator_user_id) even with valid signature -> MUST reject!
    let mut self_payload = valid_att.payload.clone();
    self_payload.attestation_id = "att-self-app-000000000000001".to_string();
    self_payload.approved_by[0].approver_id = "user-initiator-1".to_string();
    let self_att = sign_policy_auth_payload(&ids, self_payload);
    let self_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-self-att".to_string(),
        idempotency_key: None,
        key_id: key_id.to_string(),
        intent_digest: digest.clone(),
        intent: intent.clone(),
        policy_authorization: Some(self_att),
    })
    .unwrap();
    let hdrs_self = make_signed_headers(hmac_secret, "req-self-att", None, &digest, &self_body, 0);
    let (st, vself) =
        process_gateway_sign(&gw, None, &hdrs_self, self_body.as_bytes(), &mut None).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(vself["error"]
        .as_str()
        .unwrap()
        .contains("POLICY_ATTESTATION_SELF_APPROVAL_FORBIDDEN"));

    // E. Low-privilege support role approver -> MUST reject!
    let mut sup_payload = valid_att.payload.clone();
    sup_payload.attestation_id = "att-supp-app-000000000000001".to_string();
    sup_payload.approved_by[0].role = "support_agent".to_string();
    let sup_att = sign_policy_auth_payload(&ids, sup_payload);
    let sup_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-sup-att".to_string(),
        idempotency_key: None,
        key_id: key_id.to_string(),
        intent_digest: digest.clone(),
        intent: intent.clone(),
        policy_authorization: Some(sup_att),
    })
    .unwrap();
    let hdrs_sup = make_signed_headers(hmac_secret, "req-sup-att", None, &digest, &sup_body, 0);
    let (st, vsup) =
        process_gateway_sign(&gw, None, &hdrs_sup, sup_body.as_bytes(), &mut None).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(vsup["error"]
        .as_str()
        .unwrap()
        .contains("POLICY_ATTESTATION_APPROVER_ROLE_INSUFFICIENT"));

    // F. Expired attestation -> MUST reject!
    let mut exp_payload = valid_att.payload.clone();
    exp_payload.attestation_id = "att-exp-00000000000000000001".to_string();
    exp_payload.expires_at_iso = (chrono::Utc::now() - chrono::Duration::seconds(5)).to_rfc3339();
    let exp_att = sign_policy_auth_payload(&ids, exp_payload);
    let exp_att_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-exp-att".to_string(),
        idempotency_key: None,
        key_id: key_id.to_string(),
        intent_digest: digest.clone(),
        intent: intent.clone(),
        policy_authorization: Some(exp_att),
    })
    .unwrap();
    let hdrs_expa =
        make_signed_headers(hmac_secret, "req-exp-att", None, &digest, &exp_att_body, 0);
    let (st, vexpa) =
        process_gateway_sign(&gw, None, &hdrs_expa, exp_att_body.as_bytes(), &mut None).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(vexpa["error"]
        .as_str()
        .unwrap()
        .contains("POLICY_ATTESTATION_EXPIRED"));

    // G. approvals_required = 0 (unapproved custody op) -> MUST reject!
    let mut zero_app_payload = valid_att.payload.clone();
    zero_app_payload.attestation_id = "att-zero-app-000000000000001".to_string();
    zero_app_payload.approvals_required = 0;
    zero_app_payload.approved_by = vec![];
    let zero_att = sign_policy_auth_payload(&ids, zero_app_payload);
    let zero_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-zero-att".to_string(),
        idempotency_key: None,
        key_id: key_id.to_string(),
        intent_digest: digest.clone(),
        intent: intent.clone(),
        policy_authorization: Some(zero_att),
    })
    .unwrap();
    let hdrs_zero = make_signed_headers(hmac_secret, "req-zero-att", None, &digest, &zero_body, 0);
    let (st, vzero) =
        process_gateway_sign(&gw, None, &hdrs_zero, zero_body.as_bytes(), &mut None).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(vzero["error"]
        .as_str()
        .unwrap()
        .contains("POLICY_ATTESTATION_APPROVALS_ZERO_FORBIDDEN"));

    // H. Mismatched KYT screening ID -> MUST reject!
    let mut kyt_mis_payload = valid_att.payload.clone();
    kyt_mis_payload.attestation_id = "att-kyt-mis-0000000000000001".to_string();
    kyt_mis_payload.kyt_screening_id = "99999999-9999-4999-8999-999999999999".to_string();
    let kyt_mis_att = sign_policy_auth_payload(&ids, kyt_mis_payload);
    let kyt_mis_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-kyt-mis".to_string(),
        idempotency_key: None,
        key_id: key_id.to_string(),
        intent_digest: digest.clone(),
        intent: intent.clone(),
        policy_authorization: Some(kyt_mis_att),
    })
    .unwrap();
    let hdrs_kmis =
        make_signed_headers(hmac_secret, "req-kyt-mis", None, &digest, &kyt_mis_body, 0);
    let (st, vkmis) =
        process_gateway_sign(&gw, None, &hdrs_kmis, kyt_mis_body.as_bytes(), &mut None).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(vkmis["error"]
        .as_str()
        .unwrap()
        .contains("POLICY_ATTESTATION_KYT_REF_MISMATCH"));

    // Valid body prepared for remaining tests
    let req_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-ok-1".to_string(),
        idempotency_key: Some("idem-ok-1".to_string()),
        key_id: key_id.to_string(),
        intent_digest: digest.clone(),
        intent: intent.clone(),
        policy_authorization: Some(valid_att.clone()),
    })
    .unwrap();

    // 1. Tampered HMAC -> 401
    let mut bad_hdrs = make_signed_headers(
        hmac_secret,
        "req-ok-1",
        Some("idem-ok-1"),
        &digest,
        &req_body,
        0,
    );
    bad_hdrs.insert(
        "X-Wayones-Signer-Signature",
        HeaderValue::from_static(
            "0000000000000000000000000000000000000000000000000000000000000000",
        ),
    );
    let (st, _) = process_gateway_sign(&gw, None, &bad_hdrs, req_body.as_bytes(), &mut None).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    // 2. Expired timestamp (> 60s) -> 401
    let exp_hdrs = make_signed_headers(
        hmac_secret,
        "req-ok-1",
        Some("idem-ok-1"),
        &digest,
        &req_body,
        -120,
    );
    let (st, _) = process_gateway_sign(&gw, None, &exp_hdrs, req_body.as_bytes(), &mut None).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    // 3. Valid request signs cleanly using failover quorum [1, 3]!
    let good_hdrs = make_signed_headers(
        hmac_secret,
        "req-ok-1",
        Some("idem-ok-1"),
        &digest,
        &req_body,
        0,
    );
    let (st, body_val) =
        process_gateway_sign(&gw, None, &good_hdrs, req_body.as_bytes(), &mut None).await;
    assert_eq!(st, StatusCode::OK, "expected OK, got: {body_val:?}");
    assert_eq!(body_val["participatingPeers"], serde_json::json!([1, 3]));
    let first_tx_hash = body_val["txHash"].as_str().unwrap().to_string();
    assert!(first_tx_hash.starts_with("0x") && first_tx_hash.len() == 66);

    // 4. Request replay -> 409
    let (st, err_v) =
        process_gateway_sign(&gw, None, &good_hdrs, req_body.as_bytes(), &mut None).await;
    assert_eq!(st, StatusCode::CONFLICT);
    assert_eq!(err_v["error"], "CUSTODY_GATEWAY_REQUEST_REPLAY_DETECTED");

    // 5. Idempotent retry with new request_id & same idempotency_key + digest -> returns identical envelope!
    let retry_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-retry-2".to_string(),
        idempotency_key: Some("idem-ok-1".to_string()),
        key_id: key_id.to_string(),
        intent_digest: digest.clone(),
        intent: intent.clone(),
        policy_authorization: Some(valid_att.clone()),
    })
    .unwrap();
    let retry_hdrs = make_signed_headers(
        hmac_secret,
        "req-retry-2",
        Some("idem-ok-1"),
        &digest,
        &retry_body,
        0,
    );
    let (st, retry_val) =
        process_gateway_sign(&gw, None, &retry_hdrs, retry_body.as_bytes(), &mut None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(retry_val["txHash"], first_tx_hash);

    // 6. Attestation replay across a brand-new idempotency_key / operation -> 409!
    let mut replay_intent =
        build_erc20_intent(&src_eth, dest_eth, key_id, "wd-replay-att-9", "25000000");
    replay_intent.expires_at_iso = intent.expires_at_iso.clone();
    let d_rep = compute_canonical_signing_intent_digest(&replay_intent);
    // Construct valid att digest mismatch OR reuse same valid_att with same operation
    let op_rep_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-oprep-4".to_string(),
        idempotency_key: Some("idem-brand-new-4".to_string()),
        key_id: key_id.to_string(),
        intent_digest: digest.clone(),
        intent: intent.clone(),
        policy_authorization: Some(valid_att.clone()),
    })
    .unwrap();
    let op_rep_hdrs = make_signed_headers(
        hmac_secret,
        "req-oprep-4",
        Some("idem-brand-new-4"),
        &digest,
        &op_rep_body,
        0,
    );
    let (st, op_rep_v) =
        process_gateway_sign(&gw, None, &op_rep_hdrs, op_rep_body.as_bytes(), &mut None).await;
    assert_eq!(st, StatusCode::CONFLICT);
    assert_eq!(
        op_rep_v["error"],
        "CUSTODY_GATEWAY_ATTESTATION_REPLAY_DETECTED"
    );

    // 7. Reusing same operation with a fresh attestationId still triggers OPERATION_REPLAY -> 409
    let fresh_att_for_same_op =
        sign_policy_auth(&ids, key_id, &intent, &digest, "att-fresh-sameop-000000001");
    let op_rep_body2 = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-oprep-4b".to_string(),
        idempotency_key: Some("idem-brand-new-4b".to_string()),
        key_id: key_id.to_string(),
        intent_digest: digest.clone(),
        intent: intent.clone(),
        policy_authorization: Some(fresh_att_for_same_op),
    })
    .unwrap();
    let op_rep_hdrs2 = make_signed_headers(
        hmac_secret,
        "req-oprep-4b",
        Some("idem-brand-new-4b"),
        &digest,
        &op_rep_body2,
        0,
    );
    let (st, op_rep_v2) =
        process_gateway_sign(&gw, None, &op_rep_hdrs2, op_rep_body2.as_bytes(), &mut None).await;
    assert_eq!(st, StatusCode::CONFLICT);
    assert_eq!(
        op_rep_v2["error"],
        "CUSTODY_GATEWAY_OPERATION_REPLAY_DETECTED"
    );
    let _ = d_rep;

    // 8. Destination substitution -> 422
    let mut dest_sub = build_erc20_intent(
        &src_eth,
        "0x9999999999999999999999999999999999999999",
        key_id,
        "wd-tamper-5",
        "1000000",
    );
    dest_sub.destination_address = dest_eth.to_string();
    let d_sub = compute_canonical_signing_intent_digest(&dest_sub);
    let sub_att = sign_policy_auth(
        &ids,
        key_id,
        &dest_sub,
        &d_sub,
        "att-sub-0000000000000000001",
    );
    let sub_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-sub-5".to_string(),
        idempotency_key: None,
        key_id: key_id.to_string(),
        intent_digest: d_sub.clone(),
        intent: dest_sub,
        policy_authorization: Some(sub_att),
    })
    .unwrap();
    let sub_hdrs = make_signed_headers(hmac_secret, "req-sub-5", None, &d_sub, &sub_body, 0);
    let (st, sub_v) =
        process_gateway_sign(&gw, None, &sub_hdrs, sub_body.as_bytes(), &mut None).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(sub_v["error"]
        .as_str()
        .unwrap()
        .contains("CALLDATA_RECIPIENT_MISMATCH"));

    // 9. Unauthorized key_id -> 403
    let unauth_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-key-6".to_string(),
        idempotency_key: None,
        key_id: "rogue-key".to_string(),
        intent_digest: digest.clone(),
        intent: intent.clone(),
        policy_authorization: Some(valid_att.clone()),
    })
    .unwrap();
    let unauth_hdrs = make_signed_headers(hmac_secret, "req-key-6", None, &digest, &unauth_body, 0);
    let (st, _) =
        process_gateway_sign(&gw, None, &unauth_hdrs, unauth_body.as_bytes(), &mut None).await;
    assert_eq!(st, StatusCode::FORBIDDEN);

    // 10. LTC fail-closed block -> 422
    let mut ltc_intent = build_erc20_intent(&src_eth, dest_eth, key_id, "wd-ltc-7", "100000");
    ltc_intent.asset = "LTC".to_string();
    ltc_intent.network_code = "LTC".to_string();
    ltc_intent.token_contract = None;
    let d_ltc = compute_canonical_signing_intent_digest(&ltc_intent);
    let ltc_att = sign_policy_auth(
        &ids,
        key_id,
        &ltc_intent,
        &d_ltc,
        "att-ltc-0000000000000000001",
    );
    let ltc_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-ltc-7".to_string(),
        idempotency_key: None,
        key_id: key_id.to_string(),
        intent_digest: d_ltc.clone(),
        intent: ltc_intent,
        policy_authorization: Some(ltc_att),
    })
    .unwrap();
    let ltc_hdrs = make_signed_headers(hmac_secret, "req-ltc-7", None, &d_ltc, &ltc_body, 0);
    let (st, ltc_v) =
        process_gateway_sign(&gw, None, &ltc_hdrs, ltc_body.as_bytes(), &mut None).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(ltc_v["error"]
        .as_str()
        .unwrap()
        .contains("LTC_MAINNET_DISABLED"));

    // 11. Peer independently verifies attestation & rejects tampered intent even if Gateway were compromised!
    let mut bypassed_intent = intent.clone();
    bypassed_intent.destination_address = "0x9999999999999999999999999999999999999999".to_string();
    let tampered_digest = compute_canonical_signing_intent_digest(&bypassed_intent);
    let peer_err = peer_map[&1].handle_round1(PeerRound1Request {
        session_key: "compromised-gw-sess-1".to_string(),
        sign_id_hex: "00".repeat(32),
        key_id: key_id.to_string(),
        intent_digest: tampered_digest,
        intent: bypassed_intent,
        policy_authorization: valid_att,
        counterparties: vec![3],
        task_index: 0,
        total_tasks: 1,
    });
    assert!(peer_err.is_err());

    // 12. Audit hash chain integrity verified with zero breaks
    let count = gw.db.verify_audit_chain().expect("audit hash chain valid");
    assert!(count >= 4);
}

#[test]
fn test_peer_restart_retires_interrupted_signing_and_ceremony_sessions() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("restart-peer.db");
    let now_iso = chrono::Utc::now().to_rfc3339();
    {
        let db = DurableState::open(&db_path).unwrap();
        db.record_peer_phase("sess-inflight-1", 1, "k1", "dig-1", 0, 1, &now_iso)
            .unwrap();
        db.record_peer_phase("sess-completed-2", 1, "k1", "dig-2", 0, 4, &now_iso)
            .unwrap();
        db.record_peer_ceremony_phase("cer-inflight-1", "dkg", 1, "k1", 0, 2, &now_iso)
            .unwrap();
    }
    // Simulated restart: reopening DB calls retire_interrupted_sessions_on_startup()
    let reopened = DurableState::open(&db_path).unwrap();
    let s1_err = reopened
        .record_peer_phase("sess-inflight-1", 1, "k1", "dig-1", 1, 2, &now_iso)
        .unwrap_err();
    assert_eq!(s1_err, "CUSTODY_PEER_SESSION_INTERRUPTED_RETIRED");

    let c1_err = reopened
        .record_peer_ceremony_phase("cer-inflight-1", "dkg", 1, "k1", 2, 3, &now_iso)
        .unwrap_err();
    assert_eq!(c1_err, "CUSTODY_PEER_CEREMONY_INTERRUPTED_RETIRED");
}

#[tokio::test]
async fn test_insufficient_quorum_single_peer_online_fails_closed() {
    let dir = TempDir::new().unwrap();
    let ids = build_test_identities();
    let key_id = "wayones-quorum-fail";
    let hmac_secret = "gateway-hmac-secret-at-least-32-bytes-long";
    let (_pk, src_eth, _cc, keks, _pkg) = setup_sealed_3of3(&dir, key_id);

    let (gw, _) =
        build_inprocess_gateway(&dir, &ids, key_id, &keks, &[1], hmac_secret, HashSet::new());
    let intent = build_erc20_intent(
        &src_eth,
        "0x1111111111111111111111111111111111111111",
        key_id,
        "wd-single-1",
        "1000000",
    );
    let digest = compute_canonical_signing_intent_digest(&intent);
    let att = sign_policy_auth(
        &ids,
        key_id,
        &intent,
        &digest,
        "att-single-00000000000000001",
    );
    let body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-single-1".to_string(),
        idempotency_key: Some("idem-single-1".to_string()),
        key_id: key_id.to_string(),
        intent_digest: digest.clone(),
        intent,
        policy_authorization: Some(att),
    })
    .unwrap();
    let hdrs = make_signed_headers(
        hmac_secret,
        "req-single-1",
        Some("idem-single-1"),
        &digest,
        &body,
        0,
    );
    let (st, v) = process_gateway_sign(&gw, None, &hdrs, body.as_bytes(), &mut None).await;
    assert_eq!(st, StatusCode::BAD_GATEWAY);
    assert!(v["error"]
        .as_str()
        .unwrap()
        .contains("CUSTODY_GATEWAY_SIGNING_FAILED"));
}

#[tokio::test]
async fn test_btc_p2wpkh_and_tron_trc20_signing_over_real_mtls_sockets() {
    let dir = TempDir::new().unwrap();
    let ids = build_test_identities();
    let key_id = "wayones-mtls-2026";
    let hmac_secret = "gateway-hmac-secret-at-least-32-bytes-long";
    let (parties, _) = run_dkg_ceremony(2, 3).unwrap();
    let keks = [test_kek(0x41), test_kek(0x42), test_kek(0x43)];
    for (p, k) in parties.iter().zip(keks.iter()) {
        let share_dir = dir.path().join(format!("peer-{}", p.party_index.as_u8()));
        let path = share_dir.join(format!(
            "{key_id}.party{}.sealed.json",
            p.party_index.as_u8()
        ));
        seal_party_share(key_id, p, k, &path).unwrap();
    }

    // Generate separate X.509 certificates for CA, gateway, peer-1, and peer-2!
    let mut ca_params = rcgen::CertificateParams::new(vec!["wayones-test-ca".to_string()]).unwrap();
    ca_params.is_ca = rcgen::IsCa::Ca(rcgen::BasicConstraints::Unconstrained);
    let ca_key = rcgen::KeyPair::generate().unwrap();
    let ca_cert = ca_params.self_signed(&ca_key).unwrap();
    let ca_pem_path = dir.path().join("ca.pem");
    std::fs::write(&ca_pem_path, ca_cert.pem()).unwrap();

    let issue_leaf =
        |sans: Vec<String>, cert_path: &Path, key_path: &Path, bundle_path: Option<&Path>| {
            let k = rcgen::KeyPair::generate().unwrap();
            let mut params = rcgen::CertificateParams::new(sans).unwrap();
            params.extended_key_usages = vec![
                rcgen::ExtendedKeyUsagePurpose::ServerAuth,
                rcgen::ExtendedKeyUsagePurpose::ClientAuth,
            ];
            let c = params.signed_by(&k, &ca_cert, &ca_key).unwrap();
            std::fs::write(cert_path, c.pem()).unwrap();
            std::fs::write(key_path, k.serialize_pem()).unwrap();
            if let Some(bp) = bundle_path {
                std::fs::write(bp, format!("{}\n{}", c.pem(), k.serialize_pem())).unwrap();
            }
        };

    let gw_cert_path = dir.path().join("gw.pem");
    let gw_key_path = dir.path().join("gw.key");
    let gw_bundle_path = dir.path().join("gw-identity.pem");
    issue_leaf(
        vec![
            "gateway.custody.internal".to_string(),
            "127.0.0.1".to_string(),
        ],
        &gw_cert_path,
        &gw_key_path,
        Some(&gw_bundle_path),
    );

    let p1_cert_path = dir.path().join("p1.pem");
    let p1_key_path = dir.path().join("p1.key");
    issue_leaf(
        vec![
            "peer-1.custody.internal".to_string(),
            "127.0.0.1".to_string(),
        ],
        &p1_cert_path,
        &p1_key_path,
        None,
    );

    let p2_cert_path = dir.path().join("p2.pem");
    let p2_key_path = dir.path().join("p2.key");
    issue_leaf(
        vec![
            "peer-2.custody.internal".to_string(),
            "127.0.0.1".to_string(),
        ],
        &p2_cert_path,
        &p2_key_path,
        None,
    );

    let l1 = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let p1_port = l1.local_addr().unwrap().port();
    drop(l1);
    let l2 = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let p2_port = l2.local_addr().unwrap().port();
    drop(l2);

    let peer_tls = [
        (1u8, p1_port, p1_cert_path.clone(), p1_key_path.clone()),
        (2u8, p2_port, p2_cert_path.clone(), p2_key_path.clone()),
    ];

    for (idx, port, c_path, k_path) in peer_tls {
        let tls_cfg = TlsMaterialPaths {
            cert_pem_path: c_path,
            key_pem_path: k_path,
            client_ca_pem_path: Some(ca_pem_path.clone()),
        };
        let cfg = PeerDaemonConfig {
            party_index: idx,
            listen_addr: format!("127.0.0.1:{port}"),
            peer_ed25519_signing_key_hex: SecretHexString {
                value: ids.peer_ed_seeds[&idx].clone(),
            },
            peer_box_privkey_hex: SecretHexString {
                value: ids.peer_box_privs[&idx].clone(),
            },
            trusted_gateway_ed25519_pubkey_hex: ids.gw_ed_pub_hex.clone(),
            expected_gateway_tls_san: Some("gateway.custody.internal".to_string()),
            peer_directory: ids.peer_directory.clone(),
            trusted_attestor_pubkeys: ids.trusted_attestors.clone(),
            revoked_attestation_ids: HashSet::new(),
            share_dir: dir.path().join(format!("peer-{idx}")),
            allowed_key_ids: vec![key_id.to_string()],
            state_db_path: dir.path().join(format!("mtls-peer-{idx}.db")),
            tls: Some(tls_cfg.clone()),
            key_protection_mode: ShareKeyProtectionMode::LocalTestFileOrEnv,
            enforce_mtls: true,
            production_mode: false,
        };
        assert!(cfg.validate().is_ok());
        let db = Arc::new(DurableState::open(&cfg.state_db_path).unwrap());
        let st =
            Arc::new(PeerDaemonState::new(&cfg, keks[(idx - 1) as usize].clone(), db).unwrap());
        let router = build_peer_router(st);
        let addr = cfg.listen_addr.clone();
        tokio::spawn(async move {
            let _ = serve_router(&addr, router, Some(&tls_cfg)).await;
        });
    }
    tokio::time::sleep(std::time::Duration::from_millis(150)).await;

    let endpoints = vec![
        PeerEndpointConfig {
            party_index: 1,
            base_url: format!("https://127.0.0.1:{p1_port}"),
            ed25519_pubkey_hex: ids.peer_directory[&1].ed25519_pubkey_hex.clone(),
            box_pubkey_hex: ids.peer_directory[&1].box_pubkey_hex.clone(),
            expected_tls_san: Some("peer-1.custody.internal".to_string()),
        },
        PeerEndpointConfig {
            party_index: 2,
            base_url: format!("https://127.0.0.1:{p2_port}"),
            ed25519_pubkey_hex: ids.peer_directory[&2].ed25519_pubkey_hex.clone(),
            box_pubkey_hex: ids.peer_directory[&2].box_pubkey_hex.clone(),
            expected_tls_san: Some("peer-2.custody.internal".to_string()),
        },
    ];
    let ca_bytes = std::fs::read(&ca_pem_path).unwrap();
    let client_id_bytes = std::fs::read(&gw_bundle_path).unwrap();
    let transport: Arc<dyn PeerTransport> = Arc::new(
        HttpPeerTransport::new(
            &endpoints,
            &ids.gw_ed_seed_hex,
            Some(&ca_bytes),
            Some(&client_id_bytes),
        )
        .expect("mTLS HttpPeerTransport init"),
    );

    let gw_tls = TlsMaterialPaths {
        cert_pem_path: gw_cert_path,
        key_pem_path: gw_key_path,
        client_ca_pem_path: Some(ca_pem_path.clone()),
    };
    let gw_cfg = GatewayConfig {
        listen_addr: "127.0.0.1:0".to_string(),
        hmac_secret: SecretHexString {
            value: hmac_secret.to_string(),
        },
        gateway_ed25519_signing_key_hex: SecretHexString {
            value: ids.gw_ed_seed_hex.clone(),
        },
        trusted_attestor_pubkeys: ids.trusted_attestors.clone(),
        revoked_attestation_ids: HashSet::new(),
        allowed_key_ids: vec![key_id.to_string()],
        peers: endpoints,
        threshold_required: 2,
        max_timestamp_drift_secs: 60,
        max_body_bytes: 262_144,
        state_db_path: dir.path().join("mtls-gw.db"),
        tls: Some(gw_tls),
        peer_ca_cert_pem_path: Some(ca_pem_path.clone()),
        peer_client_identity_pem_path: Some(gw_bundle_path.clone()),
        expected_client_sans: vec!["wayones-app.internal".to_string()],
        allow_insecure_http_loopback: false,
        enforce_mtls: true,
        production_mode: false,
    };
    assert!(gw_cfg.validate().is_ok());

    // Prove empty expected_client_sans fails closed in process_gateway_sign when enforce_mtls=true
    let mut empty_sans_cfg = gw_cfg.clone();
    empty_sans_cfg.expected_client_sans = vec![];
    assert_eq!(
        empty_sans_cfg.validate().unwrap_err(),
        "CUSTODY_PRODUCTION_REQUIRES_GATEWAY_CLIENT_SANS"
    );

    // Prove SanPinningServerCertVerifier rejects Peer 1 presenting Peer 2's CA-signed certificate (even on matching 127.0.0.1 IP!)
    let mismatched_pin_transport = HttpPeerTransport::new(
        &[PeerEndpointConfig {
            party_index: 1,
            base_url: format!("https://127.0.0.1:{p2_port}"),
            ed25519_pubkey_hex: ids.peer_directory[&1].ed25519_pubkey_hex.clone(),
            box_pubkey_hex: ids.peer_directory[&1].box_pubkey_hex.clone(),
            expected_tls_san: Some("peer-1.custody.internal".to_string()),
        }],
        &ids.gw_ed_seed_hex,
        Some(&ca_bytes),
        Some(&client_id_bytes),
    )
    .expect("mismatched pin client builds");
    let pin_err = wayones_custody_signer::transport::coordinate_distributed_refresh(
        &(Arc::new(mismatched_pin_transport) as Arc<dyn PeerTransport>),
        &[1],
        key_id,
    )
    .await
    .unwrap_err();
    assert!(
        pin_err.contains("HTTP_UNAVAILABLE")
            || pin_err.contains("certificate")
            || pin_err.contains("ApplicationVerificationFailure"),
        "expected SAN pinning TLS failure, got: {pin_err}"
    );

    let gw = GatewayAppState {
        db: Arc::new(DurableState::open(&gw_cfg.state_db_path).unwrap()),
        config: gw_cfg,
        transport,
        operation_gate: Arc::new(tokio::sync::RwLock::new(())),
    };
    let app_cert = VerifiedClientCert {
        dns_sans: vec!["wayones-app.internal".to_string()],
        ip_sans: vec![],
    };

    // Unauthorized caller mTLS SAN rejected cleanly
    let rogue_cert = VerifiedClientCert {
        dns_sans: vec!["peer-1.custody.internal".to_string()],
        ip_sans: vec![],
    };

    // BTC P2WPKH tx over real mTLS Peer 1 <-> Peer 2!
    let src_btc = compute_btc_address(&parties[0].pk);
    let dest_btc = compute_btc_address(
        &parties[1]
            .derive_from_path("m/0/9", |_| String::new())
            .unwrap()
            .pk,
    );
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
            initiator_user_id: Some("user-btc-1".to_string()),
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
                CustodyUtxoOutputSpec {
                    address: dest_btc,
                    value_sat: "50000".to_string(),
                    role: "payout".to_string(),
                },
                CustodyUtxoOutputSpec {
                    address: src_btc,
                    value_sat: "48500".to_string(),
                    role: "change".to_string(),
                },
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
    let att_btc = sign_policy_auth(
        &ids,
        key_id,
        &btc_intent,
        &d_btc,
        "att-btc-mtls-0000000000001",
    );
    let btc_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-btc-mtls-1".to_string(),
        idempotency_key: Some("idem-btc-mtls-1".to_string()),
        key_id: key_id.to_string(),
        intent_digest: d_btc.clone(),
        intent: btc_intent,
        policy_authorization: Some(att_btc),
    })
    .unwrap();
    let btc_hdrs = make_signed_headers(
        hmac_secret,
        "req-btc-mtls-1",
        Some("idem-btc-mtls-1"),
        &d_btc,
        &btc_body,
        0,
    );

    let (st_rogue, _) = process_gateway_sign(
        &gw,
        Some(&rogue_cert),
        &btc_hdrs,
        btc_body.as_bytes(),
        &mut None,
    )
    .await;
    assert_eq!(st_rogue, StatusCode::FORBIDDEN);

    let (st, res_btc) = process_gateway_sign(
        &gw,
        Some(&app_cert),
        &btc_hdrs,
        btc_body.as_bytes(),
        &mut None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "BTC mTLS sign failed: {res_btc:?}");
    assert!(res_btc["txHash"].as_str().unwrap().len() == 64);

    // TRON TRC20 tx over real mTLS Peer 1 <-> Peer 2!
    let src_tron = compute_tron_address(&parties[0].pk);
    let dest_tron = compute_tron_address(
        &parties[1]
            .derive_from_path("m/0/10", |_| String::new())
            .unwrap()
            .pk,
    );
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
            initiator_user_id: Some("user-tron-1".to_string()),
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
    let att_tron = sign_policy_auth(
        &ids,
        key_id,
        &tron_intent,
        &d_tron,
        "att-tron-mtls-000000000001",
    );
    let tron_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-tron-mtls-2".to_string(),
        idempotency_key: Some("idem-tron-mtls-2".to_string()),
        key_id: key_id.to_string(),
        intent_digest: d_tron.clone(),
        intent: tron_intent,
        policy_authorization: Some(att_tron),
    })
    .unwrap();
    let tron_hdrs = make_signed_headers(
        hmac_secret,
        "req-tron-mtls-2",
        Some("idem-tron-mtls-2"),
        &d_tron,
        &tron_body,
        0,
    );
    let (st, res_tron) = process_gateway_sign(
        &gw,
        Some(&app_cert),
        &tron_hdrs,
        tron_body.as_bytes(),
        &mut None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "TRON mTLS sign failed: {res_tron:?}");
    assert_eq!(res_tron["txHash"], tron_txid);
    assert_eq!(res_tron["rawSignedTxHex"].as_str().unwrap().len(), 130);

    let _ = build_gateway_router;
    let _ = VerifyingKey::from_affine(parties[0].pk);
}

#[tokio::test]
async fn test_gateway_quarantine_restart_fails_closed_on_peer_endpoint_drift() {
    use dkls23_core::protocols::{Abort, AbortReason, PartyIndex};

    let dir = TempDir::new().unwrap();
    let ids = build_test_identities();
    let key_id = "key-quarantine-restart-endpoint-drift";
    let (mut initial_gateway, _) = build_inprocess_gateway(
        &dir,
        &ids,
        key_id,
        &[test_kek(0x61), test_kek(0x62), test_kek(0x63)],
        &[],
        "gateway-quarantine-endpoint-drift-secret-at-least-32-bytes",
        HashSet::new(),
    );

    initial_gateway.config.peers.truncate(2);
    for (index, peer) in initial_gateway.config.peers.iter_mut().enumerate() {
        peer.base_url = format!("http://127.0.0.1:{}", 19001 + index);
    }

    let reporter = PartyIndex::new(1).unwrap();
    let counterparty = PartyIndex::new(2).unwrap();
    let abort = Abort::ban(
        reporter,
        counterparty,
        AbortReason::OtConsistencyCheckFailed { counterparty },
    );
    let first_attempt = propagate_dkls23_ban(&initial_gateway, key_id, "SIGN_PHASE2", abort)
        .await
        .expect_err("initial in-process transport has no quarantine implementation");
    assert!(first_attempt.contains("NOT_ACKNOWLEDGED"));

    let pending_before_restart = initial_gateway
        .db
        .pending_gateway_quarantine_incidents()
        .unwrap();
    assert_eq!(pending_before_restart.len(), 1);
    let incident_id = pending_before_restart[0].incident_id.clone();
    assert_eq!(pending_before_restart[0].pending_party_indices, vec![1, 2]);

    // Simulate an endpoint replacement after restart. The listener is deliberately
    // reachable so the request counter proves the reconciler never contacts it.
    let drift_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let drift_endpoint = format!("http://{}", drift_listener.local_addr().unwrap());
    let request_count = Arc::new(AtomicUsize::new(0));
    let drift_router = axum::Router::new()
        .fallback(|| async { StatusCode::OK })
        .layer(axum::middleware::from_fn_with_state(
            request_count.clone(),
            count_quarantine_http_request,
        ));
    tokio::spawn(async move {
        axum::serve(drift_listener, drift_router).await.unwrap();
    });

    let mut restarted_config = initial_gateway.config.clone();
    restarted_config.peers[0].base_url = drift_endpoint;
    let restarted_db = Arc::new(DurableState::open(&restarted_config.state_db_path).unwrap());
    let http_transport = Arc::new(
        HttpPeerTransport::new(&restarted_config.peers, &ids.gw_ed_seed_hex, None, None).unwrap(),
    );
    let restarted_gateway = GatewayAppState {
        config: restarted_config,
        db: restarted_db,
        transport: http_transport,
        operation_gate: Arc::new(tokio::sync::RwLock::new(())),
    };

    reconcile_gateway_quarantine_once(&restarted_gateway).await;

    assert_eq!(
        request_count.load(Ordering::SeqCst),
        0,
        "identity drift must be rejected before any HTTP request reaches the replacement endpoint"
    );
    let pending_after_restart = restarted_gateway
        .db
        .pending_gateway_quarantine_incidents()
        .unwrap();
    assert_eq!(pending_after_restart.len(), 1);
    assert_eq!(pending_after_restart[0].incident_id, incident_id);
    assert_eq!(pending_after_restart[0].pending_party_indices, vec![1, 2]);
    assert!(restarted_gateway.db.is_key_quarantined(key_id).unwrap());
}
