use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};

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
use dkls23_core::protocols::{Abort, AbortKind, Parameters, PartyIndex};
use dkls23_secp256k1::{
    compute_btc_address, compute_eth_address, compute_tron_address, Party, PublicKeyPackage,
};
use ed25519_dalek::{SigningKey, VerifyingKey};
use k256::{AffinePoint, ProjectivePoint, Secp256k1};

use zeroize::Zeroize;

use crate::config::{PeerDaemonConfig, TrustedPeerIdentity};
use crate::mpc::{derive_party_for_intent, export_account_extended_pubkey};
use crate::policy::{
    reconstruct_chain_signing_task, verify_signed_policy_authorization,
    verify_signing_intent_policy, ChainSigningTask,
};
use crate::share_store::{party_compressed_pk_hex, seal_party_share, unseal_party_share, ShareKek};
use crate::state::DurableState;

fn encode_dkls23_abort(phase: &str, abort: Abort) -> String {
    let payload = serde_json::json!({
        "phase": phase,
        "abort": abort,
    });
    format!("PEER_DKLS23_ABORT:{payload}")
}

use crate::transport::{
    open_p2p_payload, parse_ed25519_signing_key, parse_ed25519_verifying_key,
    peer_quarantine_digest, seal_p2p_payload, sign_peer_quarantine_ack, verify_caller_rpc_ed25519,
    DistributedCeremonyPublicResult, DkgPhase1Request, DkgPhase1Response, DkgPhase2Request,
    DkgPhase2Response, DkgPhase3Request, DkgPhase3Response, DkgPhase4Request,
    PeerQuarantineAckPayload, PeerQuarantineRequest, PeerRound1Request, PeerRound1Response,
    PeerRound2Request, PeerRound2Response, PeerRound3Request, PeerRound3Response,
    PeerRound4Request, PeerRound4Response, PeerTransport, RefreshPhase1Request,
    RefreshPhase2Request, RefreshPhase2Response, RefreshPhase3Request, RefreshPhase3Response,
    RefreshPhase4Request, RepairAssembleRequest, RepairAssembleResponse, RepairTermRequest,
    RepairTermResponse, VerifiedClientCert, MAX_PEER_MESSAGE_BYTES,
};

fn remove_key_bound_sessions<T, F, Z>(
    sessions: &mut HashMap<String, T>,
    key_id: &str,
    session_key_id: F,
    mut zeroize_before_drop: Z,
) -> usize
where
    F: for<'a> Fn(&'a T) -> &'a str,
    Z: FnMut(&mut T),
{
    let before = sessions.len();
    sessions.retain(|_, session| {
        let remove = session_key_id(session) == key_id;
        if remove {
            zeroize_before_drop(session);
        }
        !remove
    });
    before - sessions.len()
}

impl ActivePeerDkgSession {
    fn zeroize_secrets(&mut self) {
        if let Some(fragment) = self.own_fragment.as_mut() {
            fragment.zeroize();
        }
        self.own_fragment = None;
        // DkgSession implements Drop and explicitly zeroizes all internal
        // polynomial, zero-share, derivation and multiplication state.
        self.dkg.take();
    }
}

impl ActivePeerRefreshSession {
    fn zeroize_secrets(&mut self) {
        self.refresh_sid.zeroize();
        if let Some(fragment) = self.own_fragment.as_mut() {
            fragment.zeroize();
        }
        self.own_fragment = None;
        if let Some(value) = self.correction_value.as_mut() {
            value.zeroize();
        }
        self.correction_value = None;
        if let Some(kept) = self.zero_kept_2to3.as_mut() {
            for value in kept.values_mut() {
                value.seed.zeroize();
                value.salt.zeroize();
            }
            kept.clear();
        }
        self.zero_kept_2to3 = None;
        if let Some(kept) = self.zero_kept_3to4.as_mut() {
            for value in kept.values_mut() {
                value.seed.zeroize();
            }
            kept.clear();
        }
        self.zero_kept_3to4 = None;
        if let Some(kept) = self.mul_kept_3to4.as_mut() {
            for value in kept.values_mut() {
                value.ot_sender.s.zeroize();
                value.ot_receiver.seed.zeroize();
                value.nonce.zeroize();
                value.vec_r.zeroize();
                value.correlation.zeroize();
            }
            kept.clear();
        }
        self.mul_kept_3to4 = None;
        // Party implements Drop and zeroizes its share and OT state.
    }
}

struct ActivePeerSigningSession {
    party: Party,
    data: SignData,
    key_id: String,
    intent_digest: String,
    attestation_id: String,
    task_index: usize,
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
    refresh_sid: Vec<u8>,
    own_fragment: Option<k256::Scalar>,
    correction_value: Option<k256::Scalar>,
    zero_kept_2to3: Option<BTreeMap<PartyIndex, KeepInitZeroSharePhase2to3>>,
    zero_kept_3to4: Option<BTreeMap<PartyIndex, KeepInitZeroSharePhase3to4>>,
    mul_kept_3to4: Option<BTreeMap<PartyIndex, KeepInitMulPhase3to4<Secp256k1>>>,
    created_at_ms: i64,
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
    // A distinct unwrapped DEK is held per custody key. Production providers
    // must supply this map only after authenticated KMS/HSM unwrap at startup.
    share_keks: BTreeMap<String, ShareKek>,
    pub db: Arc<DurableState>,
    sessions: Mutex<HashMap<String, ActivePeerSigningSession>>,
    dkg_sessions: Mutex<HashMap<String, ActivePeerDkgSession>>,
    refresh_sessions: Mutex<HashMap<String, ActivePeerRefreshSession>>,
    // A peer-wide operation gate ensures a quarantine acknowledgement is not
    // emitted while any signing/ceremony/repair handler is still in flight.
    operation_gate: RwLock<()>,
}

impl PeerDaemonState {
    /// Test/development constructor. It deliberately reuses one local test DEK
    /// for configured keys; production must use new_with_share_keks with
    /// independently provisioned, peer/key-scoped DEKs from a real KMS/HSM.
    pub fn new(
        config: &PeerDaemonConfig,
        kek: ShareKek,
        db: Arc<DurableState>,
    ) -> Result<Self, String> {
        let share_keks = config
            .allowed_key_ids
            .iter()
            .map(|key_id| (key_id.clone(), kek.clone()))
            .collect();
        Self::new_with_share_keks(config, share_keks, db)
    }

    /// Constructs peer state with one validated unwrapped DEK per allowed key.
    /// Missing, extra, or empty key scopes fail closed.
    pub fn new_with_share_keks(
        config: &PeerDaemonConfig,
        share_keks: BTreeMap<String, ShareKek>,
        db: Arc<DurableState>,
    ) -> Result<Self, String> {
        let allowed: std::collections::BTreeSet<&str> =
            config.allowed_key_ids.iter().map(String::as_str).collect();
        let supplied: std::collections::BTreeSet<&str> =
            share_keks.keys().map(String::as_str).collect();
        if allowed.is_empty() || allowed != supplied {
            return Err("CUSTODY_PEER_SHARE_KEK_SCOPE_MISMATCH".to_string());
        }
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
            share_keks,
            db,
            sessions: Mutex::new(HashMap::new()),
            dkg_sessions: Mutex::new(HashMap::new()),
            refresh_sessions: Mutex::new(HashMap::new()),
            operation_gate: RwLock::new(()),
        })
    }

    fn share_kek_for(&self, key_id: &str) -> Result<&ShareKek, String> {
        self.share_keks
            .get(key_id)
            .ok_or_else(|| "CUSTODY_PEER_SHARE_KEK_KEY_SCOPE_MISSING".to_string())
    }

    pub fn share_file_path(&self, key_id: &str) -> PathBuf {
        self.share_dir.join(format!(
            "{}.party{}.sealed.json",
            key_id.trim(),
            self.party_index
        ))
    }

    fn peer_identity(&self, party_idx: u8) -> Result<&TrustedPeerIdentity, String> {
        self.peer_directory
            .get(&party_idx)
            .ok_or_else(|| format!("PEER_DIRECTORY_MISSING_{party_idx}"))
    }

    fn ensure_key_not_quarantined(&self, key_id: &str) -> Result<(), String> {
        if self.db.is_key_quarantined(key_id)? {
            return Err("CUSTODY_PEER_KEY_QUARANTINED".to_string());
        }
        Ok(())
    }

    // ========================================================
    // Distributed Signing Rounds (Per-Peer Independent Verification)
    // ========================================================

    pub fn handle_round1(&self, req: PeerRound1Request) -> Result<PeerRound1Response, String> {
        let _operation_guard = self
            .operation_gate
            .read()
            .map_err(|_| "PEER_OPERATION_GATE_POISONED".to_string())?;
        let now_ms = chrono::Utc::now().timestamp_millis();
        let now_iso = chrono::Utc::now().to_rfc3339();
        let key_id = req.key_id.trim();
        if !self.allowed_key_ids.iter().any(|k| k == key_id) {
            return Err("PEER_KEY_ID_UNAUTHORIZED".to_string());
        }
        self.ensure_key_not_quarantined(key_id)?;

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
        self.db.reserve_peer_attestation_task(
            &attestation_id,
            &verified_digest,
            req.total_tasks,
            req.task_index,
            &now_iso,
        )?;

        let share_path = self.share_file_path(key_id);
        let root_party = unseal_party_share(
            &share_path,
            self.party_index,
            key_id,
            self.share_kek_for(key_id)?,
        )?;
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

        let counterparties: Vec<PartyIndex> = req
            .counterparties
            .iter()
            .map(|&idx| PartyIndex::new(idx).map_err(|e| e.to_string()))
            .collect::<Result<Vec<_>, _>>()?;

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
            .map_err(|e| encode_dkls23_abort("SIGN_PHASE1", e))?;
        let derived_pk_hex = party_compressed_pk_hex(&effective_party);

        let mut map = self
            .sessions
            .lock()
            .map_err(|_| "PEER_SESSION_MUTEX_POISONED".to_string())?;
        map.retain(|_, s| now_ms - s.created_at_ms < 120_000);
        if map.contains_key(&req.session_key) {
            return Err("PEER_SESSION_ALREADY_ACTIVE".to_string());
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
        let _operation_guard = self
            .operation_gate
            .read()
            .map_err(|_| "PEER_OPERATION_GATE_POISONED".to_string())?;
        let now_iso = chrono::Utc::now().to_rfc3339();
        let mut map = self
            .sessions
            .lock()
            .map_err(|_| "PEER_SESSION_MUTEX_POISONED".to_string())?;
        let sess = map
            .get_mut(&req.session_key)
            .ok_or_else(|| "PEER_SESSION_NOT_FOUND".to_string())?;
        if self.db.is_key_quarantined(&sess.key_id)? {
            return Err("CUSTODY_PEER_KEY_QUARANTINED".to_string());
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
            .map_err(|e| encode_dkls23_abort("SIGN_PHASE2", e))?;
        sess.unique_2to3 = Some(u2);
        sess.keep_2to3 = Some(k2);

        Ok(PeerRound2Response {
            party_index: self.party_index,
            transmit_2to3: tx2,
        })
    }

    pub fn handle_round3(&self, req: PeerRound3Request) -> Result<PeerRound3Response, String> {
        let _operation_guard = self
            .operation_gate
            .read()
            .map_err(|_| "PEER_OPERATION_GATE_POISONED".to_string())?;
        let now_iso = chrono::Utc::now().to_rfc3339();
        let mut map = self
            .sessions
            .lock()
            .map_err(|_| "PEER_SESSION_MUTEX_POISONED".to_string())?;
        let sess = map
            .get_mut(&req.session_key)
            .ok_or_else(|| "PEER_SESSION_NOT_FOUND".to_string())?;
        if self.db.is_key_quarantined(&sess.key_id)? {
            return Err("CUSTODY_PEER_KEY_QUARANTINED".to_string());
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
            .map_err(|e| encode_dkls23_abort("SIGN_PHASE3", e))?;
        sess.x_coord_hex = Some(x_coord_hex.clone());

        Ok(PeerRound3Response {
            party_index: self.party_index,
            x_coord_hex,
            broadcast_3to4,
        })
    }

    pub fn handle_round4(&self, req: PeerRound4Request) -> Result<PeerRound4Response, String> {
        let _operation_guard = self
            .operation_gate
            .read()
            .map_err(|_| "PEER_OPERATION_GATE_POISONED".to_string())?;
        let now_iso = chrono::Utc::now().to_rfc3339();
        let mut map = self
            .sessions
            .lock()
            .map_err(|_| "PEER_SESSION_MUTEX_POISONED".to_string())?;
        let sess = map
            .remove(&req.session_key)
            .ok_or_else(|| "PEER_SESSION_NOT_FOUND".to_string())?;
        if self.db.is_key_quarantined(&sess.key_id)? {
            return Err("CUSTODY_PEER_KEY_QUARANTINED".to_string());
        }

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
            .map_err(|e| encode_dkls23_abort("SIGN_PHASE4", e))?;

        self.db
            .mark_peer_attestation_task_completed(&sess.attestation_id, sess.task_index)?;

        Ok(PeerRound4Response {
            party_index: self.party_index,
            r_hex: x_coord.to_string(),
            s_hex,
            recovery_id: rec_id,
        })
    }

    // ========================================================
    // Distributed DKG Ceremony (Zero Multi-Share Process Exposure)
    // ========================================================

    pub fn handle_dkg_phase1(&self, req: DkgPhase1Request) -> Result<DkgPhase1Response, String> {
        let _operation_guard = self
            .operation_gate
            .read()
            .map_err(|_| "PEER_OPERATION_GATE_POISONED".to_string())?;
        let now_ms = chrono::Utc::now().timestamp_millis();
        let now_iso = chrono::Utc::now().to_rfc3339();
        let key_id = req.key_id.trim();
        if !self.allowed_key_ids.iter().any(|k| k == key_id) {
            return Err("PEER_DKG_KEY_ID_UNAUTHORIZED".to_string());
        }
        self.ensure_key_not_quarantined(key_id)?;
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

        self.db.record_peer_ceremony_phase(
            &req.ceremony_id,
            "DKG",
            self.party_index,
            key_id,
            0,
            1,
            &now_iso,
        )?;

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
        let _operation_guard = self
            .operation_gate
            .read()
            .map_err(|_| "PEER_OPERATION_GATE_POISONED".to_string())?;
        let now_iso = chrono::Utc::now().to_rfc3339();
        let mut map = self
            .dkg_sessions
            .lock()
            .map_err(|_| "PEER_DKG_MUTEX_POISONED".to_string())?;
        let sess = map
            .get_mut(&req.ceremony_id)
            .ok_or_else(|| "PEER_DKG_SESSION_NOT_FOUND".to_string())?;
        if self.db.is_key_quarantined(&sess.key_id)? {
            return Err("CUSTODY_PEER_KEY_QUARANTINED".to_string());
        }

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
            .map_err(|e| encode_dkls23_abort("DKG_PHASE2", e))?;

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
        let _operation_guard = self
            .operation_gate
            .read()
            .map_err(|_| "PEER_OPERATION_GATE_POISONED".to_string())?;
        let now_iso = chrono::Utc::now().to_rfc3339();
        let mut map = self
            .dkg_sessions
            .lock()
            .map_err(|_| "PEER_DKG_MUTEX_POISONED".to_string())?;
        let sess = map
            .get_mut(&req.ceremony_id)
            .ok_or_else(|| "PEER_DKG_SESSION_NOT_FOUND".to_string())?;
        if self.db.is_key_quarantined(&sess.key_id)? {
            return Err("CUSTODY_PEER_KEY_QUARANTINED".to_string());
        }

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
            .map_err(|e| encode_dkls23_abort("DKG_PHASE3", e))?;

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
        let _operation_guard = self
            .operation_gate
            .read()
            .map_err(|_| "PEER_OPERATION_GATE_POISONED".to_string())?;
        let now_iso = chrono::Utc::now().to_rfc3339();
        let mut map = self
            .dkg_sessions
            .lock()
            .map_err(|_| "PEER_DKG_MUTEX_POISONED".to_string())?;
        let mut sess = map
            .remove(&req.ceremony_id)
            .ok_or_else(|| "PEER_DKG_SESSION_NOT_FOUND".to_string())?;
        if self.db.is_key_quarantined(&sess.key_id)? {
            return Err("CUSTODY_PEER_KEY_QUARANTINED".to_string());
        }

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
            .map_err(|e| encode_dkls23_abort("DKG_PHASE4", e))?;

        seal_party_share(
            &sess.key_id,
            &party,
            self.share_kek_for(&sess.key_id)?,
            &self.share_file_path(&sess.key_id),
        )?;

        Ok(DistributedCeremonyPublicResult {
            party_index: self.party_index,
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
        let _operation_guard = self
            .operation_gate
            .read()
            .map_err(|_| "PEER_OPERATION_GATE_POISONED".to_string())?;
        let now_ms = chrono::Utc::now().timestamp_millis();
        let now_iso = chrono::Utc::now().to_rfc3339();
        let key_id = req.key_id.trim();
        if !self.allowed_key_ids.iter().any(|k| k == key_id) {
            return Err("PEER_REFRESH_KEY_ID_UNAUTHORIZED".to_string());
        }
        self.ensure_key_not_quarantined(key_id)?;
        let refresh_sid = hex::decode(req.refresh_sid_hex.trim())
            .map_err(|_| "PEER_REFRESH_SID_INVALID".to_string())?;
        if refresh_sid.len() != 32 {
            return Err("PEER_REFRESH_SID_MUST_BE_32_BYTES".to_string());
        }

        let party = unseal_party_share(
            &self.share_file_path(key_id),
            self.party_index,
            key_id,
            self.share_kek_for(key_id)?,
        )?;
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
        let _operation_guard = self
            .operation_gate
            .read()
            .map_err(|_| "PEER_OPERATION_GATE_POISONED".to_string())?;
        let now_iso = chrono::Utc::now().to_rfc3339();
        let mut map = self
            .refresh_sessions
            .lock()
            .map_err(|_| "PEER_REFRESH_MUTEX_POISONED".to_string())?;
        let sess = map
            .get_mut(&req.ceremony_id)
            .ok_or_else(|| "PEER_REFRESH_SESSION_NOT_FOUND".to_string())?;
        if self.db.is_key_quarantined(&sess.key_id)? {
            return Err("CUSTODY_PEER_KEY_QUARANTINED".to_string());
        }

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
        let _operation_guard = self
            .operation_gate
            .read()
            .map_err(|_| "PEER_OPERATION_GATE_POISONED".to_string())?;
        let now_iso = chrono::Utc::now().to_rfc3339();
        let mut map = self
            .refresh_sessions
            .lock()
            .map_err(|_| "PEER_REFRESH_MUTEX_POISONED".to_string())?;
        let sess = map
            .get_mut(&req.ceremony_id)
            .ok_or_else(|| "PEER_REFRESH_SESSION_NOT_FOUND".to_string())?;
        if self.db.is_key_quarantined(&sess.key_id)? {
            return Err("CUSTODY_PEER_KEY_QUARANTINED".to_string());
        }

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
        let _operation_guard = self
            .operation_gate
            .read()
            .map_err(|_| "PEER_OPERATION_GATE_POISONED".to_string())?;
        let now_iso = chrono::Utc::now().to_rfc3339();
        let mut map = self
            .refresh_sessions
            .lock()
            .map_err(|_| "PEER_REFRESH_MUTEX_POISONED".to_string())?;
        let mut sess = map
            .remove(&req.ceremony_id)
            .ok_or_else(|| "PEER_REFRESH_SESSION_NOT_FOUND".to_string())?;
        if self.db.is_key_quarantined(&sess.key_id)? {
            return Err("CUSTODY_PEER_KEY_QUARANTINED".to_string());
        }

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
            .map_err(|e| encode_dkls23_abort("REFRESH_PHASE4", e))?;

        seal_party_share(
            &sess.key_id,
            &new_party,
            self.share_kek_for(&sess.key_id)?,
            &self.share_file_path(&sess.key_id),
        )?;

        let my_verifying_share: AffinePoint =
            (ProjectivePoint::GENERATOR * new_party.poly_point).to_affine();
        let mut partial_shares = BTreeMap::new();
        partial_shares.insert(new_party.party_index, my_verifying_share);
        let partial_pkg =
            PublicKeyPackage::new(new_party.pk, partial_shares, new_party.parameters.clone());

        Ok(DistributedCeremonyPublicResult {
            party_index: self.party_index,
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
        let _operation_guard = self
            .operation_gate
            .read()
            .map_err(|_| "PEER_OPERATION_GATE_POISONED".to_string())?;
        let now_iso = chrono::Utc::now().to_rfc3339();
        let key_id = req.key_id.trim();
        if !self.allowed_key_ids.iter().any(|k| k == key_id) {
            return Err("PEER_REPAIR_KEY_ID_UNAUTHORIZED".to_string());
        }
        self.ensure_key_not_quarantined(key_id)?;
        let repair_id = hex::decode(req.repair_id_hex.trim())
            .map_err(|_| "PEER_REPAIR_ID_INVALID".to_string())?;
        let target = PartyIndex::new(req.target_party).map_err(|e| e.to_string())?;
        let helpers: Vec<PartyIndex> = req
            .helpers
            .iter()
            .map(|&h| PartyIndex::new(h).map_err(|e| e.to_string()))
            .collect::<Result<Vec<_>, _>>()?;

        self.db.record_peer_ceremony_phase(
            &format!("{}:term:{}", req.ceremony_id, self.party_index),
            "REPAIR_TERM",
            self.party_index,
            key_id,
            0,
            4,
            &now_iso,
        )?;

        let party = unseal_party_share(
            &self.share_file_path(key_id),
            self.party_index,
            key_id,
            self.share_kek_for(key_id)?,
        )?;
        let term = party
            .repair_term(&helpers, target, &repair_id)
            .map_err(|e| format!("PEER_DKLS23_REPAIR_ERROR:REPAIR_TERM:{e}"))?;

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
        })
    }

    pub fn handle_repair_assemble(
        &self,
        req: RepairAssembleRequest,
    ) -> Result<RepairAssembleResponse, String> {
        let _operation_guard = self
            .operation_gate
            .read()
            .map_err(|_| "PEER_OPERATION_GATE_POISONED".to_string())?;
        let now_iso = chrono::Utc::now().to_rfc3339();
        let key_id = req.key_id.trim();
        if !self.allowed_key_ids.iter().any(|k| k == key_id) {
            return Err("PEER_REPAIR_KEY_ID_UNAUTHORIZED".to_string());
        }
        self.ensure_key_not_quarantined(key_id)?;
        let target = PartyIndex::new(self.party_index).map_err(|e| e.to_string())?;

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
        .map_err(|e| format!("PEER_DKLS23_REPAIR_ERROR:REPAIR_ASSEMBLE:{e}"))?;

        seal_party_share(
            key_id,
            &hollow,
            self.share_kek_for(key_id)?,
            &self.share_file_path(key_id),
        )?;

        Ok(RepairAssembleResponse {
            party_index: self.party_index,
            pk_hex: party_compressed_pk_hex(&hollow),
            assembled_hollow_share: true,
        })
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
        caller_role,
        state.party_index,
        ts,
        nonce,
        session_key,
        raw_body,
        sig_hex,
        now_sec,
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

fn peer_roster_contains(state: &PeerDaemonState, party_index: u8) -> bool {
    party_index == state.party_index || state.peer_directory.contains_key(&party_index)
}

pub fn build_peer_router(state: Arc<PeerDaemonState>) -> Router {
    async fn quarantine(
        State(st): State<Arc<PeerDaemonState>>,
        cert_ext: Option<Extension<VerifiedClientCert>>,
        headers: HeaderMap,
        body: Bytes,
    ) -> Result<
        Json<crate::transport::PeerQuarantineAckEnvelope>,
        (StatusCode, Json<serde_json::Value>),
    > {
        let raw = parse_bounded_utf8(&body)?;
        let req: PeerQuarantineRequest = serde_json::from_str(raw).map_err(|e| {
            (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({"error": format!("BAD_QUARANTINE_JSON:{e}")})),
            )
        })?;
        let cert_ref = cert_ext.as_ref().map(|e| &e.0);
        verify_gateway_caller(&st, cert_ref, &headers, &req.session_key, raw)
            .map_err(|(code, message)| (code, Json(serde_json::json!({"error": message}))))?;
        let request_nonce = headers
            .get("X-Wayones-Caller-Nonce")
            .and_then(|value| value.to_str().ok())
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .ok_or_else(|| {
                (
                    StatusCode::UNAUTHORIZED,
                    Json(serde_json::json!({"error":"PEER_QUARANTINE_REQUEST_NONCE_MISSING"})),
                )
            })?
            .to_string();

        let key_id = req.key_id.trim();
        if !st.allowed_key_ids.iter().any(|allowed| allowed == key_id) {
            return Err((
                StatusCode::FORBIDDEN,
                Json(serde_json::json!({"error":"PEER_KEY_ID_UNAUTHORIZED"})),
            ));
        }
        if req.incident_id.trim().is_empty()
            || req.incident_id.len() > 128
            || req.phase.trim().is_empty()
            || req.phase.len() > 64
            || req.session_key.trim().is_empty()
            || req.session_key.len() > 256
        {
            return Err((
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({"error":"CUSTODY_PEER_QUARANTINE_INPUT_INVALID"})),
            ));
        }

        let (reporter_party_index, banned_party_index) = match &req.abort.kind {
            AbortKind::BanCounterparty(counterparty) => {
                (req.abort.index.as_u8(), counterparty.as_u8())
            }
            AbortKind::Recoverable => {
                return Err((
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({"error":"CUSTODY_PEER_QUARANTINE_REQUIRES_BAN_ABORT"})),
                ));
            }
        };
        if reporter_party_index == banned_party_index
            || !peer_roster_contains(&st, reporter_party_index)
            || !peer_roster_contains(&st, banned_party_index)
        {
            return Err((
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({"error":"CUSTODY_PEER_QUARANTINE_PARTY_OUTSIDE_ROSTER"})),
            ));
        }

        let abort_json = serde_json::to_string(&req.abort)
            .map_err(|e| (StatusCode::BAD_REQUEST, Json(serde_json::json!({"error": format!("CUSTODY_PEER_QUARANTINE_ABORT_SERIALIZE_FAILED:{e}")}))))?;
        let expected_digest = peer_quarantine_digest(&req).map_err(|e| {
            (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({"error": e})),
            )
        })?;
        if req.incident_digest.trim().to_ascii_lowercase() != expected_digest {
            return Err((
                StatusCode::UNAUTHORIZED,
                Json(serde_json::json!({"error":"CUSTODY_PEER_QUARANTINE_DIGEST_MISMATCH"})),
            ));
        }

        // Wait for all already-running protocol handlers to finish before
        // committing/acknowledging quarantine. New handlers are blocked while
        // the writer guard is held.
        let _quarantine_guard = st.operation_gate.write().map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({"error":"PEER_OPERATION_GATE_POISONED"})),
            )
        })?;

        // Acquire every session map before committing the durable quarantine.
        // If any mutex is poisoned, fail without acknowledging or changing DB
        // state. The writer gate prevents protocol handlers from racing these
        // removals.
        let mut signing_sessions = st.sessions.lock().map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({"error":"PEER_SIGNING_SESSION_MAP_POISONED"})),
            )
        })?;
        let mut dkg_sessions = st.dkg_sessions.lock().map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({"error":"PEER_DKG_SESSION_MAP_POISONED"})),
            )
        })?;
        let mut refresh_sessions = st.refresh_sessions.lock().map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({"error":"PEER_REFRESH_SESSION_MAP_POISONED"})),
            )
        })?;

        st.db
            .record_peer_quarantine(
                req.incident_id.trim(),
                key_id,
                banned_party_index,
                reporter_party_index,
                req.phase.trim(),
                &expected_digest,
                &abort_json,
                &chrono::Utc::now().to_rfc3339(),
            )
            .map_err(|e| (StatusCode::CONFLICT, Json(serde_json::json!({"error":e}))))?;

        // Dropping these protocol objects retires their in-memory cryptographic
        // state. Keep sessions for unrelated keys intact.
        remove_key_bound_sessions(
            &mut signing_sessions,
            key_id,
            |session| &session.key_id,
            |_| {}, // DKLs23 Party, SignData and all kept signing states zeroize on drop.
        );
        remove_key_bound_sessions(
            &mut dkg_sessions,
            key_id,
            |session| &session.key_id,
            ActivePeerDkgSession::zeroize_secrets,
        );
        remove_key_bound_sessions(
            &mut refresh_sessions,
            key_id,
            |session| &session.key_id,
            ActivePeerRefreshSession::zeroize_secrets,
        );

        let ack_payload = PeerQuarantineAckPayload {
            protocol: "wayones-peer-quarantine-ack-v1".to_string(),
            incident_id: req.incident_id.trim().to_string(),
            key_id: key_id.to_string(),
            incident_digest: expected_digest,
            party_index: st.party_index,
            locked: true,
            request_nonce,
            session_key: req.session_key.clone(),
            issued_at: chrono::Utc::now().timestamp(),
        };
        let envelope = sign_peer_quarantine_ack(&st.peer_ed25519_signing_key, ack_payload)
            .map_err(|error| (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({"error":format!("PEER_QUARANTINE_ACK_SIGN_FAILED:{error}")})),
            ))?;
        Ok(Json(envelope))
    }

    async fn health(State(st): State<Arc<PeerDaemonState>>) -> Json<serde_json::Value> {
        Json(serde_json::json!({
            "status": "ok",
            "role": "dkls23-peer",
            "partyIndex": st.party_index,
        }))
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
        if let Some(payload) = msg.strip_prefix("PEER_DKLS23_ABORT:") {
            if let Ok(details) = serde_json::from_str::<serde_json::Value>(payload) {
                return (
                    code,
                    Json(serde_json::json!({ "error": "DKLS23_ABORT", "details": details })),
                );
            }
        }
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

    Router::new()
        .route("/healthz", get(health))
        .route("/peer/quarantine", post(quarantine))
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
        .layer(axum::extract::DefaultBodyLimit::max(MAX_PEER_MESSAGE_BYTES))
        .with_state(state)
}

#[cfg(test)]
mod dkls23_abort_transport_tests {
    use super::{encode_dkls23_abort, Abort, PartyIndex};
    use dkls23_core::protocols::{AbortKind, AbortReason};

    #[test]
    fn ban_counterparty_abort_round_trips_without_losing_peer_index() {
        let local = PartyIndex::new(1).expect("valid local party");
        let counterparty = PartyIndex::new(2).expect("valid counterparty");
        let abort = Abort::ban(
            local,
            counterparty,
            AbortReason::OtConsistencyCheckFailed { counterparty },
        );

        let encoded = encode_dkls23_abort("SIGN_PHASE2", abort.clone());
        let payload = encoded
            .strip_prefix("PEER_DKLS23_ABORT:")
            .expect("typed abort prefix");
        let value: serde_json::Value = serde_json::from_str(payload).expect("valid abort JSON");
        assert_eq!(value["phase"], "SIGN_PHASE2");

        let decoded: Abort =
            serde_json::from_value(value["abort"].clone()).expect("typed abort must deserialize");
        assert_eq!(decoded, abort);
        assert!(matches!(
            decoded.kind,
            AbortKind::BanCounterparty(index) if index == counterparty
        ));
    }
}

#[cfg(test)]
mod quarantine_session_cleanup_tests {
    use super::remove_key_bound_sessions;
    use std::collections::HashMap;
    use zeroize::Zeroize;

    struct FakeSession {
        key_id: String,
        secret_marker: Vec<u8>,
    }

    #[test]
    fn quarantine_cleanup_removes_only_sessions_for_the_locked_key() {
        let mut sessions = HashMap::from([
            (
                "sign-1".to_string(),
                FakeSession {
                    key_id: "key-a".to_string(),
                    secret_marker: vec![1],
                },
            ),
            (
                "dkg-1".to_string(),
                FakeSession {
                    key_id: "key-a".to_string(),
                    secret_marker: vec![2],
                },
            ),
            (
                "refresh-1".to_string(),
                FakeSession {
                    key_id: "key-b".to_string(),
                    secret_marker: vec![3],
                },
            ),
        ]);

        let removed = remove_key_bound_sessions(
            &mut sessions,
            "key-a",
            |session| &session.key_id,
            |session| session.secret_marker.zeroize(),
        );

        assert_eq!(removed, 2);
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions.get("refresh-1").unwrap().key_id, "key-b");
        assert_eq!(sessions.get("refresh-1").unwrap().secret_marker, vec![3]);
    }
}
