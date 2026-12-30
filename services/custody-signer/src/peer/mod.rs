use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use dkls23_core::protocols::dkg::{
    KeepInitMulPhase3to4, KeepInitZeroSharePhase2to3, KeepInitZeroSharePhase3to4,
};
use dkls23_core::protocols::dkg_session::DkgSession;
use dkls23_core::protocols::repair::{repair_assemble, RepairTerm};
use dkls23_core::protocols::signing::{
    KeepPhase1to2, KeepPhase2to3, SignData, UniqueKeep1to2, UniqueKeep2to3,
};
use dkls23_core::protocols::{Parameters, PartyIndex};
use dkls23_secp256k1::{
    compute_btc_address, compute_eth_address, compute_tron_address, Party, PublicKeyPackage,
};
use ed25519_dalek::{SigningKey, VerifyingKey};
use k256::{AffinePoint, ProjectivePoint, Secp256k1};

use crate::config::{PeerDaemonConfig, TrustedPeerIdentity};
use crate::mpc::{derive_party_for_intent, export_account_extended_pubkey};
use crate::policy::{
    reconstruct_chain_signing_task, verify_signed_policy_authorization,
    verify_signing_intent_policy, ChainSigningTask,
};
use crate::share_store::{
    load_authenticated_public_package, party_compressed_pk_hex, replace_party_share_if_unchanged,
    save_authenticated_public_package, seal_party_share, sealed_share_digest,
    sign_public_package_attestation, unseal_party_share, verify_authenticated_public_package,
    AuthenticatedPublicPackage, ShareProtectionProvider,
};
use crate::state::{DurableState, PublicPackageInstallReservation};
use crate::transport::{
    open_p2p_payload, parse_ed25519_signing_key, parse_ed25519_verifying_key, seal_p2p_payload,
    verify_caller_rpc_ed25519, AttestPublicPackageRequest, AttestPublicPackageResponse,
    DistributedCeremonyPublicResult, DkgPhase1Request, DkgPhase1Response, DkgPhase2Request,
    DkgPhase2Response, DkgPhase3Request, DkgPhase3Response, DkgPhase4Request,
    InstallPublicPackageRequest, InstallPublicPackageResponse, PeerPreflightRequest,
    PeerPreflightResponse, PeerRound1Request, PeerRound1Response, PeerRound2Request,
    PeerRound2Response, PeerRound3Request, PeerRound3Response, PeerRound4Request,
    PeerRound4Response, PeerRpcAuthEnvelope, PeerSigningLeaseAuthorization, PeerTransport,
    RefreshPhase1Request, RefreshPhase2Request, RefreshPhase2Response, RefreshPhase3Request,
    RefreshPhase3Response, RefreshPhase4Request, RepairAssembleRequest, RepairAssembleResponse,
    RepairTermRequest, RepairTermResponse, VerifiedClientCert, MAX_PEER_MESSAGE_BYTES,
};

const PEER_SIGNING_SESSION_TTL_MS: i64 = 120_000;
const MAX_ACTIVE_PEER_SIGNING_SESSIONS: usize = 64;

/// Cryptographically bind a decrypted local DKLs23 party share to the canonical
/// public package before that share is eligible for signing.
pub fn verify_party_share_against_public_package(
    party: &Party,
    package: &PublicKeyPackage,
    expected_party_index: u8,
) -> Result<(), String> {
    if !(1..=3).contains(&expected_party_index)
        || package.threshold() != 2
        || package.share_count() != 3
    {
        return Err("PEER_SHARE_PACKAGE_PARAMETERS_INVALID".to_string());
    }
    if party.parameters.threshold != 2 || party.parameters.share_count != 3 {
        return Err("PEER_SHARE_PARTY_PARAMETERS_INVALID".to_string());
    }
    if party.party_index.as_u8() != expected_party_index {
        return Err("PEER_SHARE_PARTY_INDEX_MISMATCH".to_string());
    }
    if party.pk != *package.verifying_key() {
        return Err("PEER_SHARE_GROUP_PUBLIC_KEY_MISMATCH".to_string());
    }
    for index in 1..=3 {
        let party_index = PartyIndex::new(index)
            .map_err(|_| "PEER_SHARE_PACKAGE_PARTY_INDEX_INVALID".to_string())?;
        if package.verifying_share(party_index).is_none() {
            return Err("PEER_SHARE_PACKAGE_VERIFYING_SHARE_MISSING".to_string());
        }
    }
    let local_index = PartyIndex::new(expected_party_index)
        .map_err(|_| "PEER_SHARE_PARTY_INDEX_INVALID".to_string())?;
    let calculated = (ProjectivePoint::GENERATOR * party.poly_point).to_affine();
    if !package.verify_share(local_index, &calculated) {
        return Err("PEER_SHARE_PUBLIC_PACKAGE_VERIFICATION_FAILED".to_string());
    }
    Ok(())
}

fn validate_repair_helper_set(
    raw_helpers: &[u8],
    target_party: u8,
    local_party: u8,
) -> Result<Vec<PartyIndex>, String> {
    let target =
        PartyIndex::new(target_party).map_err(|_| "PEER_REPAIR_TARGET_INVALID".to_string())?;
    let helpers: Vec<PartyIndex> = raw_helpers
        .iter()
        .map(|&h| PartyIndex::new(h).map_err(|_| "PEER_REPAIR_HELPER_INVALID".to_string()))
        .collect::<Result<_, _>>()?;
    let mut unique = HashSet::with_capacity(helpers.len());
    if helpers
        .iter()
        .any(|helper| *helper == target || !unique.insert(helper.as_u8()))
    {
        return Err("PEER_REPAIR_HELPERS_INVALID_OR_DUPLICATE".to_string());
    }
    if !unique.contains(&local_party) {
        return Err("PEER_REPAIR_HELPER_NOT_IN_SET".to_string());
    }
    Ok(helpers)
}

fn validate_repair_term_senders(
    raw_senders: &[u8],
    local_party: u8,
    threshold: usize,
    share_count: usize,
) -> Result<(), String> {
    if raw_senders.len() < threshold || raw_senders.len() >= share_count {
        return Err("PEER_REPAIR_TERM_COUNT_INVALID".to_string());
    }
    let mut unique = HashSet::with_capacity(raw_senders.len());
    for &sender in raw_senders {
        PartyIndex::new(sender).map_err(|_| "PEER_REPAIR_TERM_SENDER_INVALID".to_string())?;
        if sender == local_party || !unique.insert(sender) {
            return Err("PEER_REPAIR_TERM_SENDER_DUPLICATE_OR_TARGET".to_string());
        }
    }
    Ok(())
}

fn signing_session_expired(created_at_ms: i64, now_ms: i64) -> bool {
    now_ms.saturating_sub(created_at_ms) >= PEER_SIGNING_SESSION_TTL_MS
}

// Keep secret-bearing session values resident until the durable tombstone commits.
fn remove_session_after_durable_retirement<T>(
    sessions: &mut HashMap<String, T>,
    session_key: &str,
    persist_retirement: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    persist_retirement()?;
    sessions
        .remove(session_key)
        .map(|_| ())
        .ok_or_else(|| "PEER_SESSION_NOT_FOUND".to_string())
}

fn validate_peer_signing_lease_authorization(
    authorization: Option<&PeerSigningLeaseAuthorization>,
    production_mode: bool,
    local_peer_id: u8,
    operation_id: &str,
    task_index: usize,
    intent_digest: &str,
    now_ms: i64,
) -> Result<(), String> {
    let Some(auth) = authorization else {
        return if production_mode {
            Err("PEER_SIGNING_OPERATION_LEASE_REQUIRED".to_string())
        } else {
            Ok(())
        };
    };
    if uuid::Uuid::parse_str(&auth.operation_row_id).is_err()
        || uuid::Uuid::parse_str(&auth.signing_session_id).is_err()
        || uuid::Uuid::parse_str(&auth.lease_id).is_err()
        || auth.peer_id != local_peer_id
        || auth.operation_id.trim().is_empty()
        || auth.operation_id != operation_id
        || auth.task_index != task_index
        || auth.policy_epoch == 0
        || auth.intent_digest != intent_digest
    {
        return Err("PEER_SIGNING_OPERATION_LEASE_BINDING_INVALID".to_string());
    }
    let expiry = chrono::DateTime::parse_from_rfc3339(&auth.expires_at)
        .map_err(|_| "PEER_SIGNING_OPERATION_LEASE_EXPIRY_INVALID".to_string())?;
    if expiry.timestamp_millis() <= now_ms {
        return Err("PEER_SIGNING_OPERATION_LEASE_EXPIRED".to_string());
    }
    Ok(())
}

struct ActivePeerSigningSession {
    party: Party,
    data: SignData,
    key_id: String,
    intent_digest: String,
    attestation_id: String,
    task_index: usize,
    lease_authorization: Option<PeerSigningLeaseAuthorization>,
    unique_1to2: Option<UniqueKeep1to2<Secp256k1>>,
    keep_1to2: Option<BTreeMap<PartyIndex, KeepPhase1to2<Secp256k1>>>,
    unique_2to3: Option<UniqueKeep2to3<Secp256k1>>,
    keep_2to3: Option<BTreeMap<PartyIndex, KeepPhase2to3<Secp256k1>>>,
    x_coord_hex: Option<String>,
    created_at_ms: i64,
}

struct ActivePeerDkgSession {
    key_id: String,
    dkg: Option<DkgSession<Secp256k1>>,
    own_fragment: Option<k256::Scalar>,
    share_count: u8,
    created_at_ms: i64,
}

struct ActivePeerRefreshSession {
    key_id: String,
    party: Party,
    original_share_digest: [u8; 32],
    refresh_sid: Vec<u8>,
    own_fragment: Option<k256::Scalar>,
    correction_value: Option<k256::Scalar>,
    zero_kept_2to3: Option<BTreeMap<PartyIndex, KeepInitZeroSharePhase2to3>>,
    zero_kept_3to4: Option<BTreeMap<PartyIndex, KeepInitZeroSharePhase3to4>>,
    mul_kept_3to4: Option<BTreeMap<PartyIndex, KeepInitMulPhase3to4<Secp256k1>>>,
    created_at_ms: i64,
}

fn validate_two_of_three_counterparties(
    local_party_index: u8,
    counterparties: &[u8],
) -> Result<Vec<PartyIndex>, String> {
    if !(1..=3).contains(&local_party_index) || counterparties.len() != 1 {
        return Err("PEER_SIGNING_REQUIRES_EXACT_TWO_OF_THREE_PARTICIPANTS".to_string());
    }
    let remote_party = counterparties[0];
    if !(1..=3).contains(&remote_party) || remote_party == local_party_index {
        return Err("PEER_SIGNING_COUNTERPARTY_INVALID".to_string());
    }
    let party = PartyIndex::new(remote_party)
        .map_err(|_| "PEER_SIGNING_COUNTERPARTY_INVALID".to_string())?;
    Ok(vec![party])
}

pub struct PeerDaemonState {
    pub party_index: u8,
    pub share_dir: PathBuf,
    pub allowed_key_ids: Vec<String>,
    pub peer_ed25519_signing_key: SigningKey,
    pub peer_box_privkey_hex: String,
    pub trusted_gateway_ed25519_vk: VerifyingKey,
    pub expected_gateway_tls_san: Option<String>,
    pub peer_directory: BTreeMap<u8, TrustedPeerIdentity>,
    pub trusted_attestor_pubkeys: BTreeMap<String, String>,
    pub revoked_attestation_ids: HashSet<String>,
    pub enforce_mtls: bool,
    pub production_mode: bool,
    pub share_protection: Arc<dyn ShareProtectionProvider>,
    pub db: Arc<DurableState>,
    sessions: Mutex<HashMap<String, ActivePeerSigningSession>>,
    dkg_sessions: Mutex<HashMap<String, ActivePeerDkgSession>>,
    refresh_sessions: Mutex<HashMap<String, ActivePeerRefreshSession>>,
    share_commit_lock: Mutex<()>,
}

impl PeerDaemonState {
    pub fn new(
        config: &PeerDaemonConfig,
        share_protection: Arc<dyn ShareProtectionProvider>,
        db: Arc<DurableState>,
    ) -> Result<Self, String> {
        let peer_ed25519_signing_key =
            parse_ed25519_signing_key(&config.peer_ed25519_signing_key_hex.value)?;
        let trusted_gateway_ed25519_vk =
            parse_ed25519_verifying_key(&config.trusted_gateway_ed25519_pubkey_hex)?;
        Ok(Self {
            party_index: config.party_index,
            share_dir: config.share_dir.clone(),
            allowed_key_ids: config.allowed_key_ids.clone(),
            peer_ed25519_signing_key,
            peer_box_privkey_hex: config.peer_box_privkey_hex.value.clone(),
            trusted_gateway_ed25519_vk,
            expected_gateway_tls_san: config.expected_gateway_tls_san.clone(),
            peer_directory: config.peer_directory.clone(),
            trusted_attestor_pubkeys: config.trusted_attestor_pubkeys.clone(),
            revoked_attestation_ids: config.revoked_attestation_ids.clone(),
            enforce_mtls: config.enforce_mtls,
            production_mode: config.production_mode,
            share_protection,
            db,
            sessions: Mutex::new(HashMap::new()),
            dkg_sessions: Mutex::new(HashMap::new()),
            refresh_sessions: Mutex::new(HashMap::new()),
            share_commit_lock: Mutex::new(()),
        })
    }

    pub fn share_file_path(&self, key_id: &str) -> PathBuf {
        self.share_dir.join(format!(
            "{}.party{}.sealed.json",
            key_id.trim(),
            self.party_index
        ))
    }

    pub fn public_package_file_path(&self, key_id: &str) -> PathBuf {
        self.share_dir
            .join(format!("{}.public_package.v1.json", key_id.trim()))
    }

    fn trusted_peer_ed25519_pubkeys(&self) -> Result<BTreeMap<u8, String>, String> {
        let mut map = BTreeMap::new();
        for idx in 1..=3u8 {
            let ident = self.peer_identity(idx)?;
            map.insert(idx, ident.ed25519_pubkey_hex.clone());
        }
        Ok(map)
    }

    /// Mandatory security boundary: verify the unsealed local party share against
    /// the durably persisted, 3-peer-authenticated canonical `PublicKeyPackage`.
    /// Fails closed on any missing, ambiguous, tampered, mismatched, or unverified package.
    pub fn verify_local_share_with_authenticated_package(
        &self,
        key_id: &str,
        party: &Party,
    ) -> Result<AuthenticatedPublicPackage, String> {
        let key_id = key_id.trim();
        let receipt = self
            .db
            .get_latest_committed_public_package(key_id)?
            .ok_or_else(|| "PEER_PUBLIC_PACKAGE_MISSING".to_string())?;
        let pkg_path = self.public_package_file_path(key_id);
        if receipt.file_path != pkg_path.to_string_lossy() {
            return Err("PEER_PUBLIC_PACKAGE_PATH_MISMATCH".to_string());
        }
        let (auth_pkg, file_sha256) = load_authenticated_public_package(&pkg_path, key_id)?;
        if hex::encode(file_sha256) != receipt.file_sha256
            || auth_pkg.package_sha256 != receipt.package_sha256
            || auth_pkg.epoch != receipt.epoch
            || auth_pkg.ceremony_id != receipt.ceremony_id
            || auth_pkg.session_id_hex != receipt.session_id_hex
        {
            return Err("PEER_PUBLIC_PACKAGE_RECEIPT_MISMATCH".to_string());
        }
        let trusted = self.trusted_peer_ed25519_pubkeys()?;
        verify_authenticated_public_package(&auth_pkg, key_id, &trusted)?;

        let party_session_hex = hex::encode(&party.session_id);
        let party_cc_hex = hex::encode(party.derivation_data.chain_code);
        let party_pk_hex = party_compressed_pk_hex(party);
        if auth_pkg.session_id_hex != party_session_hex
            || auth_pkg.chain_code_hex != party_cc_hex
            || auth_pkg.pk_hex != party_pk_hex
        {
            return Err("PEER_PUBLIC_PACKAGE_SHARE_BINDING_MISMATCH".to_string());
        }
        verify_party_share_against_public_package(
            party,
            &auth_pkg.public_package,
            self.party_index,
        )?;
        Ok(auth_pkg)
    }

    pub fn validate_key_share_preflight(&self, key_id: &str) -> Result<(), String> {
        let key_id = key_id.trim();
        if key_id.is_empty()
            || key_id.len() > 128
            || !key_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        {
            return Err("PEER_PREFLIGHT_KEY_ID_INVALID".to_string());
        }
        if !self.allowed_key_ids.iter().any(|allowed| allowed == key_id) {
            return Err("PEER_PREFLIGHT_KEY_ID_UNAUTHORIZED".to_string());
        }
        let share_path = self.share_file_path(key_id);
        let party_share = unseal_party_share(
            &share_path,
            self.party_index,
            key_id,
            self.share_protection.as_ref(),
        )
        .map_err(|_| "PEER_PREFLIGHT_SHARE_INVALID".to_string())?;
        self.verify_local_share_with_authenticated_package(key_id, &party_share)
            .map_err(|_| "PEER_PREFLIGHT_PUBLIC_PACKAGE_INVALID".to_string())?;
        drop(party_share);
        Ok(())
    }

    fn peer_identity(&self, party_idx: u8) -> Result<&TrustedPeerIdentity, String> {
        self.peer_directory
            .get(&party_idx)
            .ok_or_else(|| format!("PEER_DIRECTORY_MISSING_{party_idx}"))
    }

    fn retire_expired_signing_session(
        &self,
        sessions: &mut HashMap<String, ActivePeerSigningSession>,
        session_key: &str,
        now_ms: i64,
    ) -> Result<bool, String> {
        let expired = sessions
            .get(session_key)
            .map(|session| signing_session_expired(session.created_at_ms, now_ms))
            .unwrap_or(false);
        if !expired {
            return Ok(false);
        }

        let session = sessions
            .get(session_key)
            .ok_or_else(|| "PEER_SESSION_NOT_FOUND".to_string())?;
        let completed_phase = if session.unique_1to2.is_some() {
            1
        } else if session.unique_2to3.is_some() {
            2
        } else if session.x_coord_hex.is_some() {
            3
        } else {
            return Err("PEER_SESSION_PHASE_STATE_INVALID".to_string());
        };

        // Copy only the durable binding metadata before mutating the session map.
        let key_id = session.key_id.clone();
        let intent_digest = session.intent_digest.clone();
        // Persist retirement before allowing any future request to reuse this
        // session key. A timed-out MPC nonce/session is never resumed.
        // Only release secret-bearing memory after the durable tombstone commits.
        remove_session_after_durable_retirement(sessions, session_key, || {
            self.db.record_peer_phase(
                session_key,
                self.party_index,
                &key_id,
                &intent_digest,
                completed_phase,
                -1,
                &chrono::Utc::now().to_rfc3339(),
            )
        })?;
        Ok(true)
    }

    /// Retire every expired in-memory signing session. A durable-store failure
    /// leaves the affected session resident and prevents the reaper from claiming success.
    pub fn reap_expired_signing_sessions(&self, now_ms: i64) -> Result<usize, String> {
        let mut sessions = self
            .sessions
            .lock()
            .map_err(|_| "PEER_SESSION_MUTEX_POISONED".to_string())?;
        let expired_keys: Vec<String> = sessions
            .iter()
            .filter(|(_, session)| signing_session_expired(session.created_at_ms, now_ms))
            .map(|(key, _)| key.clone())
            .collect();
        let mut retired = 0usize;
        for session_key in expired_keys {
            if self.retire_expired_signing_session(&mut sessions, &session_key, now_ms)? {
                retired = retired.saturating_add(1);
            }
        }
        Ok(retired)
    }

    // ========================================================
    // Distributed Signing Rounds (Per-Peer Independent Verification)
    // ========================================================

    pub fn handle_round1(&self, req: PeerRound1Request) -> Result<PeerRound1Response, String> {
        let now_ms = chrono::Utc::now().timestamp_millis();
        let now_iso = chrono::Utc::now().to_rfc3339();
        self.reap_expired_signing_sessions(now_ms)?;
        validate_peer_signing_lease_authorization(
            req.lease_authorization.as_ref(),
            self.production_mode,
            self.party_index,
            &req.intent.operation_id,
            req.task_index,
            &req.intent_digest,
            now_ms,
        )?;
        let key_id = req.key_id.trim();
        if !self.allowed_key_ids.iter().any(|k| k == key_id) {
            return Err("PEER_KEY_ID_UNAUTHORIZED".to_string());
        }

        let verified_digest =
            verify_signing_intent_policy(&req.intent, Some(&req.intent_digest), now_ms)?;

        verify_signed_policy_authorization(
            &req.policy_authorization,
            &req.intent,
            &verified_digest,
            key_id,
            &self.trusted_attestor_pubkeys,
            &self.revoked_attestation_ids,
            now_ms,
        )?;

        let attestation_id = req
            .policy_authorization
            .payload
            .attestation_id
            .trim()
            .to_string();
        let share_path = self.share_file_path(key_id);
        let root_party = unseal_party_share(
            &share_path,
            self.party_index,
            key_id,
            self.share_protection.as_ref(),
        )?;
        // Mandatory cryptographic boundary: every signing request must verify the
        // unsealed local share against the durably committed, 3-peer-authenticated
        // canonical public package before deriving keys, reserving attestations, or
        // entering DKLs23 sign_phase1.
        self.verify_local_share_with_authenticated_package(key_id, &root_party)?;
        let effective_party = derive_party_for_intent(&root_party, &req.intent)?;

        let task = reconstruct_chain_signing_task(&req.intent, &effective_party.pk)?;
        let msg_hash: [u8; 32] = match &task {
            ChainSigningTask::Evm { prehash, .. } => {
                if req.task_index != 0 {
                    return Err("PEER_TASK_INDEX_OUT_OF_RANGE".to_string());
                }
                *prehash
            }
            ChainSigningTask::Tron { tx_id_bytes, .. } => {
                if req.task_index != 0 {
                    return Err("PEER_TASK_INDEX_OUT_OF_RANGE".to_string());
                }
                *tx_id_bytes
            }
            ChainSigningTask::Btc { sighashes, .. } => *sighashes
                .get(req.task_index)
                .ok_or_else(|| "PEER_BTC_TASK_INDEX_OUT_OF_RANGE".to_string())?,
        };

        let sign_id =
            hex::decode(req.sign_id_hex.trim()).map_err(|_| "PEER_SIGN_ID_HEX_INVALID")?;
        if sign_id.len() < 16 {
            return Err("PEER_SIGN_ID_TOO_SHORT".to_string());
        }

        let counterparties =
            validate_two_of_three_counterparties(self.party_index, &req.counterparties)?;

        {
            let mut sessions = self
                .sessions
                .lock()
                .map_err(|_| "PEER_SESSION_MUTEX_POISONED".to_string())?;
            if sessions.len() >= MAX_ACTIVE_PEER_SIGNING_SESSIONS {
                return Err("PEER_SIGNING_SESSION_CAPACITY_REACHED".to_string());
            }
            if sessions.contains_key(&req.session_key)
                && !self.retire_expired_signing_session(&mut sessions, &req.session_key, now_ms)?
            {
                return Err("PEER_SESSION_ALREADY_ACTIVE".to_string());
            }
        }

        if let Some(lease) = req.lease_authorization.as_ref() {
            self.db.reserve_peer_signing_lease(
                &lease.lease_id,
                &lease.operation_row_id,
                &lease.signing_session_id,
                lease.peer_id,
                lease.task_index,
                lease.policy_epoch,
                &lease.intent_digest,
                &lease.expires_at,
                &now_iso,
                now_ms,
            )?;
        }

        // Consume the signed attestation task only after all request, share,
        // transaction and participant fields have passed local validation, but
        // before any MPC signing phase can begin.
        self.db.reserve_peer_attestation_task(
            &attestation_id,
            &verified_digest,
            req.total_tasks,
            req.task_index,
            &now_iso,
        )?;

        self.db.record_peer_phase(
            &req.session_key,
            self.party_index,
            key_id,
            &verified_digest,
            0,
            1,
            &now_iso,
        )?;

        let data = SignData {
            sign_id,
            counterparties,
            message_hash: msg_hash,
        };
        let (u1, k1, tx1) = effective_party
            .sign_phase1(&data)
            .map_err(|e| format!("PEER_SIGN_PHASE1_ABORT:{e:?}"))?;
        let derived_pk_hex = party_compressed_pk_hex(&effective_party);

        let mut map = self
            .sessions
            .lock()
            .map_err(|_| "PEER_SESSION_MUTEX_POISONED".to_string())?;
        if map.contains_key(&req.session_key)
            && !self.retire_expired_signing_session(&mut map, &req.session_key, now_ms)?
        {
            return Err("PEER_SESSION_ALREADY_ACTIVE".to_string());
        }
        if map.len() >= MAX_ACTIVE_PEER_SIGNING_SESSIONS {
            return Err("PEER_SIGNING_SESSION_CAPACITY_REACHED".to_string());
        }
        map.insert(
            req.session_key,
            ActivePeerSigningSession {
                party: effective_party,
                data,
                key_id: key_id.to_string(),
                intent_digest: verified_digest,
                attestation_id,
                task_index: req.task_index,
                lease_authorization: req.lease_authorization,
                unique_1to2: Some(u1),
                keep_1to2: Some(k1),
                unique_2to3: None,
                keep_2to3: None,
                x_coord_hex: None,
                created_at_ms: now_ms,
            },
        );

        Ok(PeerRound1Response {
            party_index: self.party_index,
            derived_pk_hex,
            transmit_1to2: tx1,
        })
    }

    pub fn handle_round2(&self, req: PeerRound2Request) -> Result<PeerRound2Response, String> {
        let now_ms = chrono::Utc::now().timestamp_millis();
        let now_iso = chrono::Utc::now().to_rfc3339();
        let mut map = self
            .sessions
            .lock()
            .map_err(|_| "PEER_SESSION_MUTEX_POISONED".to_string())?;
        if self.retire_expired_signing_session(&mut map, &req.session_key, now_ms)? {
            return Err("PEER_SIGNING_SESSION_EXPIRED_RETIRED".to_string());
        }
        let sess = map
            .get_mut(&req.session_key)
            .ok_or_else(|| "PEER_SESSION_NOT_FOUND".to_string())?;

        if req.lease_authorization != sess.lease_authorization
            || (self.production_mode && req.lease_authorization.is_none())
        {
            return Err("PEER_SIGNING_OPERATION_LEASE_CHANGED_BETWEEN_ROUNDS".to_string());
        }
        validate_peer_signing_lease_authorization(
            req.lease_authorization.as_ref(),
            self.production_mode,
            self.party_index,
            sess.lease_authorization
                .as_ref()
                .map_or("", |lease| lease.operation_id.as_str()),
            sess.task_index,
            &sess.intent_digest,
            now_ms,
        )?;
        if let Some(lease) = req.lease_authorization.as_ref() {
            self.db.consume_peer_signing_lease(
                &lease.lease_id,
                &lease.operation_row_id,
                &lease.signing_session_id,
                lease.peer_id,
                lease.task_index,
                lease.policy_epoch,
                &lease.intent_digest,
                &now_iso,
                now_ms,
            )?;
        }
        if let Some(lease) = req.lease_authorization.as_ref() {
            self.db.assert_peer_signing_lease_active(
                &lease.lease_id,
                &lease.operation_row_id,
                &lease.signing_session_id,
                lease.peer_id,
                lease.task_index,
                lease.policy_epoch,
                &lease.intent_digest,
                now_ms,
            )?;
        }

        self.db.record_peer_phase(
            &req.session_key,
            self.party_index,
            &sess.key_id,
            &sess.intent_digest,
            1,
            2,
            &now_iso,
        )?;

        let u1 = sess
            .unique_1to2
            .take()
            .ok_or_else(|| "PEER_PHASE2_KEPT_STATE_MISSING".to_string())?;
        let k1 = sess
            .keep_1to2
            .take()
            .ok_or_else(|| "PEER_PHASE2_KEPT_MAP_MISSING".to_string())?;

        let (u2, k2, tx2) = sess
            .party
            .sign_phase2(&sess.data, u1, k1, &req.received_1to2)
            .map_err(|e| format!("PEER_SIGN_PHASE2_ABORT:{e:?}"))?;
        sess.unique_2to3 = Some(u2);
        sess.keep_2to3 = Some(k2);

        Ok(PeerRound2Response {
            party_index: self.party_index,
            transmit_2to3: tx2,
        })
    }

    pub fn handle_round3(&self, req: PeerRound3Request) -> Result<PeerRound3Response, String> {
        let now_ms = chrono::Utc::now().timestamp_millis();
        let now_iso = chrono::Utc::now().to_rfc3339();
        let mut map = self
            .sessions
            .lock()
            .map_err(|_| "PEER_SESSION_MUTEX_POISONED".to_string())?;
        if self.retire_expired_signing_session(&mut map, &req.session_key, now_ms)? {
            return Err("PEER_SIGNING_SESSION_EXPIRED_RETIRED".to_string());
        }
        let sess = map
            .get_mut(&req.session_key)
            .ok_or_else(|| "PEER_SESSION_NOT_FOUND".to_string())?;

        if req.lease_authorization != sess.lease_authorization
            || (self.production_mode && req.lease_authorization.is_none())
        {
            return Err("PEER_SIGNING_OPERATION_LEASE_CHANGED_BETWEEN_ROUNDS".to_string());
        }
        validate_peer_signing_lease_authorization(
            req.lease_authorization.as_ref(),
            self.production_mode,
            self.party_index,
            sess.lease_authorization
                .as_ref()
                .map_or("", |lease| lease.operation_id.as_str()),
            sess.task_index,
            &sess.intent_digest,
            now_ms,
        )?;
        if let Some(lease) = req.lease_authorization.as_ref() {
            self.db.assert_peer_signing_lease_active(
                &lease.lease_id,
                &lease.operation_row_id,
                &lease.signing_session_id,
                lease.peer_id,
                lease.task_index,
                lease.policy_epoch,
                &lease.intent_digest,
                now_ms,
            )?;
        }

        self.db.record_peer_phase(
            &req.session_key,
            self.party_index,
            &sess.key_id,
            &sess.intent_digest,
            2,
            3,
            &now_iso,
        )?;

        let u2 = sess
            .unique_2to3
            .take()
            .ok_or_else(|| "PEER_PHASE3_KEPT_STATE_MISSING".to_string())?;
        let k2 = sess
            .keep_2to3
            .take()
            .ok_or_else(|| "PEER_PHASE3_KEPT_MAP_MISSING".to_string())?;

        let (x_coord_hex, broadcast_3to4) = sess
            .party
            .sign_phase3(&sess.data, u2, k2, &req.received_2to3)
            .map_err(|e| format!("PEER_SIGN_PHASE3_ABORT:{e:?}"))?;
        sess.x_coord_hex = Some(x_coord_hex.clone());

        Ok(PeerRound3Response {
            party_index: self.party_index,
            x_coord_hex,
            broadcast_3to4,
        })
    }

    pub fn handle_round4(&self, req: PeerRound4Request) -> Result<PeerRound4Response, String> {
        let now_ms = chrono::Utc::now().timestamp_millis();
        let now_iso = chrono::Utc::now().to_rfc3339();
        let mut map = self
            .sessions
            .lock()
            .map_err(|_| "PEER_SESSION_MUTEX_POISONED".to_string())?;
        if self.retire_expired_signing_session(&mut map, &req.session_key, now_ms)? {
            return Err("PEER_SIGNING_SESSION_EXPIRED_RETIRED".to_string());
        }
        let sess = map
            .remove(&req.session_key)
            .ok_or_else(|| "PEER_SESSION_NOT_FOUND".to_string())?;

        if req.lease_authorization != sess.lease_authorization
            || (self.production_mode && req.lease_authorization.is_none())
        {
            return Err("PEER_SIGNING_OPERATION_LEASE_CHANGED_BETWEEN_ROUNDS".to_string());
        }
        validate_peer_signing_lease_authorization(
            req.lease_authorization.as_ref(),
            self.production_mode,
            self.party_index,
            sess.lease_authorization
                .as_ref()
                .map_or("", |lease| lease.operation_id.as_str()),
            sess.task_index,
            &sess.intent_digest,
            now_ms,
        )?;

        self.db.record_peer_phase(
            &req.session_key,
            self.party_index,
            &sess.key_id,
            &sess.intent_digest,
            3,
            4,
            &now_iso,
        )?;

        let x_coord = sess
            .x_coord_hex
            .as_deref()
            .ok_or_else(|| "PEER_PHASE4_R_COORD_MISSING".to_string())?;
        let (s_hex, rec_id) = sess
            .party
            .sign_phase4(&sess.data, x_coord, &req.broadcasts, true)
            .map_err(|e| format!("PEER_SIGN_PHASE4_ABORT:{e:?}"))?;

        self.db
            .mark_peer_attestation_task_completed(&sess.attestation_id, sess.task_index)?;

        let peer_signing_receipt = if let Some(lease) = sess.lease_authorization.as_ref() {
            let result_hash = crate::transport::peer_signing_receipt::signing_result_hash(
                x_coord, &s_hex, rec_id,
            )?;
            Some(
                crate::transport::peer_signing_receipt::PeerSigningReceipt::sign(
                    crate::transport::peer_signing_receipt::PeerSigningReceiptPayload {
                        version: 1,
                        lease_id: lease.lease_id.clone(),
                        peer_id: self.party_index,
                        policy_epoch: lease.policy_epoch,
                        session_key: req.session_key.clone(),
                        attestation_id: sess.attestation_id.clone(),
                        operation_id: lease.operation_id.clone(),
                        key_id: sess.key_id.clone(),
                        intent_digest: sess.intent_digest.clone(),
                        task_index: u16::try_from(sess.task_index)
                            .map_err(|_| "CUSTODY_PEER_SIGNING_RECEIPT_TASK_INDEX_INVALID")?,
                        result_hash,
                    },
                    &self.peer_ed25519_signing_key,
                )?,
            )
        } else {
            None
        };

        Ok(PeerRound4Response {
            party_index: self.party_index,
            r_hex: x_coord.to_string(),
            s_hex,
            recovery_id: rec_id,
            peer_signing_receipt,
        })
    }

    // ========================================================
    // Distributed DKG Ceremony (Zero Multi-Share Process Exposure)
    // ========================================================

    pub fn handle_dkg_phase1(&self, req: DkgPhase1Request) -> Result<DkgPhase1Response, String> {
        let now_ms = chrono::Utc::now().timestamp_millis();
        let now_iso = chrono::Utc::now().to_rfc3339();
        // This peer independently enforces the production ceremony policy.
        // Reject non-2-of-3 parameters before touching durable key reservations.
        if req.threshold != 2 || req.share_count != 3 {
            return Err("PEER_DKG_REQUIRES_TWO_OF_THREE".to_string());
        }

        self.reap_expired_signing_sessions(now_ms)?;
        let key_id = req.key_id.trim();
        if !self.allowed_key_ids.iter().any(|k| k == key_id) {
            return Err("PEER_DKG_KEY_ID_UNAUTHORIZED".to_string());
        }
        if self.share_file_path(key_id).exists() {
            return Err("PEER_DKG_KEY_ALREADY_EXISTS".to_string());
        }
        let sid = hex::decode(req.session_id_hex.trim())
            .map_err(|_| "PEER_DKG_SESSION_ID_INVALID".to_string())?;
        if sid.len() != 32 {
            return Err("PEER_DKG_SESSION_ID_MUST_BE_32_BYTES".to_string());
        }
        let params = Parameters::new(req.threshold, req.share_count)
            .map_err(|e| format!("PEER_DKG_INVALID_PARAMS:{e}"))?;
        let pi = PartyIndex::new(self.party_index).map_err(|e| e.to_string())?;

        self.db
            .reserve_peer_dkg_key(&req.ceremony_id, self.party_index, key_id, &now_iso)?;

        let dkg = DkgSession::<Secp256k1>::new(params, pi, sid);
        let fragments = dkg.phase1();
        if fragments.len() != usize::from(req.share_count) {
            return Err("PEER_DKG_FRAGMENT_COUNT_MISMATCH".to_string());
        }

        let own_fragment = fragments[usize::from(self.party_index - 1)];
        let mut sealed_fragments = Vec::with_capacity(usize::from(req.share_count - 1));
        for j in 1..=req.share_count {
            if j == self.party_index {
                continue;
            }
            let target_id = self.peer_identity(j)?;
            let frag_bytes = serde_json::to_vec(&fragments[usize::from(j - 1)])
                .map_err(|e| format!("PEER_DKG_FRAG_ENCODE_FAILED:{e}"))?;
            sealed_fragments.push(seal_p2p_payload(
                "dkg",
                &req.ceremony_id,
                "phase1-frag",
                self.party_index,
                j,
                &self.peer_ed25519_signing_key,
                &target_id.box_pubkey_hex,
                &frag_bytes,
            )?);
        }

        let mut map = self
            .dkg_sessions
            .lock()
            .map_err(|_| "PEER_DKG_MUTEX_POISONED".to_string())?;
        map.retain(|_, s| now_ms - s.created_at_ms < 300_000);
        map.insert(
            req.ceremony_id,
            ActivePeerDkgSession {
                key_id: key_id.to_string(),
                dkg: Some(dkg),
                own_fragment: Some(own_fragment),
                share_count: req.share_count,
                created_at_ms: now_ms,
            },
        );

        Ok(DkgPhase1Response {
            party_index: self.party_index,
            sealed_fragments,
        })
    }

    pub fn handle_dkg_phase2(&self, req: DkgPhase2Request) -> Result<DkgPhase2Response, String> {
        let now_iso = chrono::Utc::now().to_rfc3339();
        let mut map = self
            .dkg_sessions
            .lock()
            .map_err(|_| "PEER_DKG_MUTEX_POISONED".to_string())?;
        let sess = map
            .get_mut(&req.ceremony_id)
            .ok_or_else(|| "PEER_DKG_SESSION_NOT_FOUND".to_string())?;

        self.db.record_peer_ceremony_phase(
            &req.ceremony_id,
            "DKG",
            self.party_index,
            &sess.key_id,
            1,
            2,
            &now_iso,
        )?;

        let mut frags_by_sender: BTreeMap<u8, k256::Scalar> = BTreeMap::new();
        frags_by_sender.insert(
            self.party_index,
            sess.own_fragment
                .take()
                .ok_or_else(|| "PEER_DKG_OWN_FRAG_MISSING".to_string())?,
        );
        for env in &req.sealed_fragments {
            let sender_id = self.peer_identity(env.sender_party)?;
            let pt = open_p2p_payload(
                env,
                "dkg",
                &req.ceremony_id,
                "phase1-frag",
                self.party_index,
                &self.peer_box_privkey_hex,
                &sender_id.ed25519_pubkey_hex,
            )?;
            let scalar: k256::Scalar = serde_json::from_slice(&pt)
                .map_err(|e| format!("PEER_DKG_FRAG_DECODE_FAILED:{e}"))?;
            frags_by_sender.insert(env.sender_party, scalar);
        }
        if frags_by_sender.len() != usize::from(sess.share_count) {
            return Err("PEER_DKG_MISSING_PEER_FRAGMENTS".to_string());
        }
        let ordered_frags: Vec<k256::Scalar> = (1..=sess.share_count)
            .map(|i| frags_by_sender[&i])
            .collect();

        let dkg = sess
            .dkg
            .as_mut()
            .ok_or_else(|| "PEER_DKG_CONSUMED".to_string())?;
        let (proof_commitment, zero_tx, bip_broadcast_2to4) = dkg
            .phase2(&ordered_frags)
            .map_err(|e| format!("PEER_DKG_PHASE2_ABORT:{e:?}"))?;

        let mut sealed_zero_2to4 = Vec::with_capacity(zero_tx.len());
        for m in zero_tx {
            let recv = m.parties.receiver.as_u8();
            let target_id = self.peer_identity(recv)?;
            let bytes = serde_json::to_vec(&m).map_err(|e| e.to_string())?;
            sealed_zero_2to4.push(seal_p2p_payload(
                "dkg",
                &req.ceremony_id,
                "phase2-zero",
                self.party_index,
                recv,
                &self.peer_ed25519_signing_key,
                &target_id.box_pubkey_hex,
                &bytes,
            )?);
        }

        Ok(DkgPhase2Response {
            party_index: self.party_index,
            proof_commitment,
            sealed_zero_2to4,
            bip_broadcast_2to4,
        })
    }

    pub fn handle_dkg_phase3(&self, req: DkgPhase3Request) -> Result<DkgPhase3Response, String> {
        let now_iso = chrono::Utc::now().to_rfc3339();
        let mut map = self
            .dkg_sessions
            .lock()
            .map_err(|_| "PEER_DKG_MUTEX_POISONED".to_string())?;
        let sess = map
            .get_mut(&req.ceremony_id)
            .ok_or_else(|| "PEER_DKG_SESSION_NOT_FOUND".to_string())?;

        self.db.record_peer_ceremony_phase(
            &req.ceremony_id,
            "DKG",
            self.party_index,
            &sess.key_id,
            2,
            3,
            &now_iso,
        )?;

        let dkg = sess
            .dkg
            .as_mut()
            .ok_or_else(|| "PEER_DKG_CONSUMED".to_string())?;
        let (zero_tx, mul_tx, bip_broadcast_3to4) = dkg
            .phase3()
            .map_err(|e| format!("PEER_DKG_PHASE3_ABORT:{e:?}"))?;

        let mut sealed_zero_3to4 = Vec::with_capacity(zero_tx.len());
        for m in zero_tx {
            let recv = m.parties.receiver.as_u8();
            let target_id = self.peer_identity(recv)?;
            let bytes = serde_json::to_vec(&m).map_err(|e| e.to_string())?;
            sealed_zero_3to4.push(seal_p2p_payload(
                "dkg",
                &req.ceremony_id,
                "phase3-zero",
                self.party_index,
                recv,
                &self.peer_ed25519_signing_key,
                &target_id.box_pubkey_hex,
                &bytes,
            )?);
        }

        let mut sealed_mul_3to4 = Vec::with_capacity(mul_tx.len());
        for m in mul_tx {
            let recv = m.parties.receiver.as_u8();
            let target_id = self.peer_identity(recv)?;
            let bytes = serde_json::to_vec(&m).map_err(|e| e.to_string())?;
            sealed_mul_3to4.push(seal_p2p_payload(
                "dkg",
                &req.ceremony_id,
                "phase3-mul",
                self.party_index,
                recv,
                &self.peer_ed25519_signing_key,
                &target_id.box_pubkey_hex,
                &bytes,
            )?);
        }

        Ok(DkgPhase3Response {
            party_index: self.party_index,
            sealed_zero_3to4,
            sealed_mul_3to4,
            bip_broadcast_3to4,
        })
    }

    pub fn handle_dkg_phase4(
        &self,
        req: DkgPhase4Request,
    ) -> Result<DistributedCeremonyPublicResult, String> {
        let now_iso = chrono::Utc::now().to_rfc3339();
        let mut map = self
            .dkg_sessions
            .lock()
            .map_err(|_| "PEER_DKG_MUTEX_POISONED".to_string())?;
        let mut sess = map
            .remove(&req.ceremony_id)
            .ok_or_else(|| "PEER_DKG_SESSION_NOT_FOUND".to_string())?;

        self.db.record_peer_ceremony_phase(
            &req.ceremony_id,
            "DKG",
            self.party_index,
            &sess.key_id,
            3,
            4,
            &now_iso,
        )?;

        let mut zero2 = Vec::with_capacity(req.sealed_zero_2to4.len());
        for env in &req.sealed_zero_2to4 {
            let sender_id = self.peer_identity(env.sender_party)?;
            let pt = open_p2p_payload(
                env,
                "dkg",
                &req.ceremony_id,
                "phase2-zero",
                self.party_index,
                &self.peer_box_privkey_hex,
                &sender_id.ed25519_pubkey_hex,
            )?;
            zero2.push(serde_json::from_slice(&pt).map_err(|e| e.to_string())?);
        }

        let mut zero3 = Vec::with_capacity(req.sealed_zero_3to4.len());
        for env in &req.sealed_zero_3to4 {
            let sender_id = self.peer_identity(env.sender_party)?;
            let pt = open_p2p_payload(
                env,
                "dkg",
                &req.ceremony_id,
                "phase3-zero",
                self.party_index,
                &self.peer_box_privkey_hex,
                &sender_id.ed25519_pubkey_hex,
            )?;
            zero3.push(serde_json::from_slice(&pt).map_err(|e| e.to_string())?);
        }

        let mut mul3 = Vec::with_capacity(req.sealed_mul_3to4.len());
        for env in &req.sealed_mul_3to4 {
            let sender_id = self.peer_identity(env.sender_party)?;
            let pt = open_p2p_payload(
                env,
                "dkg",
                &req.ceremony_id,
                "phase3-mul",
                self.party_index,
                &self.peer_box_privkey_hex,
                &sender_id.ed25519_pubkey_hex,
            )?;
            mul3.push(serde_json::from_slice(&pt).map_err(|e| e.to_string())?);
        }

        let mut bip2 = BTreeMap::new();
        for (idx, val) in req.bip_2to4 {
            bip2.insert(PartyIndex::new(idx).map_err(|e| e.to_string())?, val);
        }
        let mut bip3 = BTreeMap::new();
        for (idx, val) in req.bip_3to4 {
            bip3.insert(PartyIndex::new(idx).map_err(|e| e.to_string())?, val);
        }

        let dkg = sess
            .dkg
            .take()
            .ok_or_else(|| "PEER_DKG_CONSUMED".to_string())?;
        let (party, pkg) = dkg
            .phase4(
                &req.proofs_commitments,
                &zero2,
                &zero3,
                &mul3,
                &bip2,
                &bip3,
                compute_eth_address,
            )
            .map_err(|e| format!("PEER_DKG_PHASE4_ABORT:{e:?}"))?;

        seal_party_share(
            &sess.key_id,
            &party,
            self.share_protection.as_ref(),
            &self.share_file_path(&sess.key_id),
        )?;

        Ok(DistributedCeremonyPublicResult {
            party_index: self.party_index,
            protocol: "dkg".to_string(),
            ceremony_id: req.ceremony_id,
            session_id_hex: hex::encode(&party.session_id),
            epoch: 0,
            key_id: sess.key_id,
            pk_hex: party_compressed_pk_hex(&party),
            chain_code_hex: hex::encode(party.derivation_data.chain_code),
            account_xpub: export_account_extended_pubkey(
                &party.pk,
                &party.derivation_data.chain_code,
                false,
            )?,
            account_zpub: export_account_extended_pubkey(
                &party.pk,
                &party.derivation_data.chain_code,
                true,
            )?,
            root_eth_address: compute_eth_address(&party.pk),
            root_tron_address: compute_tron_address(&party.pk),
            root_btc_address: compute_btc_address(&party.pk),
            public_package: pkg,
        })
    }

    // ========================================================
    // Distributed RefreshComplete
    // ========================================================

    pub fn handle_refresh_phase1(
        &self,
        req: RefreshPhase1Request,
    ) -> Result<DkgPhase1Response, String> {
        let now_ms = chrono::Utc::now().timestamp_millis();
        let now_iso = chrono::Utc::now().to_rfc3339();
        self.reap_expired_signing_sessions(now_ms)?;
        let key_id = req.key_id.trim();
        if !self.allowed_key_ids.iter().any(|k| k == key_id) {
            return Err("PEER_REFRESH_KEY_ID_UNAUTHORIZED".to_string());
        }
        let refresh_sid = hex::decode(req.refresh_sid_hex.trim())
            .map_err(|_| "PEER_REFRESH_SID_INVALID".to_string())?;
        if refresh_sid.len() != 32 {
            return Err("PEER_REFRESH_SID_MUST_BE_32_BYTES".to_string());
        }

        let share_path = self.share_file_path(key_id);
        let original_share_digest = sealed_share_digest(&share_path)?;
        let party = unseal_party_share(
            &share_path,
            self.party_index,
            key_id,
            self.share_protection.as_ref(),
        )?;
        if self
            .db
            .get_latest_committed_public_package(key_id)?
            .is_some()
        {
            self.verify_local_share_with_authenticated_package(key_id, &party)?;
        }
        let share_count = party.parameters.share_count;

        self.db.record_peer_ceremony_phase(
            &req.ceremony_id,
            "REFRESH",
            self.party_index,
            key_id,
            0,
            1,
            &now_iso,
        )?;

        let fragments = party.refresh_complete_phase1();
        let own_fragment = fragments[usize::from(self.party_index - 1)];
        let mut sealed_fragments = Vec::with_capacity(usize::from(share_count - 1));
        for j in 1..=share_count {
            if j == self.party_index {
                continue;
            }
            let target_id = self.peer_identity(j)?;
            let frag_bytes = serde_json::to_vec(&fragments[usize::from(j - 1)])
                .map_err(|e| format!("PEER_REFRESH_FRAG_ENCODE_FAILED:{e}"))?;
            sealed_fragments.push(seal_p2p_payload(
                "refresh",
                &req.ceremony_id,
                "phase1-frag",
                self.party_index,
                j,
                &self.peer_ed25519_signing_key,
                &target_id.box_pubkey_hex,
                &frag_bytes,
            )?);
        }

        let mut map = self
            .refresh_sessions
            .lock()
            .map_err(|_| "PEER_REFRESH_MUTEX_POISONED".to_string())?;
        map.retain(|_, s| now_ms - s.created_at_ms < 300_000);
        map.insert(
            req.ceremony_id,
            ActivePeerRefreshSession {
                key_id: key_id.to_string(),
                party,
                original_share_digest,
                refresh_sid,
                own_fragment: Some(own_fragment),
                correction_value: None,
                zero_kept_2to3: None,
                zero_kept_3to4: None,
                mul_kept_3to4: None,
                created_at_ms: now_ms,
            },
        );

        Ok(DkgPhase1Response {
            party_index: self.party_index,
            sealed_fragments,
        })
    }

    pub fn handle_refresh_phase2(
        &self,
        req: RefreshPhase2Request,
    ) -> Result<RefreshPhase2Response, String> {
        let now_iso = chrono::Utc::now().to_rfc3339();
        let mut map = self
            .refresh_sessions
            .lock()
            .map_err(|_| "PEER_REFRESH_MUTEX_POISONED".to_string())?;
        let sess = map
            .get_mut(&req.ceremony_id)
            .ok_or_else(|| "PEER_REFRESH_SESSION_NOT_FOUND".to_string())?;

        self.db.record_peer_ceremony_phase(
            &req.ceremony_id,
            "REFRESH",
            self.party_index,
            &sess.key_id,
            1,
            2,
            &now_iso,
        )?;

        let share_count = sess.party.parameters.share_count;
        let mut frags_by_sender: BTreeMap<u8, k256::Scalar> = BTreeMap::new();
        frags_by_sender.insert(
            self.party_index,
            sess.own_fragment
                .take()
                .ok_or_else(|| "PEER_REFRESH_OWN_FRAG_MISSING".to_string())?,
        );
        for env in &req.sealed_fragments {
            let sender_id = self.peer_identity(env.sender_party)?;
            let pt = open_p2p_payload(
                env,
                "refresh",
                &req.ceremony_id,
                "phase1-frag",
                self.party_index,
                &self.peer_box_privkey_hex,
                &sender_id.ed25519_pubkey_hex,
            )?;
            let scalar: k256::Scalar = serde_json::from_slice(&pt).map_err(|e| e.to_string())?;
            frags_by_sender.insert(env.sender_party, scalar);
        }
        if frags_by_sender.len() != usize::from(share_count) {
            return Err("PEER_REFRESH_MISSING_FRAGMENTS".to_string());
        }
        let ordered: Vec<k256::Scalar> = (1..=share_count).map(|i| frags_by_sender[&i]).collect();
        let (corr, proof_commitment, zero_kept, zero_tx) = sess
            .party
            .refresh_complete_phase2(&sess.refresh_sid, &ordered);

        let mut sealed_zero_2to4 = Vec::with_capacity(zero_tx.len());
        for m in zero_tx {
            let recv = m.parties.receiver.as_u8();
            let target_id = self.peer_identity(recv)?;
            let bytes = serde_json::to_vec(&m).map_err(|e| e.to_string())?;
            sealed_zero_2to4.push(seal_p2p_payload(
                "refresh",
                &req.ceremony_id,
                "phase2-zero",
                self.party_index,
                recv,
                &self.peer_ed25519_signing_key,
                &target_id.box_pubkey_hex,
                &bytes,
            )?);
        }

        sess.correction_value = Some(corr);
        sess.zero_kept_2to3 = Some(zero_kept);

        Ok(RefreshPhase2Response {
            party_index: self.party_index,
            proof_commitment,
            sealed_zero_2to4,
        })
    }

    pub fn handle_refresh_phase3(
        &self,
        req: RefreshPhase3Request,
    ) -> Result<RefreshPhase3Response, String> {
        let now_iso = chrono::Utc::now().to_rfc3339();
        let mut map = self
            .refresh_sessions
            .lock()
            .map_err(|_| "PEER_REFRESH_MUTEX_POISONED".to_string())?;
        let sess = map
            .get_mut(&req.ceremony_id)
            .ok_or_else(|| "PEER_REFRESH_SESSION_NOT_FOUND".to_string())?;

        self.db.record_peer_ceremony_phase(
            &req.ceremony_id,
            "REFRESH",
            self.party_index,
            &sess.key_id,
            2,
            3,
            &now_iso,
        )?;

        let zk23 = sess
            .zero_kept_2to3
            .take()
            .ok_or_else(|| "PEER_REFRESH_ZKEPT_23_MISSING".to_string())?;
        let (zk34, zero_tx, mk34, mul_tx) =
            sess.party.refresh_complete_phase3(&sess.refresh_sid, &zk23);

        let mut sealed_zero_3to4 = Vec::with_capacity(zero_tx.len());
        for m in zero_tx {
            let recv = m.parties.receiver.as_u8();
            let target_id = self.peer_identity(recv)?;
            let bytes = serde_json::to_vec(&m).map_err(|e| e.to_string())?;
            sealed_zero_3to4.push(seal_p2p_payload(
                "refresh",
                &req.ceremony_id,
                "phase3-zero",
                self.party_index,
                recv,
                &self.peer_ed25519_signing_key,
                &target_id.box_pubkey_hex,
                &bytes,
            )?);
        }

        let mut sealed_mul_3to4 = Vec::with_capacity(mul_tx.len());
        for m in mul_tx {
            let recv = m.parties.receiver.as_u8();
            let target_id = self.peer_identity(recv)?;
            let bytes = serde_json::to_vec(&m).map_err(|e| e.to_string())?;
            sealed_mul_3to4.push(seal_p2p_payload(
                "refresh",
                &req.ceremony_id,
                "phase3-mul",
                self.party_index,
                recv,
                &self.peer_ed25519_signing_key,
                &target_id.box_pubkey_hex,
                &bytes,
            )?);
        }

        sess.zero_kept_3to4 = Some(zk34);
        sess.mul_kept_3to4 = Some(mk34);

        Ok(RefreshPhase3Response {
            party_index: self.party_index,
            sealed_zero_3to4,
            sealed_mul_3to4,
        })
    }

    pub fn handle_refresh_phase4(
        &self,
        req: RefreshPhase4Request,
    ) -> Result<DistributedCeremonyPublicResult, String> {
        let now_iso = chrono::Utc::now().to_rfc3339();
        let mut map = self
            .refresh_sessions
            .lock()
            .map_err(|_| "PEER_REFRESH_MUTEX_POISONED".to_string())?;
        let mut sess = map
            .remove(&req.ceremony_id)
            .ok_or_else(|| "PEER_REFRESH_SESSION_NOT_FOUND".to_string())?;

        self.db.record_peer_ceremony_phase(
            &req.ceremony_id,
            "REFRESH",
            self.party_index,
            &sess.key_id,
            3,
            4,
            &now_iso,
        )?;

        let corr = sess
            .correction_value
            .take()
            .ok_or_else(|| "PEER_REFRESH_CORR_MISSING".to_string())?;
        let zk34 = sess
            .zero_kept_3to4
            .take()
            .ok_or_else(|| "PEER_REFRESH_Z34_MISSING".to_string())?;
        let mk34 = sess
            .mul_kept_3to4
            .take()
            .ok_or_else(|| "PEER_REFRESH_M34_MISSING".to_string())?;

        let mut zero2 = Vec::with_capacity(req.sealed_zero_2to4.len());
        for env in &req.sealed_zero_2to4 {
            let sender_id = self.peer_identity(env.sender_party)?;
            let pt = open_p2p_payload(
                env,
                "refresh",
                &req.ceremony_id,
                "phase2-zero",
                self.party_index,
                &self.peer_box_privkey_hex,
                &sender_id.ed25519_pubkey_hex,
            )?;
            zero2.push(serde_json::from_slice(&pt).map_err(|e| e.to_string())?);
        }

        let mut zero3 = Vec::with_capacity(req.sealed_zero_3to4.len());
        for env in &req.sealed_zero_3to4 {
            let sender_id = self.peer_identity(env.sender_party)?;
            let pt = open_p2p_payload(
                env,
                "refresh",
                &req.ceremony_id,
                "phase3-zero",
                self.party_index,
                &self.peer_box_privkey_hex,
                &sender_id.ed25519_pubkey_hex,
            )?;
            zero3.push(serde_json::from_slice(&pt).map_err(|e| e.to_string())?);
        }

        let mut mul3 = Vec::with_capacity(req.sealed_mul_3to4.len());
        for env in &req.sealed_mul_3to4 {
            let sender_id = self.peer_identity(env.sender_party)?;
            let pt = open_p2p_payload(
                env,
                "refresh",
                &req.ceremony_id,
                "phase3-mul",
                self.party_index,
                &self.peer_box_privkey_hex,
                &sender_id.ed25519_pubkey_hex,
            )?;
            mul3.push(serde_json::from_slice(&pt).map_err(|e| e.to_string())?);
        }

        let new_party = sess
            .party
            .refresh_complete_phase4(
                &sess.refresh_sid,
                &corr,
                &req.proofs_commitments,
                &zk34,
                &zero2,
                &zero3,
                &mk34,
                &mul3,
            )
            .map_err(|e| format!("PEER_REFRESH_PHASE4_ABORT:{e:?}"))?;

        let _share_commit_guard = self
            .share_commit_lock
            .lock()
            .map_err(|_| "PEER_SHARE_COMMIT_MUTEX_POISONED")?;
        replace_party_share_if_unchanged(
            &sess.key_id,
            &new_party,
            self.share_protection.as_ref(),
            &self.share_file_path(&sess.key_id),
            &sess.original_share_digest,
        )?;

        let my_verifying_share: AffinePoint =
            (ProjectivePoint::GENERATOR * new_party.poly_point).to_affine();
        let mut partial_shares = BTreeMap::new();
        partial_shares.insert(new_party.party_index, my_verifying_share);
        let partial_pkg =
            PublicKeyPackage::new(new_party.pk, partial_shares, new_party.parameters.clone());

        let next_epoch = self
            .db
            .get_latest_committed_public_package(&sess.key_id)?
            .map(|r| r.epoch.saturating_add(1))
            .unwrap_or(1);

        Ok(DistributedCeremonyPublicResult {
            party_index: self.party_index,
            protocol: "refresh".to_string(),
            ceremony_id: req.ceremony_id,
            session_id_hex: hex::encode(&new_party.session_id),
            epoch: next_epoch,
            key_id: sess.key_id,
            pk_hex: party_compressed_pk_hex(&new_party),
            chain_code_hex: hex::encode(new_party.derivation_data.chain_code),
            account_xpub: export_account_extended_pubkey(
                &new_party.pk,
                &new_party.derivation_data.chain_code,
                false,
            )?,
            account_zpub: export_account_extended_pubkey(
                &new_party.pk,
                &new_party.derivation_data.chain_code,
                true,
            )?,
            root_eth_address: compute_eth_address(&new_party.pk),
            root_tron_address: compute_tron_address(&new_party.pk),
            root_btc_address: compute_btc_address(&new_party.pk),
            public_package: partial_pkg,
        })
    }

    // ========================================================
    // Distributed Lost-Peer Repair
    // ========================================================

    pub fn handle_repair_term(&self, req: RepairTermRequest) -> Result<RepairTermResponse, String> {
        let now_iso = chrono::Utc::now().to_rfc3339();
        let now_ms = chrono::Utc::now().timestamp_millis();
        self.reap_expired_signing_sessions(now_ms)?;
        let key_id = req.key_id.trim();
        if !self.allowed_key_ids.iter().any(|k| k == key_id) {
            return Err("PEER_REPAIR_KEY_ID_UNAUTHORIZED".to_string());
        }
        let repair_id = hex::decode(req.repair_id_hex.trim())
            .map_err(|_| "PEER_REPAIR_ID_INVALID".to_string())?;
        if repair_id.len() != 32 {
            return Err("PEER_REPAIR_ID_INVALID_LENGTH".to_string());
        }
        let target = PartyIndex::new(req.target_party).map_err(|e| e.to_string())?;
        let helpers = validate_repair_helper_set(&req.helpers, req.target_party, self.party_index)?;

        self.db.record_peer_ceremony_phase(
            &format!("{}:term:{}", req.ceremony_id, self.party_index),
            "REPAIR_TERM",
            self.party_index,
            key_id,
            0,
            4,
            &now_iso,
        )?;

        let share_path = self.share_file_path(key_id);
        let party = unseal_party_share(
            &share_path,
            self.party_index,
            key_id,
            self.share_protection.as_ref(),
        )?;
        // A helper may contribute a repair term only after proving its local share
        // against the committed, three-peer-attested package. The same package is
        // carried to the replacement so it can restore its package receipt before
        // the mandatory post-repair RefreshComplete preflight.
        let authenticated_public_package =
            self.verify_local_share_with_authenticated_package(key_id, &party)?;
        let term = party
            .repair_term(&helpers, target, &repair_id)
            .map_err(|e| format!("PEER_REPAIR_TERM_FAILED:{e:?}"))?;

        let target_id = self.peer_identity(req.target_party)?;
        let bytes = serde_json::to_vec(&term).map_err(|e| e.to_string())?;
        let sealed_term = seal_p2p_payload(
            "repair",
            &req.ceremony_id,
            "term",
            self.party_index,
            req.target_party,
            &self.peer_ed25519_signing_key,
            &target_id.box_pubkey_hex,
            &bytes,
        )?;

        Ok(RepairTermResponse {
            party_index: self.party_index,
            sealed_term,
            authenticated_public_package,
        })
    }

    pub fn handle_repair_assemble(
        &self,
        req: RepairAssembleRequest,
    ) -> Result<RepairAssembleResponse, String> {
        let now_iso = chrono::Utc::now().to_rfc3339();
        let now_ms = chrono::Utc::now().timestamp_millis();
        self.reap_expired_signing_sessions(now_ms)?;
        let key_id = req.key_id.trim();
        if !self.allowed_key_ids.iter().any(|k| k == key_id) {
            return Err("PEER_REPAIR_KEY_ID_UNAUTHORIZED".to_string());
        }
        if req.authenticated_public_package.key_id != key_id {
            return Err("PEER_REPAIR_AUTH_PACKAGE_KEY_ID_MISMATCH".to_string());
        }
        let trusted = self.trusted_peer_ed25519_pubkeys()?;
        verify_authenticated_public_package(&req.authenticated_public_package, key_id, &trusted)?;
        let requested_package_bytes = postcard::to_allocvec(&req.public_package)
            .map_err(|e| format!("PEER_REPAIR_PUBLIC_PACKAGE_ENCODE_FAILED:{e}"))?;
        let authenticated_package_bytes =
            postcard::to_allocvec(&req.authenticated_public_package.public_package)
                .map_err(|e| format!("PEER_REPAIR_AUTH_PACKAGE_ENCODE_FAILED:{e}"))?;
        if requested_package_bytes != authenticated_package_bytes {
            return Err("PEER_REPAIR_AUTH_PACKAGE_PUBLIC_PACKAGE_MISMATCH".to_string());
        }
        let repair_id = hex::decode(req.repair_id_hex.trim())
            .map_err(|_| "PEER_REPAIR_ID_INVALID".to_string())?;
        if repair_id.len() != 32 {
            return Err("PEER_REPAIR_ID_INVALID_LENGTH".to_string());
        }
        let target = PartyIndex::new(self.party_index).map_err(|e| e.to_string())?;
        let threshold = usize::from(req.public_package.threshold());
        let share_count = usize::from(req.public_package.share_count());
        let term_senders: Vec<u8> = req
            .sealed_terms
            .iter()
            .map(|env| env.sender_party)
            .collect();
        validate_repair_term_senders(&term_senders, self.party_index, threshold, share_count)?;

        self.db.record_peer_ceremony_phase(
            &format!("{}:assemble:{}", req.ceremony_id, self.party_index),
            "REPAIR_ASSEMBLE",
            self.party_index,
            key_id,
            0,
            4,
            &now_iso,
        )?;

        let mut terms: Vec<RepairTerm<Secp256k1>> = Vec::with_capacity(req.sealed_terms.len());
        for env in &req.sealed_terms {
            let sender_id = self.peer_identity(env.sender_party)?;
            let pt = open_p2p_payload(
                env,
                "repair",
                &req.ceremony_id,
                "term",
                self.party_index,
                &self.peer_box_privkey_hex,
                &sender_id.ed25519_pubkey_hex,
            )?;
            terms.push(serde_json::from_slice(&pt).map_err(|e| e.to_string())?);
        }

        let hollow = repair_assemble(&req.public_package, target, &terms, |pk| {
            compute_eth_address(pk)
        })
        .map_err(|e| format!("PEER_REPAIR_ASSEMBLE_FAILED:{e:?}"))?;

        let authenticated_package = &req.authenticated_public_package;
        if authenticated_package.session_id_hex != hex::encode(&hollow.session_id)
            || authenticated_package.chain_code_hex
                != hex::encode(hollow.derivation_data.chain_code)
            || authenticated_package.pk_hex != party_compressed_pk_hex(&hollow)
        {
            return Err("PEER_REPAIR_AUTH_PACKAGE_SHARE_BINDING_MISMATCH".to_string());
        }
        verify_party_share_against_public_package(
            &hollow,
            &authenticated_package.public_package,
            self.party_index,
        )?;

        seal_party_share(
            key_id,
            &hollow,
            self.share_protection.as_ref(),
            &self.share_file_path(key_id),
        )?;

        // A fresh replacement peer has no local package receipt or package file.
        // Install the helper-attested canonical package before reporting repair
        // complete, so its mandatory RefreshComplete preflight can verify the
        // newly sealed share without ever bypassing the package boundary.
        self.handle_install_public_package(InstallPublicPackageRequest {
            ceremony_id: format!("{}:repair-package-install", req.ceremony_id),
            package: req.authenticated_public_package,
        })?;

        Ok(RepairAssembleResponse {
            party_index: self.party_index,
            pk_hex: party_compressed_pk_hex(&hollow),
            assembled_hollow_share: true,
        })
    }

    // ========================================================
    // Authenticated Public Package Attestation & Durable Install
    // ========================================================

    pub fn handle_attest_public_package(
        &self,
        req: AttestPublicPackageRequest,
    ) -> Result<AttestPublicPackageResponse, String> {
        let key_id = req.package.key_id.trim();
        if !self.allowed_key_ids.iter().any(|k| k == key_id) {
            return Err("PEER_PUBLIC_PKG_KEY_ID_UNAUTHORIZED".to_string());
        }
        let share_path = self.share_file_path(key_id);
        let party = unseal_party_share(
            &share_path,
            self.party_index,
            key_id,
            self.share_protection.as_ref(),
        )?;
        if req.package.session_id_hex != hex::encode(&party.session_id)
            || req.package.chain_code_hex != hex::encode(party.derivation_data.chain_code)
            || req.package.pk_hex != party_compressed_pk_hex(&party)
        {
            return Err("PEER_PUBLIC_PKG_SHARE_BINDING_MISMATCH".to_string());
        }
        verify_party_share_against_public_package(
            &party,
            &req.package.public_package,
            self.party_index,
        )?;
        let attestation = sign_public_package_attestation(
            &req.package,
            self.party_index,
            &self.peer_ed25519_signing_key,
        )?;
        Ok(AttestPublicPackageResponse {
            party_index: self.party_index,
            attestation,
        })
    }

    pub fn handle_install_public_package(
        &self,
        req: InstallPublicPackageRequest,
    ) -> Result<InstallPublicPackageResponse, String> {
        let now_iso = chrono::Utc::now().to_rfc3339();
        let key_id = req.package.key_id.trim();
        if !self.allowed_key_ids.iter().any(|k| k == key_id) {
            return Err("PEER_PUBLIC_PKG_KEY_ID_UNAUTHORIZED".to_string());
        }
        let trusted = self.trusted_peer_ed25519_pubkeys()?;
        verify_authenticated_public_package(&req.package, key_id, &trusted)?;

        let share_path = self.share_file_path(key_id);
        let party = unseal_party_share(
            &share_path,
            self.party_index,
            key_id,
            self.share_protection.as_ref(),
        )?;
        if req.package.session_id_hex != hex::encode(&party.session_id)
            || req.package.chain_code_hex != hex::encode(party.derivation_data.chain_code)
            || req.package.pk_hex != party_compressed_pk_hex(&party)
        {
            return Err("PEER_PUBLIC_PKG_SHARE_BINDING_MISMATCH".to_string());
        }
        verify_party_share_against_public_package(
            &party,
            &req.package.public_package,
            self.party_index,
        )?;

        let pkg_path = self.public_package_file_path(key_id);
        let pkg_path_str = pkg_path.to_string_lossy().to_string();
        match self.db.reserve_public_package_install(
            key_id,
            req.package.epoch,
            &req.package.ceremony_id,
            &req.package.session_id_hex,
            &req.package.pk_hex,
            &req.package.chain_code_hex,
            &req.package.package_sha256,
            &pkg_path_str,
            &now_iso,
        )? {
            PublicPackageInstallReservation::IdempotentReplay { file_sha256 } => {
                let (existing, disk_sha) = load_authenticated_public_package(&pkg_path, key_id)?;
                if hex::encode(disk_sha) != file_sha256
                    || existing.package_sha256 != req.package.package_sha256
                {
                    return Err("PEER_PUBLIC_PKG_REPLAY_DISK_MISMATCH".to_string());
                }
                Ok(InstallPublicPackageResponse {
                    party_index: self.party_index,
                    key_id: key_id.to_string(),
                    epoch: req.package.epoch,
                    package_sha256: req.package.package_sha256,
                    file_sha256,
                })
            }
            PublicPackageInstallReservation::ProceedNew {
                expected_prior_file_sha256,
            } => {
                let prior_arr = match expected_prior_file_sha256 {
                    Some(ref h) => {
                        let bytes = hex::decode(h)
                            .map_err(|_| "PEER_PUBLIC_PKG_PRIOR_SHA_INVALID".to_string())?;
                        let arr: [u8; 32] = bytes
                            .try_into()
                            .map_err(|_| "PEER_PUBLIC_PKG_PRIOR_SHA_LEN_INVALID".to_string())?;
                        Some(arr)
                    }
                    None => None,
                };
                let disk_sha =
                    save_authenticated_public_package(&req.package, &pkg_path, prior_arr.as_ref())?;
                let disk_sha_hex = hex::encode(disk_sha);
                self.db.commit_public_package_install(
                    key_id,
                    req.package.epoch,
                    &req.package.ceremony_id,
                    &req.package.session_id_hex,
                    &req.package.package_sha256,
                    &disk_sha_hex,
                    &pkg_path_str,
                    &now_iso,
                )?;
                Ok(InstallPublicPackageResponse {
                    party_index: self.party_index,
                    key_id: key_id.to_string(),
                    epoch: req.package.epoch,
                    package_sha256: req.package.package_sha256,
                    file_sha256: disk_sha_hex,
                })
            }
        }
    }
}

pub struct InProcessPeerTransport {
    peers: BTreeMap<u8, Arc<PeerDaemonState>>,
}

impl InProcessPeerTransport {
    pub fn new(peers: BTreeMap<u8, Arc<PeerDaemonState>>) -> Self {
        Self { peers }
    }
}

impl PeerTransport for InProcessPeerTransport {
    fn preflight<'a>(
        &'a self,
        party_index: u8,
        _probe_id: String,
        key_id: String,
    ) -> crate::transport::BoxFuture<'a, Result<u8, String>> {
        Box::pin(async move {
            let peer = self
                .peers
                .get(&party_index)
                .ok_or_else(|| format!("PEER_{party_index}_MISSING"))?;
            peer.validate_key_share_preflight(&key_id)?;
            Ok(peer.party_index)
        })
    }

    fn round1<'a>(
        &'a self,
        party_index: u8,
        req: PeerRound1Request,
    ) -> crate::transport::BoxFuture<'a, Result<PeerRound1Response, String>> {
        Box::pin(async move {
            let p = self
                .peers
                .get(&party_index)
                .ok_or_else(|| format!("PEER_{party_index}_MISSING"))?;
            p.handle_round1(req)
        })
    }

    fn round2<'a>(
        &'a self,
        party_index: u8,
        req: PeerRound2Request,
    ) -> crate::transport::BoxFuture<'a, Result<PeerRound2Response, String>> {
        Box::pin(async move {
            let p = self
                .peers
                .get(&party_index)
                .ok_or_else(|| format!("PEER_{party_index}_MISSING"))?;
            p.handle_round2(req)
        })
    }

    fn round3<'a>(
        &'a self,
        party_index: u8,
        req: PeerRound3Request,
    ) -> crate::transport::BoxFuture<'a, Result<PeerRound3Response, String>> {
        Box::pin(async move {
            let p = self
                .peers
                .get(&party_index)
                .ok_or_else(|| format!("PEER_{party_index}_MISSING"))?;
            p.handle_round3(req)
        })
    }

    fn round4<'a>(
        &'a self,
        party_index: u8,
        req: PeerRound4Request,
    ) -> crate::transport::BoxFuture<'a, Result<PeerRound4Response, String>> {
        Box::pin(async move {
            let p = self
                .peers
                .get(&party_index)
                .ok_or_else(|| format!("PEER_{party_index}_MISSING"))?;
            p.handle_round4(req)
        })
    }

    fn dkg_phase1<'a>(
        &'a self,
        party_index: u8,
        req: DkgPhase1Request,
    ) -> crate::transport::BoxFuture<'a, Result<DkgPhase1Response, String>> {
        Box::pin(async move {
            self.peers
                .get(&party_index)
                .ok_or_else(|| format!("PEER_{party_index}_MISSING"))?
                .handle_dkg_phase1(req)
        })
    }

    fn dkg_phase2<'a>(
        &'a self,
        party_index: u8,
        req: DkgPhase2Request,
    ) -> crate::transport::BoxFuture<'a, Result<DkgPhase2Response, String>> {
        Box::pin(async move {
            self.peers
                .get(&party_index)
                .ok_or_else(|| format!("PEER_{party_index}_MISSING"))?
                .handle_dkg_phase2(req)
        })
    }

    fn dkg_phase3<'a>(
        &'a self,
        party_index: u8,
        req: DkgPhase3Request,
    ) -> crate::transport::BoxFuture<'a, Result<DkgPhase3Response, String>> {
        Box::pin(async move {
            self.peers
                .get(&party_index)
                .ok_or_else(|| format!("PEER_{party_index}_MISSING"))?
                .handle_dkg_phase3(req)
        })
    }

    fn dkg_phase4<'a>(
        &'a self,
        party_index: u8,
        req: DkgPhase4Request,
    ) -> crate::transport::BoxFuture<'a, Result<DistributedCeremonyPublicResult, String>> {
        Box::pin(async move {
            self.peers
                .get(&party_index)
                .ok_or_else(|| format!("PEER_{party_index}_MISSING"))?
                .handle_dkg_phase4(req)
        })
    }

    fn refresh_phase1<'a>(
        &'a self,
        party_index: u8,
        req: RefreshPhase1Request,
    ) -> crate::transport::BoxFuture<'a, Result<DkgPhase1Response, String>> {
        Box::pin(async move {
            self.peers
                .get(&party_index)
                .ok_or_else(|| format!("PEER_{party_index}_MISSING"))?
                .handle_refresh_phase1(req)
        })
    }

    fn refresh_phase2<'a>(
        &'a self,
        party_index: u8,
        req: RefreshPhase2Request,
    ) -> crate::transport::BoxFuture<'a, Result<RefreshPhase2Response, String>> {
        Box::pin(async move {
            self.peers
                .get(&party_index)
                .ok_or_else(|| format!("PEER_{party_index}_MISSING"))?
                .handle_refresh_phase2(req)
        })
    }

    fn refresh_phase3<'a>(
        &'a self,
        party_index: u8,
        req: RefreshPhase3Request,
    ) -> crate::transport::BoxFuture<'a, Result<RefreshPhase3Response, String>> {
        Box::pin(async move {
            self.peers
                .get(&party_index)
                .ok_or_else(|| format!("PEER_{party_index}_MISSING"))?
                .handle_refresh_phase3(req)
        })
    }

    fn refresh_phase4<'a>(
        &'a self,
        party_index: u8,
        req: RefreshPhase4Request,
    ) -> crate::transport::BoxFuture<'a, Result<DistributedCeremonyPublicResult, String>> {
        Box::pin(async move {
            self.peers
                .get(&party_index)
                .ok_or_else(|| format!("PEER_{party_index}_MISSING"))?
                .handle_refresh_phase4(req)
        })
    }

    fn repair_term<'a>(
        &'a self,
        party_index: u8,
        req: RepairTermRequest,
    ) -> crate::transport::BoxFuture<'a, Result<RepairTermResponse, String>> {
        Box::pin(async move {
            self.peers
                .get(&party_index)
                .ok_or_else(|| format!("PEER_{party_index}_MISSING"))?
                .handle_repair_term(req)
        })
    }

    fn repair_assemble<'a>(
        &'a self,
        party_index: u8,
        req: RepairAssembleRequest,
    ) -> crate::transport::BoxFuture<'a, Result<RepairAssembleResponse, String>> {
        Box::pin(async move {
            self.peers
                .get(&party_index)
                .ok_or_else(|| format!("PEER_{party_index}_MISSING"))?
                .handle_repair_assemble(req)
        })
    }

    fn attest_public_package<'a>(
        &'a self,
        party_index: u8,
        req: AttestPublicPackageRequest,
    ) -> crate::transport::BoxFuture<'a, Result<AttestPublicPackageResponse, String>> {
        Box::pin(async move {
            self.peers
                .get(&party_index)
                .ok_or_else(|| format!("PEER_{party_index}_MISSING"))?
                .handle_attest_public_package(req)
        })
    }

    fn install_public_package<'a>(
        &'a self,
        party_index: u8,
        req: InstallPublicPackageRequest,
    ) -> crate::transport::BoxFuture<'a, Result<InstallPublicPackageResponse, String>> {
        Box::pin(async move {
            self.peers
                .get(&party_index)
                .ok_or_else(|| format!("PEER_{party_index}_MISSING"))?
                .handle_install_public_package(req)
        })
    }
}

pub fn verify_gateway_caller(
    state: &PeerDaemonState,
    client_cert: Option<&VerifiedClientCert>,
    headers: &HeaderMap,
    session_key: &str,
    raw_body: &str,
) -> Result<(), (StatusCode, String)> {
    // 1. mTLS X.509 SAN check when TLS client cert is present or mTLS enforced
    if state.production_mode || state.enforce_mtls {
        if client_cert.is_none() {
            return Err((
                StatusCode::UNAUTHORIZED,
                "CUSTODY_MTLS_CLIENT_CERT_REQUIRED".to_string(),
            ));
        }
        if state
            .expected_gateway_tls_san
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .is_none()
        {
            return Err((
                StatusCode::SERVICE_UNAVAILABLE,
                "CUSTODY_PEER_EXPECTED_GATEWAY_SAN_NOT_CONFIGURED".to_string(),
            ));
        }
    }
    if let (Some(cert), Some(expected_san)) = (client_cert, &state.expected_gateway_tls_san) {
        if !cert.matches_san(expected_san) {
            return Err((
                StatusCode::FORBIDDEN,
                "CUSTODY_MTLS_SAN_ROLE_MISMATCH".to_string(),
            ));
        }
    }

    // 2. Caller Role must explicitly be "gateway"
    let caller_role = headers
        .get("X-Wayones-Caller-Role")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .trim();
    if caller_role != "gateway" {
        return Err((
            StatusCode::FORBIDDEN,
            "CUSTODY_CALLER_ROLE_NOT_AUTHORIZED".to_string(),
        ));
    }

    let ts_str = headers
        .get("X-Wayones-Caller-Timestamp")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let nonce = headers
        .get("X-Wayones-Caller-Nonce")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let hdr_session = headers
        .get("X-Wayones-Peer-Session")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let sig_hex = headers
        .get("X-Wayones-Caller-Ed25519-Sig")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");

    let ts = ts_str.parse::<i64>().map_err(|_| {
        (
            StatusCode::UNAUTHORIZED,
            "PEER_INVALID_TIMESTAMP".to_string(),
        )
    })?;
    if hdr_session != session_key {
        return Err((
            StatusCode::UNAUTHORIZED,
            "PEER_SESSION_HEADER_MISMATCH".to_string(),
        ));
    }

    let now_sec = chrono::Utc::now().timestamp();
    if !verify_caller_rpc_ed25519(
        &state.trusted_gateway_ed25519_vk,
        PeerRpcAuthEnvelope {
            caller_role,
            target_party: state.party_index,
            ts_sec: ts,
            nonce,
            session_key,
            raw_body,
            provided_sig_hex: sig_hex,
            now_sec,
        },
    ) {
        return Err((
            StatusCode::UNAUTHORIZED,
            "CUSTODY_CALLER_ED25519_SIGNATURE_INVALID".to_string(),
        ));
    }

    // 3. Replay guard on nonce
    state
        .db
        .record_caller_nonce_once(nonce, caller_role, ts)
        .map_err(|e| (StatusCode::CONFLICT, e))?;

    Ok(())
}

pub fn build_peer_router(state: Arc<PeerDaemonState>) -> Router {
    async fn health(
        State(st): State<Arc<PeerDaemonState>>,
        cert_ext: Option<Extension<VerifiedClientCert>>,
    ) -> (StatusCode, Json<serde_json::Value>) {
        // Production probes must authenticate with the configured client certificate.
        // Reject before touching the HSM so unauthenticated callers cannot exhaust token operations.
        if (st.production_mode || st.enforce_mtls) && cert_ext.is_none() {
            return (
                StatusCode::UNAUTHORIZED,
                Json(serde_json::json!({ "status": "unauthorized" })),
            );
        }
        // Report only coarse health state; never return provider, token, or DB errors.
        let hsm_ok = st.share_protection.health_check().is_ok();
        let audit_ok = st.db.verify_audit_chain().is_ok();
        let healthy = hsm_ok && audit_ok;
        (
            if healthy {
                StatusCode::OK
            } else {
                StatusCode::SERVICE_UNAVAILABLE
            },
            Json(serde_json::json!({
                "status": if healthy { "ok" } else { "degraded" },
                "role": "dkls23-peer",
                "partyIndex": st.party_index,
                "checks": {
                    "shareProtection": if hsm_ok { "ok" } else { "unavailable" },
                    "auditIntegrity": if audit_ok { "ok" } else { "failed" },
                }
            })),
        )
    }

    fn parse_bounded_utf8(body: &Bytes) -> Result<&str, (StatusCode, Json<serde_json::Value>)> {
        if body.len() > MAX_PEER_MESSAGE_BYTES {
            return Err((
                StatusCode::PAYLOAD_TOO_LARGE,
                Json(serde_json::json!({ "error": "PAYLOAD_TOO_LARGE" })),
            ));
        }
        std::str::from_utf8(body).map_err(|_| {
            (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": "INVALID_UTF8" })),
            )
        })
    }

    fn json_err(code: StatusCode, msg: String) -> (StatusCode, Json<serde_json::Value>) {
        (code, Json(serde_json::json!({ "error": msg })))
    }

    macro_rules! peer_post_handler {
        ($fn_name:ident, $req_ty:ty, $resp_ty:ty, $session_field:ident, $handler:ident) => {
            async fn $fn_name(
                State(st): State<Arc<PeerDaemonState>>,
                cert_ext: Option<Extension<VerifiedClientCert>>,
                headers: HeaderMap,
                body: Bytes,
            ) -> Result<Json<$resp_ty>, (StatusCode, Json<serde_json::Value>)> {
                let raw = parse_bounded_utf8(&body)?;
                let req: $req_ty = serde_json::from_str(raw)
                    .map_err(|e| json_err(StatusCode::BAD_REQUEST, format!("BAD_JSON:{e}")))?;
                let cert_ref = cert_ext.as_ref().map(|e| &e.0);
                verify_gateway_caller(&st, cert_ref, &headers, &req.$session_field, raw)
                    .map_err(|(c, m)| json_err(c, m))?;
                st.$handler(req)
                    .map(Json)
                    .map_err(|e| json_err(StatusCode::UNPROCESSABLE_ENTITY, e))
            }
        };
    }

    peer_post_handler!(
        round1,
        PeerRound1Request,
        PeerRound1Response,
        session_key,
        handle_round1
    );
    peer_post_handler!(
        round2,
        PeerRound2Request,
        PeerRound2Response,
        session_key,
        handle_round2
    );
    peer_post_handler!(
        round3,
        PeerRound3Request,
        PeerRound3Response,
        session_key,
        handle_round3
    );
    peer_post_handler!(
        round4,
        PeerRound4Request,
        PeerRound4Response,
        session_key,
        handle_round4
    );
    peer_post_handler!(
        dkg1,
        DkgPhase1Request,
        DkgPhase1Response,
        ceremony_id,
        handle_dkg_phase1
    );
    peer_post_handler!(
        dkg2,
        DkgPhase2Request,
        DkgPhase2Response,
        ceremony_id,
        handle_dkg_phase2
    );
    peer_post_handler!(
        dkg3,
        DkgPhase3Request,
        DkgPhase3Response,
        ceremony_id,
        handle_dkg_phase3
    );
    peer_post_handler!(
        dkg4,
        DkgPhase4Request,
        DistributedCeremonyPublicResult,
        ceremony_id,
        handle_dkg_phase4
    );
    peer_post_handler!(
        ref1,
        RefreshPhase1Request,
        DkgPhase1Response,
        ceremony_id,
        handle_refresh_phase1
    );
    peer_post_handler!(
        ref2,
        RefreshPhase2Request,
        RefreshPhase2Response,
        ceremony_id,
        handle_refresh_phase2
    );
    peer_post_handler!(
        ref3,
        RefreshPhase3Request,
        RefreshPhase3Response,
        ceremony_id,
        handle_refresh_phase3
    );
    peer_post_handler!(
        ref4,
        RefreshPhase4Request,
        DistributedCeremonyPublicResult,
        ceremony_id,
        handle_refresh_phase4
    );
    peer_post_handler!(
        rep_term,
        RepairTermRequest,
        RepairTermResponse,
        ceremony_id,
        handle_repair_term
    );
    peer_post_handler!(
        rep_asm,
        RepairAssembleRequest,
        RepairAssembleResponse,
        ceremony_id,
        handle_repair_assemble
    );
    peer_post_handler!(
        pkg_attest,
        AttestPublicPackageRequest,
        AttestPublicPackageResponse,
        ceremony_id,
        handle_attest_public_package
    );
    peer_post_handler!(
        pkg_install,
        InstallPublicPackageRequest,
        InstallPublicPackageResponse,
        ceremony_id,
        handle_install_public_package
    );

    async fn preflight(
        State(st): State<Arc<PeerDaemonState>>,
        cert_ext: Option<Extension<VerifiedClientCert>>,
        headers: HeaderMap,
        body: Bytes,
    ) -> Result<Json<PeerPreflightResponse>, (StatusCode, Json<serde_json::Value>)> {
        let raw = parse_bounded_utf8(&body)?;
        let req: PeerPreflightRequest = serde_json::from_str(raw)
            .map_err(|e| json_err(StatusCode::BAD_REQUEST, format!("BAD_JSON:{e}")))?;
        if req.session_key.trim().is_empty() || req.session_key.len() > 128 {
            return Err(json_err(
                StatusCode::BAD_REQUEST,
                "PREFLIGHT_SESSION_KEY_INVALID".to_string(),
            ));
        }
        let cert_ref = cert_ext.as_ref().map(|e| &e.0);
        verify_gateway_caller(&st, cert_ref, &headers, &req.session_key, raw)
            .map_err(|(c, m)| json_err(c, m))?;
        st.validate_key_share_preflight(&req.key_id).map_err(|_| {
            json_err(
                StatusCode::SERVICE_UNAVAILABLE,
                "PREFLIGHT_KEY_SHARE_NOT_READY".to_string(),
            )
        })?;
        Ok(Json(PeerPreflightResponse {
            party_index: st.party_index,
            status: "ready".to_string(),
        }))
    }

    Router::new()
        .route("/healthz", get(health))
        .route("/peer/preflight", post(preflight))
        .route("/peer/sign/round1", post(round1))
        .route("/peer/sign/round2", post(round2))
        .route("/peer/sign/round3", post(round3))
        .route("/peer/sign/round4", post(round4))
        .route("/peer/dkg/phase1", post(dkg1))
        .route("/peer/dkg/phase2", post(dkg2))
        .route("/peer/dkg/phase3", post(dkg3))
        .route("/peer/dkg/phase4", post(dkg4))
        .route("/peer/refresh/phase1", post(ref1))
        .route("/peer/refresh/phase2", post(ref2))
        .route("/peer/refresh/phase3", post(ref3))
        .route("/peer/refresh/phase4", post(ref4))
        .route("/peer/repair/term", post(rep_term))
        .route("/peer/repair/assemble", post(rep_asm))
        .route("/peer/public-package/attest", post(pkg_attest))
        .route("/peer/public-package/install", post(pkg_install))
        .layer(axum::extract::DefaultBodyLimit::max(MAX_PEER_MESSAGE_BYTES))
        .with_state(state)
}

#[cfg(test)]
mod signing_participant_policy_tests {
    use super::{
        remove_session_after_durable_retirement, signing_session_expired,
        validate_peer_signing_lease_authorization, validate_repair_helper_set,
        validate_repair_term_senders, validate_two_of_three_counterparties,
    };
    use crate::state::DurableState;
    use std::collections::HashMap;

    #[test]
    fn durable_retirement_failure_preserves_secret_bearing_session_until_commit() {
        let db = DurableState::open_in_memory_test_only().unwrap();
        db.record_peer_phase(
            "expired-session",
            1,
            "test-key",
            "test-intent-digest",
            0,
            1,
            "2026-12-29T00:00:00Z",
        )
        .unwrap();
        db.inject_peer_retirement_failure_for_test(true).unwrap();

        let mut sessions = HashMap::from([("expired-session".to_string(), vec![0xA5; 32])]);
        let failed =
            remove_session_after_durable_retirement(&mut sessions, "expired-session", || {
                db.record_peer_phase(
                    "expired-session",
                    1,
                    "test-key",
                    "test-intent-digest",
                    1,
                    -1,
                    "2026-12-29T00:01:00Z",
                )
            });
        let error = failed.unwrap_err();
        assert!(
            error.contains("injected peer retirement failure"),
            "{error}"
        );
        assert_eq!(sessions.get("expired-session").unwrap(), &vec![0xA5; 32]);

        // Remove the SQLite trigger, then prove the same durable transition commits
        // before the secret-bearing in-memory entry is released.
        db.inject_peer_retirement_failure_for_test(false).unwrap();
        remove_session_after_durable_retirement(&mut sessions, "expired-session", || {
            db.record_peer_phase(
                "expired-session",
                1,
                "test-key",
                "test-intent-digest",
                1,
                -1,
                "2026-12-29T00:02:00Z",
            )
        })
        .unwrap();
        assert!(!sessions.contains_key("expired-session"));
        assert_eq!(
            db.record_peer_phase(
                "expired-session",
                1,
                "test-key",
                "test-intent-digest",
                1,
                2,
                "2026-12-29T00:03:00Z",
            )
            .unwrap_err(),
            "CUSTODY_PEER_SESSION_INTERRUPTED_RETIRED"
        );
    }

    #[test]
    fn signing_session_ttl_expires_at_two_minutes_and_handles_clock_regression() {
        assert!(!signing_session_expired(1_000, 120_999));
        assert!(signing_session_expired(1_000, 121_000));
        assert!(!signing_session_expired(121_000, 1_000));
    }

    #[test]
    fn repair_helper_validation_rejects_duplicates_target_and_non_member_local_peer() {
        assert!(validate_repair_helper_set(&[1, 2], 3, 1).is_ok());
        assert!(validate_repair_helper_set(&[1, 1], 3, 1).is_err());
        assert!(validate_repair_helper_set(&[1, 3], 3, 1).is_err());
        assert!(validate_repair_helper_set(&[1, 2], 3, 3).is_err());
        assert!(validate_repair_helper_set(&[0, 2], 3, 2).is_err());
        assert!(validate_repair_helper_set(&[1, 2], 0, 1).is_err());
    }

    #[test]
    fn repair_assemble_validation_rejects_duplicate_target_invalid_and_wrong_counts() {
        assert!(validate_repair_term_senders(&[1, 2], 3, 2, 3).is_ok());
        assert!(validate_repair_term_senders(&[1], 3, 2, 3).is_err());
        assert!(validate_repair_term_senders(&[1, 1], 3, 2, 3).is_err());
        assert!(validate_repair_term_senders(&[0, 2], 3, 2, 3).is_err());
        assert!(validate_repair_term_senders(&[1, 3], 3, 2, 3).is_err());
        assert!(validate_repair_term_senders(&[1, 2], 3, 1, 3).is_ok());
    }

    #[test]
    fn signing_requires_exactly_one_distinct_counterparty_in_three_peer_roster() {
        for (local, remote) in [(1, 2), (1, 3), (2, 1), (2, 3), (3, 1), (3, 2)] {
            let validated = validate_two_of_three_counterparties(local, &[remote])
                .expect("one distinct peer in the 1..=3 roster must be accepted");
            assert_eq!(validated.len(), 1);
        }

        for (local, roster) in [
            (1, vec![]),
            (1, vec![1]),
            (1, vec![0]),
            (1, vec![4]),
            (1, vec![2, 3]),
            (1, vec![2, 2]),
            (0, vec![1]),
            (4, vec![1]),
        ] {
            assert!(
                validate_two_of_three_counterparties(local, &roster).is_err(),
                "must reject local={local}, roster={roster:?}"
            );
        }
    }
    #[test]
    fn production_peer_requires_valid_operation_bound_lease() {
        use crate::transport::PeerSigningLeaseAuthorization;
        let valid = PeerSigningLeaseAuthorization {
            operation_row_id: "00000000-0000-4000-8000-000000000001".into(),
            operation_id: "withdrawal-test-123".into(),
            signing_session_id: "00000000-0000-4000-8000-000000000002".into(),
            lease_id: "00000000-0000-4000-8000-000000000003".into(),
            peer_id: 2,
            task_index: 1,
            policy_epoch: 7,
            intent_digest: "ab".repeat(32),
            expires_at: "2099-01-01T00:00:00Z".into(),
        };
        assert!(validate_peer_signing_lease_authorization(
            None,
            true,
            2,
            "withdrawal-test-123",
            1,
            &valid.intent_digest,
            2_000_000_000_000
        )
        .is_err());
        assert!(validate_peer_signing_lease_authorization(
            Some(&valid),
            true,
            2,
            "withdrawal-test-123",
            1,
            &valid.intent_digest,
            2_000_000_000_000
        )
        .is_ok());
        assert!(validate_peer_signing_lease_authorization(
            Some(&valid),
            true,
            2,
            "other-operation",
            1,
            &valid.intent_digest,
            2_000_000_000_000
        )
        .is_err());
        assert!(validate_peer_signing_lease_authorization(
            Some(&valid),
            true,
            3,
            "withdrawal-test-123",
            1,
            &valid.intent_digest,
            2_000_000_000_000
        )
        .is_err());
        assert!(validate_peer_signing_lease_authorization(
            Some(&valid),
            true,
            2,
            "withdrawal-test-123",
            0,
            &valid.intent_digest,
            2_000_000_000_000
        )
        .is_err());
        assert!(validate_peer_signing_lease_authorization(
            Some(&valid),
            true,
            2,
            "withdrawal-test-123",
            1,
            &"cd".repeat(32),
            2_000_000_000_000
        )
        .is_err());
        let mut expired = valid.clone();
        expired.expires_at = "2000-01-01T00:00:00Z".into();
        assert!(validate_peer_signing_lease_authorization(
            Some(&expired),
            true,
            2,
            "withdrawal-test-123",
            1,
            &valid.intent_digest,
            2_000_000_000_000
        )
        .is_err());
        let mut bad_epoch = valid;
        bad_epoch.policy_epoch = 0;
        assert!(validate_peer_signing_lease_authorization(
            Some(&bad_epoch),
            true,
            2,
            "withdrawal-test-123",
            1,
            &bad_epoch.intent_digest,
            2_000_000_000_000
        )
        .is_err());
    }
}
