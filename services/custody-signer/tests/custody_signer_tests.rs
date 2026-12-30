use std::collections::{BTreeMap, HashSet};
use std::path::Path;
use std::sync::Arc;

use axum::http::{HeaderMap, HeaderValue, StatusCode};
use dkls23_secp256k1::{compute_btc_address, compute_eth_address, compute_tron_address};
use ed25519_dalek::{Signer as _, SigningKey};
use hmac::{Hmac, KeyInit, Mac};
use k256::ecdsa::VerifyingKey;
use sha2::{Digest, Sha256};
use tempfile::TempDir;

use wayones_custody_signer::api::{
    build_gateway_router, process_gateway_sign, serve_router, GatewayAppState,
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
    build_authenticated_public_package, party_compressed_pk_hex, replace_party_share_if_unchanged,
    seal_party_share, sealed_share_digest, sign_public_package_attestation, unseal_party_share,
    ShareKek, ShareKeyProtectionMode,
};
use wayones_custody_signer::state::{DurableState, ReservationCheck, SignedTransactionEnvelope};
use wayones_custody_signer::transport::{
    coordinate_distributed_dkg, coordinate_distributed_refresh, coordinate_distributed_repair,
    open_p2p_payload, parse_ed25519_signing_key, seal_p2p_payload, sign_caller_rpc_ed25519,
    DkgPhase1Request, HttpPeerTransport, InstallPublicPackageRequest, PeerRound1Request,
    PeerTransport, VerifiedClientCert,
};

type HmacSha256 = Hmac<Sha256>;

#[test]
fn test_tls_provider_prefers_hybrid_post_quantum_key_exchange() {
    let provider = rustls::crypto::aws_lc_rs::default_provider();
    let groups: Vec<String> = provider
        .kx_groups
        .iter()
        .map(|group| format!("{:?}", group.name()))
        .collect();
    assert_eq!(
        groups.first().map(String::as_str),
        Some("X25519MLKEM768"),
        "signer mTLS must prefer hybrid X25519+ML-KEM-768 key exchange"
    );
}

fn test_seed_hex(label: &str) -> String {
    hex::encode(Sha256::digest(label.as_bytes()))
}

fn test_kek(byte: u8) -> ShareKek {
    ShareKek::from_bytes([byte; 32]).expect("valid test kek")
}

fn build_test_peer_state(share_dir: &Path, allowed_key_ids: Vec<String>) -> PeerDaemonState {
    let ids = build_test_identities();
    let config = wayones_custody_signer::config::PeerDaemonConfig {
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
        peer_directory: ids.peer_directory,
        trusted_attestor_pubkeys: BTreeMap::new(),
        revoked_attestation_ids: HashSet::new(),
        share_dir: share_dir.to_path_buf(),
        allowed_key_ids,
        state_db_path: Path::new("test-peer-state.sqlite").to_path_buf(),
        tls: None,
        key_protection_mode: ShareKeyProtectionMode::LocalTestFileOrEnv,
        enforce_mtls: false,
        production_mode: false,
    };
    PeerDaemonState::new(
        &config,
        Arc::new(test_kek(0x11)),
        Arc::new(DurableState::open_in_memory_test_only().unwrap()),
    )
    .expect("test peer state")
}

#[test]
fn test_peer_dkg_rejects_non_two_of_three_before_reserving_key_id() {
    let dir = TempDir::new().unwrap();
    let key_id = "peer-dkg-invalid-parameters";
    let state = build_test_peer_state(dir.path(), vec![key_id.to_string()]);

    for (threshold, share_count) in [(1, 3), (3, 3), (2, 2), (2, 4), (0, 3), (2, 0)] {
        let error = state
            .handle_dkg_phase1(DkgPhase1Request {
                ceremony_id: format!("invalid-{threshold}-{share_count}"),
                key_id: key_id.to_string(),
                session_id_hex: "11".repeat(32),
                threshold,
                share_count,
            })
            .expect_err("peer must reject every non-2-of-3 DKG configuration");
        assert_eq!(
            error, "PEER_DKG_REQUIRES_TWO_OF_THREE",
            "unexpected result for threshold={threshold}, share_count={share_count}"
        );
    }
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

fn install_test_authenticated_public_package(
    peers: &[&PeerDaemonState],
    ids: &TestClusterIdentities,
    key_id: &str,
    party_sample: &dkls23_secp256k1::Party,
    pkg: &dkls23_secp256k1::PublicKeyPackage,
) {
    let ceremony_id = format!("test-dkg-{key_id}");
    let session_id_hex = hex::encode(&party_sample.session_id);
    let pk_hex = party_compressed_pk_hex(party_sample);
    let cc_hex = hex::encode(party_sample.derivation_data.chain_code);
    let xpub = wayones_custody_signer::mpc::export_account_extended_pubkey(
        &party_sample.pk,
        &party_sample.derivation_data.chain_code,
        false,
    )
    .unwrap();
    let zpub = wayones_custody_signer::mpc::export_account_extended_pubkey(
        &party_sample.pk,
        &party_sample.derivation_data.chain_code,
        true,
    )
    .unwrap();
    let mut auth_pkg = build_authenticated_public_package(
        "dkg",
        &ceremony_id,
        &session_id_hex,
        key_id,
        0,
        &pk_hex,
        &cc_hex,
        &xpub,
        &zpub,
        &dkls23_secp256k1::compute_eth_address(&party_sample.pk),
        &dkls23_secp256k1::compute_tron_address(&party_sample.pk),
        &dkls23_secp256k1::compute_btc_address(&party_sample.pk),
        pkg.clone(),
    )
    .unwrap();
    for idx in 1..=3u8 {
        let sk = parse_ed25519_signing_key(&ids.peer_ed_seeds[&idx]).unwrap();
        auth_pkg
            .peer_attestations
            .push(sign_public_package_attestation(&auth_pkg, idx, &sk).unwrap());
    }
    for peer in peers {
        peer.handle_install_public_package(InstallPublicPackageRequest {
            ceremony_id: format!("{ceremony_id}:install:{}", peer.party_index),
            package: auth_pkg.clone(),
        })
        .expect("test authenticated public package install succeeds");
    }
}

#[test]
fn test_peer_key_share_preflight_accepts_valid_allowlisted_share() {
    let dir = TempDir::new().unwrap();
    let key_id = "wayones-preflight-valid";
    let (_pk, _eth, _cc, _keks, pkg) = setup_sealed_3of3(&dir, key_id);
    let state = build_test_peer_state(&dir.path().join("peer-1"), vec![key_id.to_string()]);
    let party1 =
        unseal_party_share(&state.share_file_path(key_id), 1, key_id, &test_kek(0x11)).unwrap();
    let ids = build_test_identities();
    install_test_authenticated_public_package(&[&state], &ids, key_id, &party1, &pkg);
    assert!(state.validate_key_share_preflight(key_id).is_ok());
}

#[test]
fn test_peer_key_share_preflight_rejects_missing_share() {
    let dir = TempDir::new().unwrap();
    let key_id = "wayones-preflight-missing";
    let share_dir = dir.path().join("peer-1");
    std::fs::create_dir_all(&share_dir).unwrap();
    let state = build_test_peer_state(&share_dir, vec![key_id.to_string()]);
    assert_eq!(
        state.validate_key_share_preflight(key_id).unwrap_err(),
        "PEER_PREFLIGHT_SHARE_INVALID"
    );
}

#[test]
fn test_peer_key_share_preflight_rejects_corrupt_share() {
    let dir = TempDir::new().unwrap();
    let key_id = "wayones-preflight-corrupt";
    let share_dir = dir.path().join("peer-1");
    std::fs::create_dir_all(&share_dir).unwrap();
    std::fs::write(
        share_dir.join(format!("{key_id}.party1.sealed.json")),
        "{not-json",
    )
    .unwrap();
    let state = build_test_peer_state(&share_dir, vec![key_id.to_string()]);
    assert_eq!(
        state.validate_key_share_preflight(key_id).unwrap_err(),
        "PEER_PREFLIGHT_SHARE_INVALID"
    );
}

#[test]
fn test_peer_key_share_preflight_rejects_non_allowlisted_key() {
    let dir = TempDir::new().unwrap();
    let key_id = "wayones-preflight-unauthorized";
    let state = build_test_peer_state(
        &dir.path().join("peer-1"),
        vec!["different-key".to_string()],
    );
    assert_eq!(
        state.validate_key_share_preflight(key_id).unwrap_err(),
        "PEER_PREFLIGHT_KEY_ID_UNAUTHORIZED"
    );
}

#[test]
fn test_peer_key_share_preflight_rejects_path_like_key_id() {
    let dir = TempDir::new().unwrap();
    let state = build_test_peer_state(dir.path(), vec!["../outside".to_string()]);
    assert_eq!(
        state
            .validate_key_share_preflight("../outside")
            .unwrap_err(),
        "PEER_PREFLIGHT_KEY_ID_INVALID"
    );
}

#[test]
fn test_sealed_share_loader_rejects_oversized_file() {
    let dir = TempDir::new().unwrap();
    let path = dir.path().join("oversized.party1.sealed.json");
    let file = std::fs::File::create(&path).unwrap();
    file.set_len(4 * 1024 * 1024 + 1).unwrap();
    let error = unseal_party_share(&path, 1, "oversized", &test_kek(0x11)).unwrap_err();
    assert_eq!(error, "CUSTODY_SHARE_FILE_TOO_LARGE");
}

#[cfg(unix)]
#[test]
fn test_sealed_share_loader_rejects_symlink_paths() {
    use std::os::unix::fs::symlink;

    let dir = TempDir::new().unwrap();
    let key_id = "wayones-symlink-share";
    let _ = setup_sealed_3of3(&dir, key_id);
    let source = dir
        .path()
        .join("peer-1")
        .join(format!("{key_id}.party1.sealed.json"));
    let link_dir = dir.path().join("link-peer");
    std::fs::create_dir_all(&link_dir).unwrap();
    let link = link_dir.join(format!("{key_id}.party1.sealed.json"));
    symlink(&source, &link).unwrap();

    let err = unseal_party_share(&link, 1, key_id, &test_kek(0x11))
        .expect_err("a symlink must never be accepted as a key-share file");
    assert!(
        err.contains("NOFOLLOW") || err.contains("SYMLINK") || err.contains("REPARSE"),
        "unexpected symlink rejection error: {err}"
    );
}

#[cfg(windows)]
#[test]
fn test_sealed_share_loader_rejects_windows_reparse_point() {
    use std::os::windows::fs::symlink_file;

    let dir = TempDir::new().unwrap();
    let key_id = "wayones-reparse-share";
    let source_dir = dir.path().join("peer-1");
    std::fs::create_dir_all(&source_dir).unwrap();
    let source = source_dir.join(format!("{key_id}.party1.sealed.json"));
    // The loader must reject the reparse point before parsing its target, so a
    // real DKG ceremony is unnecessary and would make this filesystem test slow.
    std::fs::write(&source, b"fixture; content is never read").unwrap();
    let link_dir = dir.path().join("reparse-peer");
    std::fs::create_dir_all(&link_dir).unwrap();
    let link = link_dir.join(format!("{key_id}.party1.sealed.json"));
    if let Err(error) = symlink_file(&source, &link) {
        if error.kind() == std::io::ErrorKind::PermissionDenied
            || error.raw_os_error() == Some(1314)
        {
            eprintln!("skipping reparse-point assertion: Windows symlink privilege unavailable");
            return;
        }
        panic!("failed to create Windows file symlink: {error}");
    }

    let err = unseal_party_share(&link, 1, key_id, &test_kek(0x11))
        .expect_err("a Windows reparse-point symlink must never be accepted as a key-share file");
    assert!(
        err.contains("REPARSE_POINT") || err.contains("OPEN_NOFOLLOW"),
        "unexpected reparse-point rejection error: {err}"
    );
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
            let peer_state =
                PeerDaemonState::new(&cfg, Arc::new(keks[(idx - 1) as usize].clone()), db)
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
        signing_plan_provider: None,
    };
    (gw, peer_map)
}

#[test]
fn test_legacy_caller_approval_hints_do_not_change_signing_intent_digest() {
    let mut intent = build_erc20_intent(
        "0x1111111111111111111111111111111111111111",
        "0x2222222222222222222222222222222222222222",
        "key-approval-parity",
        "wd-approval-parity-01",
        "1000000",
    );
    let baseline = compute_canonical_signing_intent_digest(&intent);

    let context = intent.policy_context.as_mut().unwrap();
    context.dual_approval_threshold_usd = Some(serde_json::Number::from(1));
    context.approvals = Some(vec![CustodyApprovalRecord {
        approver_id: "untrusted-caller-admin".to_string(),
        role: "super_admin".to_string(),
        totp_verified: true,
        approved_at_iso: chrono::Utc::now().to_rfc3339(),
        approval_signature_digest: hex::encode(Sha256::digest(b"caller-controlled-approval")),
    }]);

    assert_eq!(
        compute_canonical_signing_intent_digest(&intent),
        baseline,
        "caller-controlled approval hints must not alter the canonical intent digest"
    );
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
        let st = Arc::new(
            PeerDaemonState::new(&cfg, Arc::new(keks[(idx - 1) as usize].clone()), db).unwrap(),
        );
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
        Arc::new(
            PeerDaemonState::new(&p2_new_cfg, Arc::new(new_kek_2.clone()), p2_new_db).unwrap(),
        ),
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

    // A second ceremony/import must never replace the first provisioned share.
    let original_bytes = std::fs::read(&path).expect("read original sealed share");
    let overwrite = seal_party_share("main-k1", &parties[0], &kek, &path);
    assert!(overwrite
        .unwrap_err()
        .contains("CUSTODY_SHARE_COMMIT_NO_CLOBBER_FAILED"));
    assert_eq!(
        std::fs::read(&path).expect("read preserved sealed share"),
        original_bytes
    );

    // Refresh may replace only the exact sealed-share version captured at phase 1.
    let refresh_expected_digest = sealed_share_digest(&path).expect("digest current share");
    replace_party_share_if_unchanged(
        "main-k1",
        &parties[0],
        &kek,
        &path,
        &refresh_expected_digest,
    )
    .expect("refresh atomically replaces the expected share version");
    let stale_refresh = replace_party_share_if_unchanged(
        "main-k1",
        &parties[0],
        &kek,
        &path,
        &refresh_expected_digest,
    )
    .expect_err("a stale refresh must not overwrite a newer share version");
    assert!(stale_refresh.contains("CUSTODY_SHARE_REPLACE_STALE_CURRENT_SHARE"));

    // Two independent refresh contenders using the same phase-1 digest must not both commit.
    let concurrent_expected = sealed_share_digest(&path).expect("digest before concurrent refresh");
    let barrier = std::sync::Barrier::new(3);
    let outcomes = std::thread::scope(|scope| {
        let first = scope.spawn(|| {
            barrier.wait();
            replace_party_share_if_unchanged(
                "main-k1",
                &parties[0],
                &kek,
                &path,
                &concurrent_expected,
            )
        });
        let second = scope.spawn(|| {
            barrier.wait();
            replace_party_share_if_unchanged(
                "main-k1",
                &parties[0],
                &kek,
                &path,
                &concurrent_expected,
            )
        });
        barrier.wait();
        [
            first.join().expect("first refresh thread"),
            second.join().expect("second refresh thread"),
        ]
    });
    assert_eq!(outcomes.iter().filter(|result| result.is_ok()).count(), 1);
    let stale_count = outcomes
        .iter()
        .filter(|result| {
            result
                .as_ref()
                .is_err_and(|err| err.contains("CUSTODY_SHARE_REPLACE_STALE_CURRENT_SHARE"))
        })
        .count();
    assert_eq!(
        stale_count, 1,
        "exactly one concurrent refresh must observe the stale digest"
    );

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
        PeerEndpointConfig {
            party_index: 3,
            base_url: "https://peer-3.custody.internal:9443".to_string(),
            ed25519_pubkey_hex: ids.peer_directory[&3].ed25519_pubkey_hex.clone(),
            box_pubkey_hex: ids.peer_directory[&3].box_pubkey_hex.clone(),
            expected_tls_san: Some("peer-3.custody.internal".to_string()),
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
        production_mode: false,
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
    let production_peer_directory: BTreeMap<u8, TrustedPeerIdentity> = (1u8..=3)
        .map(|party_index| {
            let identity = ids
                .peer_directory
                .get(&party_index)
                .expect("test identity for each production party")
                .clone();
            (party_index, identity)
        })
        .collect();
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
        peer_directory: production_peer_directory,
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
    let peer_st = PeerDaemonState::new(&cfg, Arc::new(test_kek(0x12)), db).unwrap();

    let gw_cert = VerifiedClientCert {
        dns_sans: vec!["gateway.custody.internal".to_string()],
        ip_sans: vec![],
        common_names: vec!["gateway.custody.internal".to_string()],
    };
    let peer1_cert = VerifiedClientCert {
        dns_sans: vec!["peer-1.custody.internal".to_string()],
        ip_sans: vec![],
        common_names: vec!["peer-1.custody.internal".to_string()],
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
async fn test_peer_preflight_route_requires_gateway_signature() {
    use tower::ServiceExt;

    let dir = TempDir::new().unwrap();
    let state = Arc::new(build_test_peer_state(
        dir.path(),
        vec!["route-key".to_string()],
    ));
    let router = build_peer_router(state);
    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/peer/preflight")
        .header("content-type", "application/json")
        .header("X-Wayones-Caller-Role", "gateway")
        .body(axum::body::Body::from(
            r#"{"sessionKey":"route-session-unauth","keyId":"route-key"}"#,
        ))
        .unwrap();
    let response = router.oneshot(req).await.unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn test_peer_preflight_route_hides_share_failure_details() {
    use tower::ServiceExt;

    let dir = TempDir::new().unwrap();
    let state = Arc::new(build_test_peer_state(
        dir.path(),
        vec!["route-key".to_string()],
    ));
    let router = build_peer_router(state);
    let session = "route-session-authorized";
    let raw_body = r#"{"sessionKey":"route-session-authorized","keyId":"route-key"}"#;
    let now = chrono::Utc::now().timestamp();
    let nonce = "route-preflight-nonce-0001";
    let gateway_key = wayones_custody_signer::transport::parse_ed25519_signing_key(&test_seed_hex(
        "wayones-test-gateway-ed25519-v1",
    ))
    .unwrap();
    let signature =
        sign_caller_rpc_ed25519(&gateway_key, "gateway", 1, now, nonce, session, raw_body);
    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/peer/preflight")
        .header("content-type", "application/json")
        .header("X-Wayones-Caller-Role", "gateway")
        .header("X-Wayones-Caller-Timestamp", now.to_string())
        .header("X-Wayones-Caller-Nonce", nonce)
        .header("X-Wayones-Peer-Session", session)
        .header("X-Wayones-Caller-Ed25519-Sig", signature)
        .body(axum::body::Body::from(raw_body))
        .unwrap();
    let response = router.oneshot(req).await.unwrap();
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    let body = axum::body::to_bytes(response.into_body(), 4096)
        .await
        .unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json["error"], "PREFLIGHT_KEY_SHARE_NOT_READY");
    assert!(!body
        .windows(b"CUSTODY_SHARE_JSON_DECODE_FAILED".len())
        .any(|window| window == b"CUSTODY_SHARE_JSON_DECODE_FAILED"));
}

#[tokio::test]
async fn test_peer_healthz_requires_mtls_before_hsm_probe() {
    use tower::ServiceExt;

    let dir = TempDir::new().unwrap();
    let mut state = build_test_peer_state(dir.path(), vec!["health-key".to_string()]);
    state.enforce_mtls = true;
    let router = build_peer_router(Arc::new(state));
    let req = axum::http::Request::builder()
        .method("GET")
        .uri("/healthz")
        .body(axum::body::Body::empty())
        .unwrap();
    let response = router.oneshot(req).await.unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    let body = axum::body::to_bytes(response.into_body(), 1024)
        .await
        .unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json["status"], "unauthorized");
}

#[tokio::test]
async fn test_peer_healthz_requires_mtls_in_production_mode_even_without_flag() {
    use tower::ServiceExt;

    let dir = TempDir::new().unwrap();
    let mut state = build_test_peer_state(dir.path(), vec!["health-production-key".to_string()]);
    state.production_mode = true;
    state.enforce_mtls = false;
    let router = build_peer_router(Arc::new(state));
    let req = axum::http::Request::builder()
        .method("GET")
        .uri("/healthz")
        .body(axum::body::Body::empty())
        .unwrap();
    let response = router.oneshot(req).await.unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    let body = axum::body::to_bytes(response.into_body(), 1024)
        .await
        .unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json["status"], "unauthorized");
}

#[tokio::test]
async fn test_peer_healthz_returns_coarse_healthy_status_without_mtls_policy() {
    use tower::ServiceExt;

    let dir = TempDir::new().unwrap();
    let state = build_test_peer_state(dir.path(), vec!["health-key".to_string()]);
    let router = build_peer_router(Arc::new(state));
    let req = axum::http::Request::builder()
        .method("GET")
        .uri("/healthz")
        .body(axum::body::Body::empty())
        .unwrap();
    let response = router.oneshot(req).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = axum::body::to_bytes(response.into_body(), 2048)
        .await
        .unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json["status"], "ok");
    assert_eq!(json["checks"]["shareProtection"], "ok");
    assert_eq!(json["checks"]["auditIntegrity"], "ok");
    assert!(!body.windows(b"CUSTODY_".len()).any(|w| w == b"CUSTODY_"));
}

#[tokio::test]
async fn test_peer_healthz_fails_closed_when_share_protection_is_unavailable() {
    use tower::ServiceExt;
    use wayones_custody_signer::share_store::{SealedSharePayload, ShareProtectionProvider};
    use zeroize::Zeroizing;

    struct UnhealthyProtection;
    impl ShareProtectionProvider for UnhealthyProtection {
        fn seal(
            &self,
            _key_id: &str,
            _aad: &[u8],
            _plaintext: &[u8],
        ) -> Result<SealedSharePayload, String> {
            Err("internal token detail must not leak".to_string())
        }
        fn unseal(
            &self,
            _key_id: &str,
            _aad: &[u8],
            _nonce: &[u8],
            _ciphertext: &[u8],
        ) -> Result<Zeroizing<Vec<u8>>, String> {
            Err("internal token detail must not leak".to_string())
        }
        fn health_check(&self) -> Result<(), String> {
            Err("internal token detail must not leak".to_string())
        }
    }

    let dir = TempDir::new().unwrap();
    let mut state = build_test_peer_state(dir.path(), vec!["health-key".to_string()]);
    state.share_protection = Arc::new(UnhealthyProtection);
    let router = build_peer_router(Arc::new(state));
    let req = axum::http::Request::builder()
        .method("GET")
        .uri("/healthz")
        .body(axum::body::Body::empty())
        .unwrap();
    let response = router.oneshot(req).await.unwrap();
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    let body = axum::body::to_bytes(response.into_body(), 2048)
        .await
        .unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json["status"], "degraded");
    assert_eq!(json["checks"]["shareProtection"], "unavailable");
    assert_eq!(json["checks"]["auditIntegrity"], "ok");
    assert!(!body
        .windows(b"internal token detail".len())
        .any(|w| w == b"internal token detail"));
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
        PeerDaemonState::new(&cfg, Arc::new(test_kek(0x11)), db).unwrap(),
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
async fn test_gateway_adversarial_attacks_replay_failover_and_attestations() {
    let dir = TempDir::new().unwrap();
    let ids = build_test_identities();
    let key_id = "wayones-main-2026";
    let hmac_secret = "gateway-hmac-secret-at-least-32-bytes-long";
    let (_pk_hex, src_eth, _cc, keks, pkg) = setup_sealed_3of3(&dir, key_id);

    let mut revoked = HashSet::new();
    revoked.insert("att-revoked-0000000000000001".to_string());

    // Peers 1 and 3 online, Peer 2 offline -> proves automatic quorum failover {1,3}
    let (gw, peer_map) =
        build_inprocess_gateway(&dir, &ids, key_id, &keks, &[1, 3], hmac_secret, revoked);
    let party1 =
        unseal_party_share(&peer_map[&1].share_file_path(key_id), 1, key_id, &keks[0]).unwrap();
    let peer_refs: Vec<&PeerDaemonState> = peer_map.values().map(|p| p.as_ref()).collect();
    install_test_authenticated_public_package(&peer_refs, &ids, key_id, &party1, &pkg);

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
        operation_row_id: None,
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
    let (st, v0) = process_gateway_sign(&gw, None, &hdrs0, missing_att_body.as_bytes()).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(v0["error"], "CUSTODY_GATEWAY_POLICY_ATTESTATION_REQUIRED");

    // B. Forged policyAuthorization signature -> MUST reject!
    let mut forged_att = valid_att.clone();
    forged_att.signature_hex = "ab".repeat(64);
    let forged_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-forged-att".to_string(),
        operation_row_id: None,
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
    let (st, vf) = process_gateway_sign(&gw, None, &hdrs_f, forged_body.as_bytes()).await;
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
        operation_row_id: None,
        idempotency_key: None,
        key_id: key_id.to_string(),
        intent_digest: digest.clone(),
        intent: intent.clone(),
        policy_authorization: Some(rev_att),
    })
    .unwrap();
    let hdrs_rev = make_signed_headers(hmac_secret, "req-rev-att", None, &digest, &rev_body, 0);
    let (st, vrev) = process_gateway_sign(&gw, None, &hdrs_rev, rev_body.as_bytes()).await;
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
        operation_row_id: None,
        idempotency_key: None,
        key_id: key_id.to_string(),
        intent_digest: digest.clone(),
        intent: intent.clone(),
        policy_authorization: Some(self_att),
    })
    .unwrap();
    let hdrs_self = make_signed_headers(hmac_secret, "req-self-att", None, &digest, &self_body, 0);
    let (st, vself) = process_gateway_sign(&gw, None, &hdrs_self, self_body.as_bytes()).await;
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
        operation_row_id: None,
        idempotency_key: None,
        key_id: key_id.to_string(),
        intent_digest: digest.clone(),
        intent: intent.clone(),
        policy_authorization: Some(sup_att),
    })
    .unwrap();
    let hdrs_sup = make_signed_headers(hmac_secret, "req-sup-att", None, &digest, &sup_body, 0);
    let (st, vsup) = process_gateway_sign(&gw, None, &hdrs_sup, sup_body.as_bytes()).await;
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
        operation_row_id: None,
        idempotency_key: None,
        key_id: key_id.to_string(),
        intent_digest: digest.clone(),
        intent: intent.clone(),
        policy_authorization: Some(exp_att),
    })
    .unwrap();
    let hdrs_expa =
        make_signed_headers(hmac_secret, "req-exp-att", None, &digest, &exp_att_body, 0);
    let (st, vexpa) = process_gateway_sign(&gw, None, &hdrs_expa, exp_att_body.as_bytes()).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(vexpa["error"]
        .as_str()
        .unwrap()
        .contains("POLICY_ATTESTATION_EXPIRED"));

    // G. Stale AAL2 approval (older than the database 12-hour limit) -> MUST reject!
    let mut stale_aal2_payload = valid_att.payload.clone();
    stale_aal2_payload.attestation_id = "att-stale-aal2-00000000000001".to_string();
    stale_aal2_payload.approved_by[0].aal2_session_verified_at_iso =
        (chrono::Utc::now() - chrono::Duration::hours(13)).to_rfc3339();
    let stale_aal2_att = sign_policy_auth_payload(&ids, stale_aal2_payload);
    let stale_aal2_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-stale-aal2".to_string(),
        operation_row_id: None,
        idempotency_key: None,
        key_id: key_id.to_string(),
        intent_digest: digest.clone(),
        intent: intent.clone(),
        policy_authorization: Some(stale_aal2_att),
    })
    .unwrap();
    let hdrs_stale_aal2 = make_signed_headers(
        hmac_secret,
        "req-stale-aal2",
        None,
        &digest,
        &stale_aal2_body,
        0,
    );
    let (st, v_stale_aal2) =
        process_gateway_sign(&gw, None, &hdrs_stale_aal2, stale_aal2_body.as_bytes()).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(v_stale_aal2["error"]
        .as_str()
        .unwrap()
        .contains("POLICY_ATTESTATION_APPROVAL_UNVERIFIED"));

    // H. approvals_required = 0 (unapproved custody op) -> MUST reject!
    let mut zero_app_payload = valid_att.payload.clone();
    zero_app_payload.attestation_id = "att-zero-app-000000000000001".to_string();
    zero_app_payload.approvals_required = 0;
    zero_app_payload.approved_by = vec![];
    let zero_att = sign_policy_auth_payload(&ids, zero_app_payload);
    let zero_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-zero-att".to_string(),
        operation_row_id: None,
        idempotency_key: None,
        key_id: key_id.to_string(),
        intent_digest: digest.clone(),
        intent: intent.clone(),
        policy_authorization: Some(zero_att),
    })
    .unwrap();
    let hdrs_zero = make_signed_headers(hmac_secret, "req-zero-att", None, &digest, &zero_body, 0);
    let (st, vzero) = process_gateway_sign(&gw, None, &hdrs_zero, zero_body.as_bytes()).await;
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
        operation_row_id: None,
        idempotency_key: None,
        key_id: key_id.to_string(),
        intent_digest: digest.clone(),
        intent: intent.clone(),
        policy_authorization: Some(kyt_mis_att),
    })
    .unwrap();
    let hdrs_kmis =
        make_signed_headers(hmac_secret, "req-kyt-mis", None, &digest, &kyt_mis_body, 0);
    let (st, vkmis) = process_gateway_sign(&gw, None, &hdrs_kmis, kyt_mis_body.as_bytes()).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(vkmis["error"]
        .as_str()
        .unwrap()
        .contains("POLICY_ATTESTATION_KYT_REF_MISMATCH"));

    // Valid body prepared for remaining tests
    let req_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-ok-1".to_string(),
        operation_row_id: None,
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
    let (st, _) = process_gateway_sign(&gw, None, &bad_hdrs, req_body.as_bytes()).await;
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
    let (st, _) = process_gateway_sign(&gw, None, &exp_hdrs, req_body.as_bytes()).await;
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
    let (st, body_val) = process_gateway_sign(&gw, None, &good_hdrs, req_body.as_bytes()).await;
    assert_eq!(st, StatusCode::OK, "expected OK, got: {body_val:?}");
    assert_eq!(body_val["participatingPeers"], serde_json::json!([1, 3]));
    let first_tx_hash = body_val["txHash"].as_str().unwrap().to_string();
    assert!(first_tx_hash.starts_with("0x") && first_tx_hash.len() == 66);

    // 4. Request replay -> 409
    let (st, err_v) = process_gateway_sign(&gw, None, &good_hdrs, req_body.as_bytes()).await;
    assert_eq!(st, StatusCode::CONFLICT);
    assert_eq!(err_v["error"], "CUSTODY_GATEWAY_REQUEST_REPLAY_DETECTED");

    // 5. Idempotent retry with new request_id & same idempotency_key + digest -> returns identical envelope!
    let retry_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-retry-2".to_string(),
        operation_row_id: None,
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
    let (st, retry_val) = process_gateway_sign(&gw, None, &retry_hdrs, retry_body.as_bytes()).await;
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
        operation_row_id: None,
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
        process_gateway_sign(&gw, None, &op_rep_hdrs, op_rep_body.as_bytes()).await;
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
        operation_row_id: None,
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
        process_gateway_sign(&gw, None, &op_rep_hdrs2, op_rep_body2.as_bytes()).await;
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
        operation_row_id: None,
        idempotency_key: None,
        key_id: key_id.to_string(),
        intent_digest: d_sub.clone(),
        intent: dest_sub,
        policy_authorization: Some(sub_att),
    })
    .unwrap();
    let sub_hdrs = make_signed_headers(hmac_secret, "req-sub-5", None, &d_sub, &sub_body, 0);
    let (st, sub_v) = process_gateway_sign(&gw, None, &sub_hdrs, sub_body.as_bytes()).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(sub_v["error"]
        .as_str()
        .unwrap()
        .contains("CALLDATA_RECIPIENT_MISMATCH"));

    // 9. Unauthorized key_id -> 403
    let unauth_body = serde_json::to_string(&GatewaySignRequest {
        request_id: "req-key-6".to_string(),
        operation_row_id: None,
        idempotency_key: None,
        key_id: "rogue-key".to_string(),
        intent_digest: digest.clone(),
        intent: intent.clone(),
        policy_authorization: Some(valid_att.clone()),
    })
    .unwrap();
    let unauth_hdrs = make_signed_headers(hmac_secret, "req-key-6", None, &digest, &unauth_body, 0);
    let audit_fault = rusqlite::Connection::open(&gw.config.state_db_path).unwrap();
    audit_fault
        .execute_batch(
            "CREATE TRIGGER reject_gateway_audit BEFORE INSERT ON gateway_audit_events
         BEGIN SELECT RAISE(ABORT, 'injected audit outage'); END;",
        )
        .unwrap();
    let (st, audit_error) =
        process_gateway_sign(&gw, None, &unauth_hdrs, unauth_body.as_bytes()).await;
    assert_eq!(st, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(audit_error["error"], "CUSTODY_GATEWAY_AUDIT_WRITE_FAILED");
    audit_fault
        .execute_batch("DROP TRIGGER reject_gateway_audit;")
        .unwrap();

    let (st, _) = process_gateway_sign(&gw, None, &unauth_hdrs, unauth_body.as_bytes()).await;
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
        operation_row_id: None,
        idempotency_key: None,
        key_id: key_id.to_string(),
        intent_digest: d_ltc.clone(),
        intent: ltc_intent,
        policy_authorization: Some(ltc_att),
    })
    .unwrap();
    let ltc_hdrs = make_signed_headers(hmac_secret, "req-ltc-7", None, &d_ltc, &ltc_body, 0);
    let (st, ltc_v) = process_gateway_sign(&gw, None, &ltc_hdrs, ltc_body.as_bytes()).await;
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
        lease_authorization: None,
    });
    assert!(peer_err.is_err());

    // 12. Audit hash chain integrity verified with zero breaks
    let count = gw.db.verify_audit_chain().expect("audit hash chain valid");
    assert!(count >= 4);
}

#[test]
fn test_gateway_audit_hash_chain_detects_payload_tampering() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("audit-chain.db");
    let db = DurableState::open(&db_path).unwrap();

    db.append_audit_event(
        "audit-event-1",
        "2026-12-27T00:00:00Z",
        "request-audit-1",
        Some("idem-audit-1"),
        "operation-audit-1",
        "key-audit-1",
        "digest-audit-1",
        Some("session-audit-1"),
        Some(&[1, 2]),
        "REJECTED",
        Some("policy-denied"),
        None,
    )
    .unwrap();
    db.append_audit_event(
        "audit-event-2",
        "2026-12-27T00:00:01Z",
        "request-audit-2",
        None,
        "operation-audit-2",
        "key-audit-1",
        "digest-audit-2",
        None,
        None,
        "SIGNED",
        None,
        Some("tx-hash-2"),
    )
    .unwrap();
    assert_eq!(db.verify_audit_chain().unwrap(), 2);
    drop(db);

    let tamper_conn = rusqlite::Connection::open(&db_path).unwrap();
    tamper_conn
        .execute(
            "UPDATE gateway_audit_events SET reason = 'rewritten-after-the-fact' WHERE event_id = 'audit-event-1'",
            [],
        )
        .unwrap();
    drop(tamper_conn);

    let reopened = DurableState::open(&db_path).unwrap();
    assert_eq!(
        reopened.verify_audit_chain().unwrap_err(),
        "CUSTODY_AUDIT_ENTRY_HASH_MISMATCH"
    );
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
        db.record_peer_ceremony_phase("cer-completed-4", "refresh", 1, "k1", 0, 4, &now_iso)
            .unwrap();
    }
    // Simulated restart: reopening DB calls retire_interrupted_sessions_on_startup()
    let reopened = DurableState::open(&db_path).unwrap();
    let s1_err = reopened
        .record_peer_phase("sess-inflight-1", 1, "k1", "dig-1", 1, 2, &now_iso)
        .unwrap_err();
    assert_eq!(s1_err, "CUSTODY_PEER_SESSION_INTERRUPTED_RETIRED"); // A retired identifier must not be reusable by replaying the initial phase.
    let s1_reinit_err = reopened
        .record_peer_phase("sess-inflight-1", 1, "k1", "dig-1", 0, 1, &now_iso)
        .unwrap_err();
    assert_eq!(s1_reinit_err, "CUSTODY_PEER_SESSION_INTERRUPTED_RETIRED");

    let c1_err = reopened
        .record_peer_ceremony_phase("cer-inflight-1", "dkg", 1, "k1", 2, 3, &now_iso)
        .unwrap_err();
    assert_eq!(c1_err, "CUSTODY_PEER_CEREMONY_INTERRUPTED_RETIRED"); // DKG/refresh ceremony identifiers are equally non-reusable after restart.
    let c1_reinit_err = reopened
        .record_peer_ceremony_phase("cer-inflight-1", "dkg", 1, "k1", 0, 1, &now_iso)
        .unwrap_err();
    assert_eq!(c1_reinit_err, "CUSTODY_PEER_CEREMONY_INTERRUPTED_RETIRED");

    let s4_err = reopened
        .record_peer_phase("sess-completed-2", 1, "k1", "dig-2", 4, 5, &now_iso)
        .unwrap_err();
    assert_eq!(s4_err, "CUSTODY_PEER_SESSION_INTERRUPTED_RETIRED");

    let c4_err = reopened
        .record_peer_ceremony_phase("cer-completed-4", "refresh", 1, "k1", 4, 5, &now_iso)
        .unwrap_err();
    assert_eq!(c4_err, "CUSTODY_PEER_CEREMONY_INTERRUPTED_RETIRED");

    reopened
        .record_peer_phase("sess-party-bound", 1, "k1", "dig-party", 0, 1, &now_iso)
        .unwrap();
    let party_err = reopened
        .record_peer_phase("sess-party-bound", 2, "k1", "dig-party", 1, 2, &now_iso)
        .unwrap_err();
    assert_eq!(party_err, "CUSTODY_PEER_SESSION_PARTY_MISMATCH");

    reopened
        .record_peer_ceremony_phase("cer-party-bound", "dkg", 1, "k1", 0, 1, &now_iso)
        .unwrap();
    let ceremony_party_err = reopened
        .record_peer_ceremony_phase("cer-party-bound", "dkg", 2, "k1", 1, 2, &now_iso)
        .unwrap_err();
    assert_eq!(ceremony_party_err, "CUSTODY_PEER_CEREMONY_PARTY_MISMATCH");
}

#[test]
fn test_peer_dkg_key_reservation_is_atomic_unique_and_survives_restart() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("peer-dkg-key-reservation.db");
    let now_iso = chrono::Utc::now().to_rfc3339();

    {
        let db = DurableState::open(&db_path).unwrap();
        db.reserve_peer_dkg_key("dkg-ceremony-a", 1, "wallet-root-a", &now_iso)
            .unwrap();

        let duplicate_key = db
            .reserve_peer_dkg_key("dkg-ceremony-b", 1, "wallet-root-a", &now_iso)
            .unwrap_err();
        assert_eq!(duplicate_key, "CUSTODY_PEER_DKG_KEY_ALREADY_RESERVED");

        let duplicate_ceremony = db
            .reserve_peer_dkg_key("dkg-ceremony-a", 1, "wallet-root-b", &now_iso)
            .unwrap_err();
        assert_eq!(duplicate_ceremony, "CUSTODY_PEER_DKG_KEY_ALREADY_RESERVED");

        let invalid_party = db
            .reserve_peer_dkg_key("dkg-ceremony-c", 4, "wallet-root-c", &now_iso)
            .unwrap_err();
        assert_eq!(invalid_party, "CUSTODY_PEER_DKG_RESERVATION_INVALID");

        // The reservation and phase-1 state are committed together.
        db.record_peer_ceremony_phase("dkg-ceremony-a", "DKG", 1, "wallet-root-a", 1, 2, &now_iso)
            .unwrap();
    }

    let reopened = DurableState::open(&db_path).unwrap();
    let replay_after_restart = reopened
        .reserve_peer_dkg_key("dkg-ceremony-replay", 1, "wallet-root-a", &now_iso)
        .unwrap_err();
    assert_eq!(
        replay_after_restart,
        "CUSTODY_PEER_DKG_KEY_ALREADY_RESERVED"
    );

    let ceremony_replay_after_restart = reopened
        .reserve_peer_dkg_key("dkg-ceremony-a", 1, "wallet-root-b", &now_iso)
        .unwrap_err();
    assert_eq!(
        ceremony_replay_after_restart,
        "CUSTODY_PEER_DKG_KEY_ALREADY_RESERVED"
    );

    // Two independent SQLite connections racing to claim one key ID must
    // produce exactly one winner, not two active DKG ceremonies.
    let race_db_path = dir.path().join("peer-dkg-key-reservation-race.db");
    let db_a = DurableState::open(&race_db_path).unwrap();
    let db_b = DurableState::open(&race_db_path).unwrap();
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
    let barrier_a = barrier.clone();
    let barrier_b = barrier.clone();
    let now_a = now_iso.clone();
    let now_b = now_iso.clone();
    let a = std::thread::spawn(move || {
        barrier_a.wait();
        db_a.reserve_peer_dkg_key("dkg-race-a", 1, "wallet-race", &now_a)
    });
    let b = std::thread::spawn(move || {
        barrier_b.wait();
        db_b.reserve_peer_dkg_key("dkg-race-b", 1, "wallet-race", &now_b)
    });
    let outcomes = [a.join().unwrap(), b.join().unwrap()];
    assert_eq!(outcomes.iter().filter(|result| result.is_ok()).count(), 1);
    assert_eq!(
        outcomes
            .iter()
            .filter(|result| result
                .as_ref()
                .err()
                .is_some_and(|error| { error == "CUSTODY_PEER_DKG_KEY_ALREADY_RESERVED" }))
            .count(),
        1
    );
}

#[test]
fn test_peer_attestation_task_reservation_is_at_most_once_across_restart() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("peer-attestation-reservation.db");
    let now_iso = chrono::Utc::now().to_rfc3339();

    {
        let db = DurableState::open(&db_path).unwrap();
        db.reserve_peer_attestation_task("att-1", "digest-1", 3, 1, &now_iso)
            .unwrap();
        let duplicate_before_completion = db
            .reserve_peer_attestation_task("att-1", "digest-1", 3, 1, &now_iso)
            .unwrap_err();
        assert_eq!(
            duplicate_before_completion,
            "PEER_ATTESTATION_REPLAY_DETECTED"
        );
    }

    let reopened = DurableState::open(&db_path).unwrap();
    let duplicate_after_restart = reopened
        .reserve_peer_attestation_task("att-1", "digest-1", 3, 1, &now_iso)
        .unwrap_err();
    assert_eq!(duplicate_after_restart, "PEER_ATTESTATION_REPLAY_DETECTED");

    let binding_mismatch = reopened
        .reserve_peer_attestation_task("att-1", "different-digest", 3, 0, &now_iso)
        .unwrap_err();
    assert_eq!(binding_mismatch, "PEER_ATTESTATION_BINDING_MISMATCH");

    reopened
        .reserve_peer_attestation_task("att-1", "digest-1", 3, 0, &now_iso)
        .unwrap();
}

#[test]
fn test_gateway_signed_audit_failure_rolls_back_completion_atomically() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("gateway-audit-atomic.db");
    let now = chrono::Utc::now().to_rfc3339();
    let db = DurableState::open(&db_path).unwrap();
    db.reserve_gateway_intent(
        "request-atomic",
        Some("idem-atomic"),
        "operation-atomic",
        "digest-atomic",
        None,
        &now,
    )
    .unwrap();

    let fault_conn = rusqlite::Connection::open(&db_path).unwrap();
    fault_conn.execute_batch("CREATE TRIGGER reject_signed_audit BEFORE INSERT ON gateway_audit_events BEGIN SELECT RAISE(ABORT, 'injected audit storage failure'); END;").unwrap();
    drop(fault_conn);

    let envelope = SignedTransactionEnvelope {
        signer_provider: "test".to_string(),
        key_id: "key-atomic".to_string(),
        intent_digest: "digest-atomic".to_string(),
        raw_signed_tx_hex: "00".to_string(),
        tx_hash: "tx-atomic".to_string(),
        signed_psbt_base64: None,
        tron_signatures_hex: None,
        tron_permission_id: None,
        signing_session_id: Some("session-atomic".to_string()),
        participating_peers: Some(vec![1, 2]),
        attested_at_iso: now.clone(),
    };
    let error = db
        .complete_gateway_intent_with_audit(
            Some("idem-atomic"),
            "operation-atomic",
            "digest-atomic",
            &envelope,
            "event-atomic",
            &now,
            "request-atomic",
            "key-atomic",
            Some("session-atomic"),
            Some(&[1, 2]),
        )
        .unwrap_err();
    assert!(
        error.starts_with("CUSTODY_STATE_AUDIT_INSERT_FAILED:"),
        "unexpected error: {error}"
    );

    let check = rusqlite::Connection::open(&db_path).unwrap();
    let idem: (String, Option<String>) = check.query_row(
        "SELECT status, envelope_json FROM gateway_idempotency WHERE idempotency_key='idem-atomic'", [],
        |row| Ok((row.get(0)?, row.get(1)?)),
    ).unwrap();
    let operation: String = check
        .query_row(
            "SELECT status FROM gateway_operations WHERE op_key='operation-atomic:digest-atomic'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let audit_count: i64 = check
        .query_row("SELECT COUNT(*) FROM gateway_audit_events", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(idem.0, "RESERVED");
    assert!(idem.1.is_none());
    assert_eq!(operation, "RESERVED");
    assert_eq!(audit_count, 0);
}

#[test]
fn test_gateway_terminal_failure_audit_failure_rolls_back_atomically() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("gateway-failure-audit-atomic.db");
    let now = chrono::Utc::now().to_rfc3339();
    let db = DurableState::open(&db_path).unwrap();
    db.reserve_gateway_intent(
        "request-failure-atomic",
        Some("idem-failure-atomic"),
        "operation-failure-atomic",
        "digest-failure-atomic",
        None,
        &now,
    )
    .unwrap();

    let fault_conn = rusqlite::Connection::open(&db_path).unwrap();
    fault_conn
        .execute_batch(
            "CREATE TRIGGER reject_failure_audit BEFORE INSERT ON gateway_audit_events
         BEGIN SELECT RAISE(ABORT, 'injected audit storage failure'); END;",
        )
        .unwrap();
    drop(fault_conn);

    let error = db
        .fail_gateway_intent_with_audit(
            Some("idem-failure-atomic"),
            "operation-failure-atomic",
            "digest-failure-atomic",
            "FAILED",
            "event-failure-atomic",
            &now,
            "request-failure-atomic",
            "key-failure-atomic",
            Some("session-failure-atomic"),
            Some(&[1, 2]),
            "injected quorum failure",
        )
        .unwrap_err();
    assert!(
        error.starts_with("CUSTODY_STATE_AUDIT_INSERT_FAILED:"),
        "unexpected error: {error}"
    );

    let check = rusqlite::Connection::open(&db_path).unwrap();
    let idem: String = check
        .query_row(
            "SELECT status FROM gateway_idempotency WHERE idempotency_key='idem-failure-atomic'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let operation: String = check.query_row(
        "SELECT status FROM gateway_operations WHERE op_key='operation-failure-atomic:digest-failure-atomic'",
        [], |row| row.get(0),
    ).unwrap();
    let audit_count: i64 = check
        .query_row("SELECT COUNT(*) FROM gateway_audit_events", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(idem, "RESERVED");
    assert_eq!(operation, "RESERVED");
    assert_eq!(audit_count, 0);
}

#[test]
fn test_gateway_completion_cannot_resurrect_retired_reservations() {
    let dir = TempDir::new().unwrap();
    let now_iso = chrono::Utc::now().to_rfc3339();
    let envelope = SignedTransactionEnvelope {
        signer_provider: "test".to_string(),
        key_id: "key-1".to_string(),
        intent_digest: "digest-idem".to_string(),
        raw_signed_tx_hex: "00".to_string(),
        tx_hash: "tx-hash".to_string(),
        signed_psbt_base64: None,
        tron_signatures_hex: None,
        tron_permission_id: None,
        signing_session_id: Some("session-1".to_string()),
        participating_peers: Some(vec![1, 2]),
        attested_at_iso: now_iso.clone(),
    };

    let idem_db_path = dir.path().join("gateway-idempotency-retired.db");
    {
        let db = DurableState::open(&idem_db_path).unwrap();
        db.reserve_gateway_intent(
            "request-idem",
            Some("idem-1"),
            "operation-idem",
            "digest-idem",
            None,
            &now_iso,
        )
        .unwrap();
    }
    let reopened_idem = DurableState::open(&idem_db_path).unwrap();
    let idem_error = reopened_idem
        .complete_gateway_intent(Some("idem-1"), "operation-idem", "digest-idem", &envelope)
        .unwrap_err();
    assert_eq!(idem_error, "CUSTODY_GATEWAY_IDEMPOTENCY_NOT_RESERVED"); // Retrying a retired reservation must remain blocked; it must not create a fresh signing run.
    let idem_retry_error = reopened_idem
        .reserve_gateway_intent(
            "request-idem-retry",
            Some("idem-1"),
            "operation-idem",
            "digest-idem",
            None,
            &now_iso,
        )
        .unwrap_err();
    assert_eq!(
        idem_retry_error,
        "CUSTODY_GATEWAY_IDEMPOTENCY_IN_FLIGHT_OR_RETIRED"
    );

    let operation_db_path = dir.path().join("gateway-operation-retired.db");
    {
        let db = DurableState::open(&operation_db_path).unwrap();
        db.reserve_gateway_intent(
            "request-operation",
            None,
            "operation-only",
            "digest-operation",
            None,
            &now_iso,
        )
        .unwrap();
    }
    let reopened_operation = DurableState::open(&operation_db_path).unwrap();
    let operation_error = reopened_operation
        .complete_gateway_intent(None, "operation-only", "digest-operation", &envelope)
        .unwrap_err();
    assert_eq!(operation_error, "CUSTODY_GATEWAY_OPERATION_NOT_RESERVED");
    let operation_retry_error = reopened_operation
        .reserve_gateway_intent(
            "request-operation-retry",
            None,
            "operation-only",
            "digest-operation",
            None,
            &now_iso,
        )
        .unwrap_err();
    assert_eq!(
        operation_retry_error,
        "CUSTODY_GATEWAY_OPERATION_REPLAY_DETECTED"
    );

    // A fully signed envelope is retained across restart for exact idempotent delivery.
    let signed_db_path = dir.path().join("gateway-signed-preserved.db");
    {
        let db = DurableState::open(&signed_db_path).unwrap();
        db.reserve_gateway_intent(
            "request-signed",
            Some("idem-signed"),
            "operation-signed",
            "digest-idem",
            None,
            &now_iso,
        )
        .unwrap();
        db.complete_gateway_intent(
            Some("idem-signed"),
            "operation-signed",
            "digest-idem",
            &envelope,
        )
        .unwrap();
    }
    let reopened_signed = DurableState::open(&signed_db_path).unwrap();
    let replay = reopened_signed
        .reserve_gateway_intent(
            "request-signed-retry",
            Some("idem-signed"),
            "operation-signed",
            "digest-idem",
            None,
            &now_iso,
        )
        .unwrap();
    assert!(matches!(
        replay,
        ReservationCheck::IdempotentReplay(ref json)
            if json == &serde_json::to_string(&envelope).unwrap()
    ));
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
        operation_row_id: None,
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
    let (st, v) = process_gateway_sign(&gw, None, &hdrs, body.as_bytes()).await;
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
    let (parties, pkg) = run_dkg_ceremony(2, 3).unwrap();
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
        let st = Arc::new(
            PeerDaemonState::new(&cfg, Arc::new(keks[(idx - 1) as usize].clone()), db).unwrap(),
        );
        install_test_authenticated_public_package(&[st.as_ref()], &ids, key_id, &parties[0], &pkg);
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
        signing_plan_provider: None,
    };
    let app_cert = VerifiedClientCert {
        dns_sans: vec!["wayones-app.internal".to_string()],
        ip_sans: vec![],
        common_names: vec!["wayones-app.internal".to_string()],
    };

    // Unauthorized caller mTLS SAN rejected cleanly
    let rogue_cert = VerifiedClientCert {
        dns_sans: vec!["peer-1.custody.internal".to_string()],
        ip_sans: vec![],
        common_names: vec![],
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
        operation_row_id: None,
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

    let (st_rogue, _) =
        process_gateway_sign(&gw, Some(&rogue_cert), &btc_hdrs, btc_body.as_bytes()).await;
    assert_eq!(st_rogue, StatusCode::FORBIDDEN);

    let (st, res_btc) =
        process_gateway_sign(&gw, Some(&app_cert), &btc_hdrs, btc_body.as_bytes()).await;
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
        operation_row_id: None,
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
    let (st, res_tron) =
        process_gateway_sign(&gw, Some(&app_cert), &tron_hdrs, tron_body.as_bytes()).await;
    assert_eq!(st, StatusCode::OK, "TRON mTLS sign failed: {res_tron:?}");
    assert_eq!(res_tron["txHash"], tron_txid);
    assert_eq!(res_tron["rawSignedTxHex"].as_str().unwrap().len(), 130);

    let _ = build_gateway_router;
    let _ = VerifyingKey::from_affine(parties[0].pk);
}
