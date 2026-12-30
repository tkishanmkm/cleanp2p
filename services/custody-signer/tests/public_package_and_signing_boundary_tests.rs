use std::collections::{BTreeMap, HashSet};
use std::path::Path;
use std::sync::Arc;

use dkls23_core::protocols::{Parameters, PartyIndex};
use dkls23_secp256k1::{
    compute_btc_address, compute_eth_address, compute_tron_address, Party, PublicKeyPackage,
};
use ed25519_dalek::{Signer as _, SigningKey};
use k256::Scalar;
use sha2::{Digest, Sha256};
use tempfile::TempDir;

use wayones_custody_signer::config::{
    ed25519_pubkey_hex_from_seed_hex, PeerDaemonConfig, SecretHexString, TrustedPeerIdentity,
};
use wayones_custody_signer::mpc::{export_account_extended_pubkey, run_dkg_ceremony};
use wayones_custody_signer::peer::{
    verify_party_share_against_public_package, InProcessPeerTransport, PeerDaemonState,
};
use wayones_custody_signer::policy::{
    canonical_policy_authorization_bytes, compute_canonical_signing_intent_digest,
    CustodySigningPolicyContext, PolicyAuthorizationPayload, SignedPolicyAuthorization,
    SigningIntentContract, VerifiedAdminApprovalClaim,
};
use wayones_custody_signer::share_store::{
    build_authenticated_public_package, party_compressed_pk_hex, seal_party_share,
    sign_public_package_attestation, AuthenticatedPublicPackage, ShareKek, ShareKeyProtectionMode,
};
use wayones_custody_signer::state::DurableState;
use wayones_custody_signer::transport::{
    coordinate_distributed_signature, parse_ed25519_signing_key, InstallPublicPackageRequest,
    PeerRound1Request, PeerTransport,
};

fn test_seed(tag: &str) -> String {
    hex::encode(Sha256::digest(tag.as_bytes()))
}

fn test_kek(byte: u8) -> ShareKek {
    ShareKek::from_hex(&hex::encode([byte; 32])).expect("valid kek")
}

struct ClusterKeys {
    gw_pub_hex: String,
    attestor_key_id: String,
    attestor_seed_hex: String,
    trusted_attestors: BTreeMap<String, String>,
    peer_ed_seeds: BTreeMap<u8, String>,
    peer_box_privs: BTreeMap<u8, String>,
    peer_directory: BTreeMap<u8, TrustedPeerIdentity>,
}

fn build_cluster_keys() -> ClusterKeys {
    let gw_seed = test_seed("boundary-gw-ed25519");
    let gw_pub_hex = ed25519_pubkey_hex_from_seed_hex(&gw_seed).unwrap();
    let attestor_key_id = "wayones-boundary-attestor-1".to_string();
    let attestor_seed_hex = test_seed("boundary-attestor-ed25519");
    let attestor_pub_hex = ed25519_pubkey_hex_from_seed_hex(&attestor_seed_hex).unwrap();
    let mut trusted_attestors = BTreeMap::new();
    trusted_attestors.insert(attestor_key_id.clone(), attestor_pub_hex);

    let mut peer_ed_seeds = BTreeMap::new();
    let mut peer_box_privs = BTreeMap::new();
    let mut peer_directory = BTreeMap::new();
    for idx in 1..=3u8 {
        let ed_seed = test_seed(&format!("boundary-peer-{idx}-ed25519"));
        let ed_pub = ed25519_pubkey_hex_from_seed_hex(&ed_seed).unwrap();
        let box_priv = test_seed(&format!("boundary-peer-{idx}-box"));
        let mut box_arr = [0u8; 32];
        box_arr.copy_from_slice(&hex::decode(&box_priv).unwrap());
        let box_pub = hex::encode(
            k256::PublicKey::from_secret_scalar(
                &k256::SecretKey::from_slice(&box_arr)
                    .unwrap()
                    .to_nonzero_scalar(),
            )
            .to_sec1_bytes(),
        );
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

    ClusterKeys {
        gw_pub_hex,
        attestor_key_id,
        attestor_seed_hex,
        trusted_attestors,
        peer_ed_seeds,
        peer_box_privs,
        peer_directory,
    }
}

fn build_peer(
    dir: &Path,
    idx: u8,
    keys: &ClusterKeys,
    key_id: &str,
    kek: ShareKek,
    db: Arc<DurableState>,
) -> Arc<PeerDaemonState> {
    let cfg = PeerDaemonConfig {
        party_index: idx,
        listen_addr: format!("127.0.0.1:{}", 19200 + u16::from(idx)),
        peer_ed25519_signing_key_hex: SecretHexString {
            value: keys.peer_ed_seeds[&idx].clone(),
        },
        peer_box_privkey_hex: SecretHexString {
            value: keys.peer_box_privs[&idx].clone(),
        },
        trusted_gateway_ed25519_pubkey_hex: keys.gw_pub_hex.clone(),
        expected_gateway_tls_san: None,
        peer_directory: keys.peer_directory.clone(),
        trusted_attestor_pubkeys: keys.trusted_attestors.clone(),
        revoked_attestation_ids: HashSet::new(),
        share_dir: dir.join(format!("peer-{idx}")),
        allowed_key_ids: vec![key_id.to_string()],
        state_db_path: dir.join(format!("peer-{idx}.db")),
        tls: None,
        key_protection_mode: ShareKeyProtectionMode::LocalTestFileOrEnv,
        enforce_mtls: false,
        production_mode: false,
    };
    Arc::new(PeerDaemonState::new(&cfg, Arc::new(kek), db).unwrap())
}

fn make_signed_auth_pkg(
    keys: &ClusterKeys,
    ceremony_id: &str,
    key_id: &str,
    epoch: u64,
    party_sample: &Party,
    pkg: &PublicKeyPackage,
) -> AuthenticatedPublicPackage {
    let cc_hex = hex::encode(party_sample.derivation_data.chain_code);
    let mut auth = build_authenticated_public_package(
        "dkg",
        ceremony_id,
        &hex::encode(&party_sample.session_id),
        key_id,
        epoch,
        &party_compressed_pk_hex(party_sample),
        &cc_hex,
        &export_account_extended_pubkey(
            &party_sample.pk,
            &party_sample.derivation_data.chain_code,
            false,
        )
        .unwrap(),
        &export_account_extended_pubkey(
            &party_sample.pk,
            &party_sample.derivation_data.chain_code,
            true,
        )
        .unwrap(),
        &compute_eth_address(&party_sample.pk),
        &compute_tron_address(&party_sample.pk),
        &compute_btc_address(&party_sample.pk),
        pkg.clone(),
    )
    .unwrap();
    for idx in 1..=3u8 {
        let sk = parse_ed25519_signing_key(&keys.peer_ed_seeds[&idx]).unwrap();
        auth.peer_attestations
            .push(sign_public_package_attestation(&auth, idx, &sk).unwrap());
    }
    auth
}

fn build_erc20_signing_request(
    keys: &ClusterKeys,
    key_id: &str,
    src_eth: &str,
    op_id: &str,
    att_id: &str,
    session_key: &str,
) -> (
    SigningIntentContract,
    String,
    SignedPolicyAuthorization,
    PeerRound1Request,
) {
    let now = chrono::Utc::now();
    let intent = SigningIntentContract {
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
        destination_address: "0x2222222222222222222222222222222222222222".to_string(),
        amount_base_units: "1000000".to_string(),
        max_fee_base_units: "5000000000000000".to_string(),
        tx_nonce: Some(1),
        nonce_or_utxo_digest: "aa".repeat(32),
        approval_digest: "bb".repeat(32),
        expires_at_iso: (now + chrono::Duration::minutes(5)).to_rfc3339(),
        policy_context: Some(CustodySigningPolicyContext {
            initiator_user_id: Some("user-1".to_string()),
            wallet_id: Some("wallet-1".to_string()),
            usd_amount: None,
            per_tx_limit_usd: None,
            daily_window_limit_usd: None,
            daily_spent_usd: None,
            dual_approval_threshold_usd: None,
            allowlisted_destinations: Some(vec![
                "0x2222222222222222222222222222222222222222".to_string()
            ]),
            kyt_decision: Some("APPROVED".to_string()),
            kyt_outcome: Some("APPROVED".to_string()),
            kyt_screening_id: Some("11111111-1111-4111-8111-111111111111".to_string()),
            kyt_policy_version: Some("v1".to_string()),
            kyt_evaluated_at_iso: Some(now.to_rfc3339()),
            kyt_max_age_ms: Some(300_000),
            approvals: None,
            calldata_hex: Some(format!(
                "0xa9059cbb0000000000000000000000002222222222222222222222222222222222222222{:064x}",
                1_000_000u64
            )),
            gas_parameters: Some(serde_json::json!({
                "type": 2,
                "gasLimit": "80000",
                "maxFeePerGas": "30000000000",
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
    };
    let digest = compute_canonical_signing_intent_digest(&intent);
    let payload = PolicyAuthorizationPayload {
        version: "wayones-policy-attestation-v1".to_string(),
        attestation_id: att_id.to_string(),
        key_id: key_id.to_string(),
        operation_id: intent.operation_id.clone(),
        operation_type: intent.operation_type.clone(),
        initiator_user_id: Some("user-1".to_string()),
        asset: intent.asset.clone(),
        network_code: intent.network_code.clone(),
        chain_id: intent.chain_id,
        token_contract: intent.token_contract.clone(),
        source_hot_wallet_address: intent.source_hot_wallet_address.clone(),
        destination_address: intent.destination_address.clone(),
        amount_base_units: intent.amount_base_units.clone(),
        max_fee_base_units: intent.max_fee_base_units.clone(),
        intent_digest: digest.clone(),
        kyt_screening_id: "11111111-1111-4111-8111-111111111111".to_string(),
        kyt_provider_name: "publicaml".to_string(),
        kyt_decision: "APPROVED".to_string(),
        kyt_outcome: "APPROVED".to_string(),
        kyt_evaluated_at_iso: now.to_rfc3339(),
        kyt_raw_response_sha256: hex::encode(Sha256::digest(b"raw-kyt")),
        kyt_verification_mode: "SERVER_DB_VERIFIED".to_string(),
        approvals_required: 1,
        approved_by: vec![VerifiedAdminApprovalClaim {
            approver_id: "admin-1".to_string(),
            role: "super_admin".to_string(),
            approval_record_id: format!("apr-{att_id}"),
            aal2_session_verified_at_iso: (now - chrono::Duration::seconds(10)).to_rfc3339(),
            approval_digest: hex::encode(Sha256::digest(format!("apr-{att_id}").as_bytes())),
        }],
        policy_version: "stage7-v1".to_string(),
        issued_at_iso: (now - chrono::Duration::seconds(5)).to_rfc3339(),
        expires_at_iso: (now + chrono::Duration::minutes(5)).to_rfc3339(),
    };
    let raw_seed = hex::decode(&keys.attestor_seed_hex).unwrap();
    let mut arr = [0u8; 32];
    arr.copy_from_slice(&raw_seed);
    let sk = SigningKey::from_bytes(&arr);
    let sig = sk.sign(&canonical_policy_authorization_bytes(&payload));
    let auth = SignedPolicyAuthorization {
        payload,
        attestor_key_id: keys.attestor_key_id.clone(),
        signature_hex: hex::encode(sig.to_bytes()),
    };
    let req = PeerRound1Request {
        session_key: session_key.to_string(),
        sign_id_hex: "cc".repeat(32),
        key_id: key_id.to_string(),
        intent_digest: digest.clone(),
        intent: intent.clone(),
        policy_authorization: auth.clone(),
        counterparties: vec![2],
        task_index: 0,
        total_tasks: 1,
        lease_authorization: None,
    };
    (intent, digest, auth, req)
}

#[test]
fn test_signing_boundary_rejects_missing_tampered_wrong_bindings_and_never_reaches_sign_phase1() {
    let dir = TempDir::new().unwrap();
    let keys = build_cluster_keys();
    let key_id = "boundary-key-1";
    let (parties, pkg) = run_dkg_ceremony(2, 3).unwrap();
    let src_eth = compute_eth_address(&parties[0].pk);
    let kek = test_kek(0x51);
    seal_party_share(
        key_id,
        &parties[0],
        &kek,
        &dir.path()
            .join("peer-1")
            .join(format!("{key_id}.party1.sealed.json")),
    )
    .unwrap();

    let db_path = dir.path().join("peer-1.db");
    let db = Arc::new(DurableState::open(&db_path).unwrap());
    let peer1 = build_peer(dir.path(), 1, &keys, key_id, kek.clone(), db.clone());

    // 1. Missing public package -> fails closed BEFORE reserving attestation or entering sign_phase1
    let (_, _, _, req_missing) = build_erc20_signing_request(
        &keys,
        key_id,
        &src_eth,
        "op-missing-pkg",
        "att-missing-pkg-00000001",
        "sess-missing-pkg",
    );
    let err = peer1.handle_round1(req_missing.clone()).unwrap_err();
    assert_eq!(err, "PEER_PUBLIC_PACKAGE_MISSING");
    // Prove attestation was NOT reserved (if it had been reserved before verification, a retry would fail with replay)
    // Install valid package now and verify the exact same attestation_id is still unused!
    let auth_pkg = make_signed_auth_pkg(&keys, "cer-valid-1", key_id, 0, &parties[0], &pkg);
    peer1
        .handle_install_public_package(InstallPublicPackageRequest {
            ceremony_id: "cer-valid-1:install:1".to_string(),
            package: auth_pkg.clone(),
        })
        .unwrap();

    // 2. Conflicting replay at epoch 0 is rejected
    let other_auth_pkg =
        make_signed_auth_pkg(&keys, "cer-other-conflict", key_id, 0, &parties[0], &pkg);
    let conflict_err = peer1
        .handle_install_public_package(InstallPublicPackageRequest {
            ceremony_id: "cer-other-conflict:install:1".to_string(),
            package: other_auth_pkg,
        })
        .unwrap_err();
    assert_eq!(conflict_err, "CUSTODY_PUBLIC_PKG_EPOCH_CONFLICT");

    // 3. Exact replay at epoch 0 is idempotent
    assert!(peer1
        .handle_install_public_package(InstallPublicPackageRequest {
            ceremony_id: "cer-valid-1:install:1:replay".to_string(),
            package: auth_pkg.clone(),
        })
        .is_ok());

    // 4. Tampered package file on disk -> fails closed
    let pkg_path = peer1.public_package_file_path(key_id);
    let original_bytes = std::fs::read(&pkg_path).unwrap();
    let mut tampered_json: serde_json::Value = serde_json::from_slice(&original_bytes).unwrap();
    tampered_json["ceremonyId"] = serde_json::json!("cer-tampered");
    std::fs::write(
        &pkg_path,
        serde_json::to_vec_pretty(&tampered_json).unwrap(),
    )
    .unwrap();
    let err = peer1.handle_round1(req_missing.clone()).unwrap_err();
    assert_eq!(err, "PEER_PUBLIC_PACKAGE_RECEIPT_MISMATCH");
    // Restore valid file
    std::fs::write(&pkg_path, &original_bytes).unwrap();

    // 5. Wrong key_id in package file -> fails closed
    let mut wrong_key_json: serde_json::Value = serde_json::from_slice(&original_bytes).unwrap();
    wrong_key_json["keyId"] = serde_json::json!("other-key-id");
    std::fs::write(
        &pkg_path,
        serde_json::to_vec_pretty(&wrong_key_json).unwrap(),
    )
    .unwrap();
    let err = peer1.handle_round1(req_missing.clone()).unwrap_err();
    assert_eq!(err, "CUSTODY_AUTH_PKG_KEY_ID_MISMATCH");
    std::fs::write(&pkg_path, &original_bytes).unwrap();

    // 6. Valid package permits signing (proving the attestation was never consumed by the earlier failed attempts!)
    assert!(peer1.handle_round1(req_missing).is_ok());
}

#[test]
fn test_package_from_different_ceremony_invalid_scalar_and_missing_verifying_share_rejected() {
    let dir = TempDir::new().unwrap();
    let keys = build_cluster_keys();
    let key_id = "boundary-key-2";
    let (parties_a, pkg_a) = run_dkg_ceremony(2, 3).unwrap();
    let (parties_b, pkg_b) = run_dkg_ceremony(2, 3).unwrap();
    let kek = test_kek(0x52);
    seal_party_share(
        key_id,
        &parties_a[0],
        &kek,
        &dir.path()
            .join("peer-1")
            .join(format!("{key_id}.party1.sealed.json")),
    )
    .unwrap();
    let db = Arc::new(DurableState::open(&dir.path().join("peer-1.db")).unwrap());
    let peer1 = build_peer(dir.path(), 1, &keys, key_id, kek, db);

    // Package from ceremony B (different session, different group key, valid 3-peer signatures) -> rejected!
    let auth_b = make_signed_auth_pkg(&keys, "cer-b", key_id, 0, &parties_b[0], &pkg_b);
    let err = peer1
        .handle_install_public_package(InstallPublicPackageRequest {
            ceremony_id: "cer-b:install:1".to_string(),
            package: auth_b,
        })
        .unwrap_err();
    assert_eq!(err, "PEER_PUBLIC_PKG_SHARE_BINDING_MISMATCH");

    // Missing verifying-share entry -> rejected!
    let mut partial_shares = BTreeMap::new();
    for idx in 1..=2u8 {
        let pi = PartyIndex::new(idx).unwrap();
        partial_shares.insert(pi, *pkg_a.verifying_share(pi).unwrap());
    }
    let incomplete_pkg = PublicKeyPackage::new(
        *pkg_a.verifying_key(),
        partial_shares,
        Parameters::new(2, 3).unwrap(),
    );
    assert_eq!(
        verify_party_share_against_public_package(&parties_a[0], &incomplete_pkg, 1).unwrap_err(),
        "PEER_SHARE_PACKAGE_VERIFYING_SHARE_MISSING"
    );

    // Corrupted local scalar (poly_point + 1) -> rejected!
    let mut bad_party = parties_a[0].clone();
    bad_party.poly_point += Scalar::ONE;
    assert_eq!(
        verify_party_share_against_public_package(&bad_party, &pkg_a, 1).unwrap_err(),
        "PEER_SHARE_PUBLIC_PACKAGE_VERIFICATION_FAILED"
    );

    // Wrong party index -> rejected!
    assert_eq!(
        verify_party_share_against_public_package(&parties_a[0], &pkg_a, 2).unwrap_err(),
        "PEER_SHARE_PARTY_INDEX_MISMATCH"
    );
}

#[test]
fn test_interrupted_reserved_public_package_survives_restart_and_blocks_signing() {
    let dir = TempDir::new().unwrap();
    let keys = build_cluster_keys();
    let key_id = "boundary-reserved-restart";
    let (parties, pkg) = run_dkg_ceremony(2, 3).unwrap();
    let src_eth = compute_eth_address(&parties[0].pk);
    let kek = test_kek(0x53);
    seal_party_share(
        key_id,
        &parties[0],
        &kek,
        &dir.path()
            .join("peer-1")
            .join(format!("{key_id}.party1.sealed.json")),
    )
    .unwrap();
    let db_path = dir.path().join("peer-1.db");
    let auth_pkg = make_signed_auth_pkg(&keys, "cer-res-1", key_id, 0, &parties[0], &pkg);
    {
        let db = DurableState::open(&db_path).unwrap();
        let pkg_path = dir
            .path()
            .join("peer-1")
            .join(format!("{key_id}.public_package.v1.json"));
        db.reserve_public_package_install(
            key_id,
            0,
            &auth_pkg.ceremony_id,
            &auth_pkg.session_id_hex,
            &auth_pkg.pk_hex,
            &auth_pkg.chain_code_hex,
            &auth_pkg.package_sha256,
            &pkg_path.to_string_lossy(),
            "2026-12-28T00:00:00Z",
        )
        .unwrap();
    }
    // Simulate process restart
    let reopened = Arc::new(DurableState::open(&db_path).unwrap());
    let peer1 = build_peer(dir.path(), 1, &keys, key_id, kek, reopened);

    let (_, _, _, req) = build_erc20_signing_request(
        &keys,
        key_id,
        &src_eth,
        "op-res-restart",
        "att-res-restart-00000001",
        "sess-res-restart",
    );
    assert_eq!(
        peer1.handle_round1(req).unwrap_err(),
        "CUSTODY_PUBLIC_PKG_AMBIGUOUS_RESERVED"
    );
    assert_eq!(
        peer1
            .handle_install_public_package(InstallPublicPackageRequest {
                ceremony_id: "cer-res-1:retry".to_string(),
                package: auth_pkg,
            })
            .unwrap_err(),
        "CUSTODY_PUBLIC_PKG_INSTALL_RESERVED_CONFLICT"
    );
}

#[tokio::test]
async fn test_three_peer_signing_quorums_12_13_23_and_duplicate_or_insufficient_rejection() {
    let dir = TempDir::new().unwrap();
    let keys = build_cluster_keys();
    let key_id = "boundary-quorum-2of3";
    let (parties, pkg) = run_dkg_ceremony(2, 3).unwrap();
    let src_eth = compute_eth_address(&parties[0].pk);
    let mut peer_map = BTreeMap::new();
    for idx in 1..=3u8 {
        let kek = test_kek(0x60 + idx);
        seal_party_share(
            key_id,
            &parties[(idx - 1) as usize],
            &kek,
            &dir.path()
                .join(format!("peer-{idx}"))
                .join(format!("{key_id}.party{idx}.sealed.json")),
        )
        .unwrap();
        let db = Arc::new(DurableState::open(&dir.path().join(format!("peer-{idx}.db"))).unwrap());
        peer_map.insert(idx, build_peer(dir.path(), idx, &keys, key_id, kek, db));
    }
    let auth_pkg = make_signed_auth_pkg(&keys, "cer-q-1", key_id, 0, &parties[0], &pkg);
    for idx in 1..=3u8 {
        peer_map[&idx]
            .handle_install_public_package(InstallPublicPackageRequest {
                ceremony_id: format!("cer-q-1:install:{idx}"),
                package: auth_pkg.clone(),
            })
            .unwrap();
    }
    let transport: Arc<dyn PeerTransport> = Arc::new(InProcessPeerTransport::new(peer_map));

    // All three 2-of-3 quorums succeed
    for (q_idx, quorum) in [[1u8, 2u8], [1u8, 3u8], [2u8, 3u8]].iter().enumerate() {
        let (intent, digest, auth, _) = build_erc20_signing_request(
            &keys,
            key_id,
            &src_eth,
            &format!("op-quorum-{q_idx}"),
            &format!("att-quorum-{q_idx}-000000000000001"),
            &format!("sess-quorum-{q_idx}"),
        );
        let res = coordinate_distributed_signature(
            &transport,
            quorum,
            key_id,
            &digest,
            &intent,
            &auth,
            0,
            1,
            &format!("base-q-{q_idx}"),
        )
        .await;
        assert!(res.is_ok(), "quorum {quorum:?} failed: {res:?}");
    }

    // Duplicate party [1, 1] and single party [1] must fail closed
    let (intent, digest, auth, _) = build_erc20_signing_request(
        &keys,
        key_id,
        &src_eth,
        "op-quorum-bad",
        "att-quorum-bad-000000000000001",
        "sess-quorum-bad",
    );
    assert_eq!(
        coordinate_distributed_signature(
            &transport,
            &[1, 1],
            key_id,
            &digest,
            &intent,
            &auth,
            0,
            1,
            "base-dup",
        )
        .await
        .unwrap_err(),
        "COORDINATOR_INVALID_OR_DUPLICATE_PEER_INDEX"
    );
    assert_eq!(
        coordinate_distributed_signature(
            &transport,
            &[1],
            key_id,
            &digest,
            &intent,
            &auth,
            0,
            1,
            "base-single",
        )
        .await
        .unwrap_err(),
        "COORDINATOR_QUORUM_BELOW_THRESHOLD"
    );
}
