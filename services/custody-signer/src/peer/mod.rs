use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{get, post};
use axum::{Json, Router};
use dkls23_core::protocols::signing::{
    KeepPhase1to2, KeepPhase2to3, SignData, UniqueKeep1to2, UniqueKeep2to3,
};
use dkls23_core::protocols::PartyIndex;
use dkls23_secp256k1::Party;
use k256::Secp256k1;

use crate::config::PeerDaemonConfig;
use crate::mpc::derive_party_for_intent;
use crate::policy::{reconstruct_chain_signing_task, verify_signing_intent_policy, ChainSigningTask};
use crate::share_store::{party_compressed_pk_hex, unseal_party_share, ShareKek};
use crate::state::DurableState;
use crate::transport::{
    verify_peer_rpc_hmac, PeerRound1Request, PeerRound1Response, PeerRound2Request,
    PeerRound2Response, PeerRound3Request, PeerRound3Response, PeerRound4Request,
    PeerRound4Response, PeerTransport, MAX_PEER_MESSAGE_BYTES,
};

struct ActivePeerSigningSession {
    party: Party,
    data: SignData,
    key_id: String,
    intent_digest: String,
    unique_1to2: Option<UniqueKeep1to2<Secp256k1>>,
    keep_1to2: Option<BTreeMap<PartyIndex, KeepPhase1to2<Secp256k1>>>,
    unique_2to3: Option<UniqueKeep2to3<Secp256k1>>,
    keep_2to3: Option<BTreeMap<PartyIndex, KeepPhase2to3<Secp256k1>>>,
    x_coord_hex: Option<String>,
    created_at_ms: i64,
}

pub struct PeerDaemonState {
    pub party_index: u8,
    pub share_dir: PathBuf,
    pub allowed_key_ids: Vec<String>,
    pub peer_auth_secret: String,
    pub kek: ShareKek,
    pub db: Arc<DurableState>,
    sessions: Mutex<HashMap<String, ActivePeerSigningSession>>,
}

impl PeerDaemonState {
    pub fn new(config: &PeerDaemonConfig, kek: ShareKek, db: Arc<DurableState>) -> Self {
        Self {
            party_index: config.party_index,
            share_dir: config.share_dir.clone(),
            allowed_key_ids: config.allowed_key_ids.clone(),
            peer_auth_secret: config.peer_auth_secret.value.clone(),
            kek,
            db,
            sessions: Mutex::new(HashMap::new()),
        }
    }

    pub fn share_file_path(&self, key_id: &str) -> PathBuf {
        self.share_dir
            .join(format!("{}.party{}.sealed.json", key_id.trim(), self.party_index))
    }

    fn prune_stale_sessions(map: &mut HashMap<String, ActivePeerSigningSession>, now_ms: i64) {
        map.retain(|_, s| now_ms - s.created_at_ms < 120_000);
    }

    pub fn handle_round1(&self, req: PeerRound1Request) -> Result<PeerRound1Response, String> {
        let now_ms = chrono::Utc::now().timestamp_millis();
        let now_iso = chrono::Utc::now().to_rfc3339();
        let key_id = req.key_id.trim();
        if !self.allowed_key_ids.iter().any(|k| k == key_id) {
            return Err("PEER_KEY_ID_UNAUTHORIZED".to_string());
        }

        // Independent policy verification by this peer (defends against compromised gateway).
        let verified_digest =
            verify_signing_intent_policy(&req.intent, Some(&req.intent_digest), now_ms)?;

        let share_path = self.share_file_path(key_id);
        let root_party = unseal_party_share(&share_path, self.party_index, key_id, &self.kek)?;
        let effective_party = derive_party_for_intent(&root_party, &req.intent)?;

        // Reconstruct exact chain transaction hash locally from the canonical intent!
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
            .map_err(|e| format!("PEER_SIGN_PHASE1_ABORT:{e:?}"))?;
        let derived_pk_hex = party_compressed_pk_hex(&effective_party);

        let mut map = self
            .sessions
            .lock()
            .map_err(|_| "PEER_SESSION_MUTEX_POISONED".to_string())?;
        Self::prune_stale_sessions(&mut map, now_ms);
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
        let now_iso = chrono::Utc::now().to_rfc3339();
        let mut map = self
            .sessions
            .lock()
            .map_err(|_| "PEER_SESSION_MUTEX_POISONED".to_string())?;
        let sess = map
            .get_mut(&req.session_key)
            .ok_or_else(|| "PEER_SESSION_NOT_FOUND".to_string())?;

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
        let now_iso = chrono::Utc::now().to_rfc3339();
        let mut map = self
            .sessions
            .lock()
            .map_err(|_| "PEER_SESSION_MUTEX_POISONED".to_string())?;
        let sess = map
            .get_mut(&req.session_key)
            .ok_or_else(|| "PEER_SESSION_NOT_FOUND".to_string())?;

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
        let now_iso = chrono::Utc::now().to_rfc3339();
        let mut map = self
            .sessions
            .lock()
            .map_err(|_| "PEER_SESSION_MUTEX_POISONED".to_string())?;
        let sess = map
            .remove(&req.session_key)
            .ok_or_else(|| "PEER_SESSION_NOT_FOUND".to_string())?;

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

        Ok(PeerRound4Response {
            party_index: self.party_index,
            r_hex: x_coord.to_string(),
            s_hex,
            recovery_id: rec_id,
        })
    }
}

/// In-process PeerTransport backed by independent `Arc<PeerDaemonState>` instances (each with its own
/// sealed share store, KEK, and SQLite replay DB) for deterministic adversarial/multi-peer unit tests.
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
}

fn verify_peer_headers(
    state: &PeerDaemonState,
    headers: &HeaderMap,
    session_key: &str,
    raw_body: &str,
) -> Result<(), (StatusCode, String)> {
    let ts_str = headers
        .get("X-Wayones-Peer-Timestamp")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let hdr_session = headers
        .get("X-Wayones-Peer-Session")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let sig_hex = headers
        .get("X-Wayones-Peer-Signature")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");

    let ts = ts_str
        .parse::<i64>()
        .map_err(|_| (StatusCode::UNAUTHORIZED, "PEER_INVALID_TIMESTAMP".to_string()))?;
    if hdr_session != session_key {
        return Err((StatusCode::UNAUTHORIZED, "PEER_SESSION_HEADER_MISMATCH".to_string()));
    }
    let now_sec = chrono::Utc::now().timestamp();
    if !verify_peer_rpc_hmac(
        &state.peer_auth_secret,
        ts,
        session_key,
        raw_body,
        sig_hex,
        now_sec,
    ) {
        return Err((StatusCode::UNAUTHORIZED, "PEER_INVALID_HMAC".to_string()));
    }
    Ok(())
}

pub fn build_peer_router(state: Arc<PeerDaemonState>) -> Router {
    async fn health(State(st): State<Arc<PeerDaemonState>>) -> Json<serde_json::Value> {
        Json(serde_json::json!({
            "status": "ok",
            "role": "dkls23-peer",
            "partyIndex": st.party_index,
        }))
    }

    async fn round1(
        State(st): State<Arc<PeerDaemonState>>,
        headers: HeaderMap,
        body: Bytes,
    ) -> Result<Json<PeerRound1Response>, (StatusCode, Json<serde_json::Value>)> {
        if body.len() > MAX_PEER_MESSAGE_BYTES {
            return Err((StatusCode::PAYLOAD_TOO_LARGE, Json(serde_json::json!({ "error": "PAYLOAD_TOO_LARGE" }))));
        }
        let raw = std::str::from_utf8(&body).map_err(|_| (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": "INVALID_UTF8" }))))?;
        let req: PeerRound1Request = serde_json::from_str(raw)
            .map_err(|e| (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": format!("BAD_JSON:{e}") }))))?;
        verify_peer_headers(&st, &headers, &req.session_key, raw)
            .map_err(|(c, m)| (c, Json(serde_json::json!({ "error": m }))))?;
        st.handle_round1(req)
            .map(Json)
            .map_err(|e| (StatusCode::UNPROCESSABLE_ENTITY, Json(serde_json::json!({ "error": e }))))
    }

    async fn round2(
        State(st): State<Arc<PeerDaemonState>>,
        headers: HeaderMap,
        body: Bytes,
    ) -> Result<Json<PeerRound2Response>, (StatusCode, Json<serde_json::Value>)> {
        if body.len() > MAX_PEER_MESSAGE_BYTES {
            return Err((StatusCode::PAYLOAD_TOO_LARGE, Json(serde_json::json!({ "error": "PAYLOAD_TOO_LARGE" }))));
        }
        let raw = std::str::from_utf8(&body).map_err(|_| (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": "INVALID_UTF8" }))))?;
        let req: PeerRound2Request = serde_json::from_str(raw)
            .map_err(|e| (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": format!("BAD_JSON:{e}") }))))?;
        verify_peer_headers(&st, &headers, &req.session_key, raw)
            .map_err(|(c, m)| (c, Json(serde_json::json!({ "error": m }))))?;
        st.handle_round2(req)
            .map(Json)
            .map_err(|e| (StatusCode::UNPROCESSABLE_ENTITY, Json(serde_json::json!({ "error": e }))))
    }

    async fn round3(
        State(st): State<Arc<PeerDaemonState>>,
        headers: HeaderMap,
        body: Bytes,
    ) -> Result<Json<PeerRound3Response>, (StatusCode, Json<serde_json::Value>)> {
        if body.len() > MAX_PEER_MESSAGE_BYTES {
            return Err((StatusCode::PAYLOAD_TOO_LARGE, Json(serde_json::json!({ "error": "PAYLOAD_TOO_LARGE" }))));
        }
        let raw = std::str::from_utf8(&body).map_err(|_| (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": "INVALID_UTF8" }))))?;
        let req: PeerRound3Request = serde_json::from_str(raw)
            .map_err(|e| (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": format!("BAD_JSON:{e}") }))))?;
        verify_peer_headers(&st, &headers, &req.session_key, raw)
            .map_err(|(c, m)| (c, Json(serde_json::json!({ "error": m }))))?;
        st.handle_round3(req)
            .map(Json)
            .map_err(|e| (StatusCode::UNPROCESSABLE_ENTITY, Json(serde_json::json!({ "error": e }))))
    }

    async fn round4(
        State(st): State<Arc<PeerDaemonState>>,
        headers: HeaderMap,
        body: Bytes,
    ) -> Result<Json<PeerRound4Response>, (StatusCode, Json<serde_json::Value>)> {
        if body.len() > MAX_PEER_MESSAGE_BYTES {
            return Err((StatusCode::PAYLOAD_TOO_LARGE, Json(serde_json::json!({ "error": "PAYLOAD_TOO_LARGE" }))));
        }
        let raw = std::str::from_utf8(&body).map_err(|_| (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": "INVALID_UTF8" }))))?;
        let req: PeerRound4Request = serde_json::from_str(raw)
            .map_err(|e| (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": format!("BAD_JSON:{e}") }))))?;
        verify_peer_headers(&st, &headers, &req.session_key, raw)
            .map_err(|(c, m)| (c, Json(serde_json::json!({ "error": m }))))?;
        st.handle_round4(req)
            .map(Json)
            .map_err(|e| (StatusCode::UNPROCESSABLE_ENTITY, Json(serde_json::json!({ "error": e }))))
    }

    Router::new()
        .route("/healthz", get(health))
        .route("/peer/sign/round1", post(round1))
        .route("/peer/sign/round2", post(round2))
        .route("/peer/sign/round3", post(round3))
        .route("/peer/sign/round4", post(round4))
        .with_state(state)
}
