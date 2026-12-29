use std::collections::BTreeMap;
use std::fs;
use std::io::BufReader;
use std::sync::Arc;

use tokio::sync::RwLock;

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use hmac::{Hmac, KeyInit, Mac};
use hyper::body::Incoming;
use hyper_util::rt::{TokioExecutor, TokioIo};
use hyper_util::server::conn::auto::Builder as HyperServerBuilder;
use hyper_util::service::TowerToHyperService;
use rustls::pki_types::{CertificateDer, PrivateKeyDer};
use rustls::server::WebPkiClientVerifier;
use rustls::{RootCertStore, ServerConfig};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use subtle::ConstantTimeEq;
use tokio::net::TcpListener;
use tokio_rustls::TlsAcceptor;
use tower::ServiceExt;
use uuid::Uuid;

use crate::config::{
    GatewayConfig, PeerEndpointConfig, QuarantinePeerIdentitySnapshot, TlsMaterialPaths,
};
use crate::mpc::{DKLS23_PINNED_COMMIT, DKLS23_PINNED_VERSION};
use crate::policy::{
    finalize_signed_task, reconstruct_chain_signing_task, verify_signed_policy_authorization,
    verify_signing_intent_policy, ChainSigningTask, GatewaySignRequest,
};
use crate::state::{DurableState, ReservationCheck, SignedTransactionEnvelope};
use crate::transport::{
    coordinate_distributed_dkg, coordinate_distributed_refresh, coordinate_distributed_repair,
    coordinate_distributed_signature, extract_verified_cert_sans, parse_ed25519_verifying_key,
    peer_quarantine_digest, verify_peer_quarantine_ack, DistributedCeremonyPublicResult,
    PeerQuarantineRequest, PeerTransport, VerifiedClientCert,
};
use dkls23_core::protocols::{Abort, AbortKind};

type HmacSha256 = Hmac<Sha256>;

pub struct GatewayAppState {
    pub config: GatewayConfig,
    pub db: Arc<DurableState>,
    pub transport: Arc<dyn PeerTransport>,
    /// Serializes complete gateway signing operations against key quarantine.
    pub operation_gate: Arc<RwLock<()>>,
}

/// Immutable request plus the complete public identity of every peer in the
/// quarantine fan-out roster. Stored in every outbox row before network I/O.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct GatewayQuarantineOutboxPayload {
    request: PeerQuarantineRequest,
    peer_identity_snapshots: BTreeMap<u8, QuarantinePeerIdentitySnapshot>,
}

fn quarantine_identity_snapshots_match(
    peers: &[PeerEndpointConfig],
    snapshots: &BTreeMap<u8, QuarantinePeerIdentitySnapshot>,
) -> bool {
    snapshots.len() == peers.len()
        && peers.iter().all(|peer| {
            snapshots
                .get(&peer.party_index)
                .and_then(|saved| {
                    QuarantinePeerIdentitySnapshot::from_endpoint(peer)
                        .ok()
                        .map(|current| current == *saved)
                })
                .unwrap_or(false)
        })
}

fn verify_gateway_hmac(
    secret: &str,
    ts_raw: &str,
    request_id: &str,
    intent_digest: &str,
    raw_body: &str,
    provided_sig_hex: &str,
) -> bool {
    let mut mac = <HmacSha256 as KeyInit>::new_from_slice(secret.as_bytes())
        .expect("HMAC accepts any key length");
    mac.update(format!("{ts_raw}.{request_id}.{intent_digest}.{raw_body}").as_bytes());
    let expected = mac.finalize().into_bytes();
    let Ok(provided) = hex::decode(provided_sig_hex.trim()) else {
        return false;
    };
    expected.len() == provided.len() && expected.as_slice().ct_eq(&provided).unwrap_u8() == 1
}

fn header_ci<'a>(headers: &'a HeaderMap, name: &str) -> &'a str {
    headers
        .get(name)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .unwrap_or("")
}

fn generate_quorum_candidates(peer_indices: &[u8], k: usize) -> Vec<Vec<u8>> {
    let mut results = Vec::new();
    let mut current = Vec::with_capacity(k);
    fn backtrack(pool: &[u8], start: usize, k: usize, cur: &mut Vec<u8>, out: &mut Vec<Vec<u8>>) {
        if cur.len() == k {
            out.push(cur.clone());
            return;
        }
        for i in start..pool.len() {
            cur.push(pool[i]);
            backtrack(pool, i + 1, k, cur, out);
            cur.pop();
        }
    }
    backtrack(peer_indices, 0, k, &mut current, &mut results);
    results
}

/// Retry only when a peer is known to be absent before an HTTP connection is
/// established. Timeouts, request/body failures, and protocol aborts are
/// ambiguous because the peer may already have processed part of the session.
fn is_retryable_peer_unavailable(error: &str) -> bool {
    let Some(value) = error.strip_prefix("PEER_") else {
        return false;
    };
    if let Some(party) = value.strip_suffix("_MISSING") {
        return party.parse::<u8>().is_ok_and(|index| index > 0);
    }
    let Some((party, reason)) = value.split_once("_HTTP_UNAVAILABLE:") else {
        return false;
    };
    party.parse::<u8>().is_ok_and(|index| index > 0) && reason == "CONNECT"
}

fn parse_dkls23_abort_error(error: &str) -> Option<(u8, String, Abort)> {
    let marker = "_DKLS23_ABORT:";
    let offset = error.find(marker)?;
    let peer_prefix = error.get(..offset)?;
    let peer_index = peer_prefix.rsplit('_').next()?.parse::<u8>().ok()?;
    let payload = error.get(offset + marker.len()..)?;
    let details: serde_json::Value = serde_json::from_str(payload).ok()?;
    let phase = details.get("phase")?.as_str()?.to_string();
    let abort: Abort = serde_json::from_value(details.get("abort")?.clone()).ok()?;
    if abort.index.as_u8() != peer_index {
        return None;
    }
    Some((peer_index, phase, abort))
}

pub async fn propagate_dkls23_ban(
    state: &GatewayAppState,
    key_id: &str,
    phase: &str,
    abort: Abort,
) -> Result<String, String> {
    let (reporter_party_index, banned_party_index) = match &abort.kind {
        AbortKind::BanCounterparty(counterparty) => (abort.index.as_u8(), counterparty.as_u8()),
        AbortKind::Recoverable => return Err("DKLS23_ABORT_IS_RECOVERABLE_NOT_A_BAN".to_string()),
    };
    let configured: std::collections::HashSet<u8> = state
        .config
        .peers
        .iter()
        .map(|peer| peer.party_index)
        .collect();
    if !configured.contains(&reporter_party_index)
        || !configured.contains(&banned_party_index)
        || reporter_party_index == banned_party_index
    {
        return Err("DKLS23_ABORT_PARTY_NOT_IN_CONFIGURED_PEER_ROSTER".to_string());
    }

    // Exclude new gateway signing operations and drain all in-flight requests
    // before the durable quarantine lock is recorded and fanned out.
    let _quarantine_guard = state.operation_gate.clone().write_owned().await;
    let incident_id = Uuid::new_v4().to_string();
    let req = PeerQuarantineRequest {
        incident_id: incident_id.clone(),
        key_id: key_id.to_string(),
        phase: phase.to_string(),
        session_key: incident_id.clone(),
        incident_digest: String::new(),
        abort,
    };
    let mut req = req;
    req.incident_digest = peer_quarantine_digest(&req)?;

    let abort_json = serde_json::to_string(&req.abort)
        .map_err(|e| format!("DKLS23_ABORT_SERIALIZE_FAILED:{e}"))?;
    // Atomically lock the gateway key and persist the complete immutable
    // peer fan-out plan. There is no crash window with a lock but no outbox.
    let peer_identity_snapshots = state
        .config
        .peers
        .iter()
        .map(|peer| {
            QuarantinePeerIdentitySnapshot::from_endpoint(peer)
                .map(|snapshot| (peer.party_index, snapshot))
        })
        .collect::<Result<BTreeMap<_, _>, _>>()?;
    if peer_identity_snapshots.len() != state.config.peers.len() {
        return Err("DKLS23_QUARANTINE_IDENTITY_SNAPSHOT_ROSTER_INVALID".to_string());
    }
    let outbox_payload = GatewayQuarantineOutboxPayload {
        request: req.clone(),
        peer_identity_snapshots,
    };
    let request_json = serde_json::to_string(&outbox_payload)
        .map_err(|e| format!("DKLS23_QUARANTINE_REQUEST_SERIALIZE_FAILED:{e}"))?;
    let roster: Vec<u8> = state
        .config
        .peers
        .iter()
        .map(|peer| peer.party_index)
        .collect();
    state.db.record_gateway_quarantine_with_fanout(
        &req.incident_id,
        key_id,
        banned_party_index,
        reporter_party_index,
        phase,
        &req.incident_digest,
        &abort_json,
        &request_json,
        &roster,
        &chrono::Utc::now().to_rfc3339(),
    )?;
    if !quarantine_identity_snapshots_match(
        &state.config.peers,
        &outbox_payload.peer_identity_snapshots,
    ) {
        return Err("DKLS23_QUARANTINE_IDENTITY_SNAPSHOT_DRIFT_BEFORE_DISPATCH".to_string());
    }

    for peer in &state.config.peers {
        if !state
            .db
            .pending_gateway_quarantine_peers(&req.incident_id)?
            .contains(&peer.party_index)
        {
            continue;
        }
        let ack = match state
            .transport
            .quarantine(peer.party_index, req.clone())
            .await
        {
            Ok(ack) => ack,
            Err(error) => {
                state.db.record_gateway_quarantine_peer_failure(
                    &req.incident_id,
                    peer.party_index,
                    &error,
                    &chrono::Utc::now().to_rfc3339(),
                )?;
                return Err(format!(
                    "DKLS23_QUARANTINE_PEER_{}_NOT_ACKNOWLEDGED:{error}",
                    peer.party_index
                ));
            }
        };
        let trusted_peer_key = parse_ed25519_verifying_key(&peer.ed25519_pubkey_hex)
            .map_err(|_| "DKLS23_QUARANTINE_PEER_PUBKEY_INVALID".to_string())?;
        let now_sec = chrono::Utc::now().timestamp();
        let ack_drift = now_sec
            .checked_sub(ack.payload.issued_at)
            .and_then(i64::checked_abs)
            .is_some_and(|drift| drift <= state.config.max_timestamp_drift_secs);
        if !verify_peer_quarantine_ack(&trusted_peer_key, &ack)
            || !ack_drift
            || ack.payload.incident_id != req.incident_id
            || ack.payload.key_id != key_id
            || !ack
                .payload
                .incident_digest
                .eq_ignore_ascii_case(&req.incident_digest)
            || ack.payload.party_index != peer.party_index
            || ack.payload.session_key != req.session_key
            || ack.payload.request_nonce.trim().is_empty()
            || !ack.payload.locked
        {
            state.db.record_gateway_quarantine_peer_failure(
                &req.incident_id,
                peer.party_index,
                "ACK_BINDING_MISMATCH",
                &chrono::Utc::now().to_rfc3339(),
            )?;
            return Err(format!(
                "DKLS23_QUARANTINE_PEER_{}_ACK_INVALID",
                peer.party_index
            ));
        }
        state.db.acknowledge_gateway_quarantine_peer(
            &req.incident_id,
            peer.party_index,
            key_id,
            &req.incident_digest,
            &chrono::Utc::now().to_rfc3339(),
        )?;
    }
    if !state
        .db
        .pending_gateway_quarantine_peers(&req.incident_id)?
        .is_empty()
    {
        return Err("DKLS23_QUARANTINE_FANOUT_INCOMPLETE".to_string());
    }
    Ok(req.incident_id)
}

/// Run distributed DKG under the same gateway operation fence as signing.
/// A typed BanCounterparty abort is escalated to the durable cluster-wide quarantine
/// path before the caller receives the failure.
pub async fn coordinate_gateway_dkg(
    state: &GatewayAppState,
    party_indices: &[u8],
    threshold: u8,
    key_id: &str,
) -> Result<DistributedCeremonyPublicResult, String> {
    let operation_guard = state.operation_gate.clone().read_owned().await;
    match coordinate_distributed_dkg(&state.transport, party_indices, threshold, key_id).await {
        Ok(result) => Ok(result),
        Err(error) => {
            if let Some((_reporting_peer, phase, abort)) = parse_dkls23_abort_error(&error) {
                if matches!(&abort.kind, AbortKind::BanCounterparty(_)) {
                    drop(operation_guard);
                    propagate_dkls23_ban(state, key_id, &phase, abort).await?;
                    return Err("DKLS23_DKG_ABORT_QUARANTINED".to_string());
                }
            }
            Err(error)
        }
    }
}

/// Run distributed RefreshComplete under the gateway operation fence and
/// propagate typed BanCounterparty aborts through the durable quarantine outbox.
pub async fn coordinate_gateway_refresh(
    state: &GatewayAppState,
    party_indices: &[u8],
    key_id: &str,
) -> Result<DistributedCeremonyPublicResult, String> {
    let operation_guard = state.operation_gate.clone().read_owned().await;
    match coordinate_distributed_refresh(&state.transport, party_indices, key_id).await {
        Ok(result) => Ok(result),
        Err(error) => {
            if let Some((_reporting_peer, phase, abort)) = parse_dkls23_abort_error(&error) {
                if matches!(&abort.kind, AbortKind::BanCounterparty(_)) {
                    drop(operation_guard);
                    propagate_dkls23_ban(state, key_id, &phase, abort).await?;
                    return Err("DKLS23_REFRESH_ABORT_QUARANTINED".to_string());
                }
            }
            Err(error)
        }
    }
}

/// Run distributed lost-peer repair under the gateway operation fence.
/// Typed BanCounterparty aborts from repair or its follow-up refresh are escalated
/// to the same durable cluster-wide quarantine path before the caller receives failure.
pub async fn coordinate_gateway_repair(
    state: &GatewayAppState,
    all_party_indices: &[u8],
    helpers: &[u8],
    target_party: u8,
    key_id: &str,
    public_package: &dkls23_secp256k1::PublicKeyPackage,
) -> Result<DistributedCeremonyPublicResult, String> {
    let configured: std::collections::HashSet<u8> = state
        .config
        .peers
        .iter()
        .map(|peer| peer.party_index)
        .collect();
    if !configured.contains(&target_party)
        || helpers.iter().any(|party| !configured.contains(party))
        || all_party_indices
            .iter()
            .any(|party| !configured.contains(party))
    {
        return Err("DKLS23_REPAIR_PARTY_NOT_IN_CONFIGURED_PEER_ROSTER".to_string());
    }

    // DKLs23 repair APIs return RepairError, not protocols::Abort; a repair
    // failure therefore cannot legitimately trigger BanCounterparty quarantine.
    // Keep the read gate for the entire distributed repair to serialize it against
    // a real quarantine operation, and return repair failures unchanged.
    let _operation_guard = state.operation_gate.clone().read_owned().await;
    coordinate_distributed_repair(
        &state.transport,
        all_party_indices,
        helpers,
        target_party,
        key_id,
        public_package,
    )
    .await
}

/// Execute one durable quarantine reconciliation pass. Exposed for deterministic
/// restart/recovery tests; the periodic runner below delegates to this same path.
/// The persisted request and recipient identity snapshots are the source of truth.
/// Current configuration must match every saved identity dimension before retrying;
/// legacy or drifted outboxes are rejected rather than redirected to new peers.
pub async fn reconcile_gateway_quarantine_once(state: &GatewayAppState) {
    match state.db.pending_gateway_quarantine_incidents() {
        Ok(incidents) => {
            for incident in incidents {
                let outbox: GatewayQuarantineOutboxPayload =
                    match serde_json::from_str(&incident.payload_json) {
                        Ok(outbox) => outbox,
                        Err(_) => {
                            eprintln!("CUSTODY_QUARANTINE_RECONCILE_INVALID_OR_LEGACY_OUTBOX");
                            continue;
                        }
                    };
                let req = outbox.request;
                let (reporter_party, banned_party) = match &req.abort.kind {
                    AbortKind::BanCounterparty(counterparty) => {
                        (req.abort.index.as_u8(), counterparty.as_u8())
                    }
                    AbortKind::Recoverable => {
                        eprintln!("CUSTODY_QUARANTINE_RECONCILE_NON_BAN_INCIDENT");
                        continue;
                    }
                };
                let configured: std::collections::HashSet<u8> = state
                    .config
                    .peers
                    .iter()
                    .map(|peer| peer.party_index)
                    .collect();
                let identity_snapshot_matches = quarantine_identity_snapshots_match(
                    &state.config.peers,
                    &outbox.peer_identity_snapshots,
                );
                let key_locked = state.db.is_key_quarantined(&req.key_id).unwrap_or(false);
                if req.incident_id != incident.incident_id
                    || req.key_id.trim().is_empty()
                    || req.incident_digest != peer_quarantine_digest(&req).unwrap_or_default()
                    || reporter_party == banned_party
                    || !configured.contains(&reporter_party)
                    || !configured.contains(&banned_party)
                    || !identity_snapshot_matches
                    || !key_locked
                {
                    eprintln!("CUSTODY_QUARANTINE_RECONCILE_OUTBOX_OR_IDENTITY_BINDING_INVALID");
                    continue;
                }
                for party_index in incident.pending_party_indices {
                    if !state
                        .config
                        .peers
                        .iter()
                        .any(|p| p.party_index == party_index)
                    {
                        eprintln!("CUSTODY_QUARANTINE_RECONCILE_PEER_NOT_CONFIGURED");
                        continue;
                    }
                    let ack = state.transport.quarantine(party_index, req.clone()).await;
                    match ack {
                        Ok(ack) => {
                            let peer_key = state
                                .config
                                .peers
                                .iter()
                                .find(|peer| peer.party_index == party_index)
                                .and_then(|peer| {
                                    parse_ed25519_verifying_key(&peer.ed25519_pubkey_hex).ok()
                                });
                            let now_sec = chrono::Utc::now().timestamp();
                            let ack_drift = now_sec
                                .checked_sub(ack.payload.issued_at)
                                .and_then(i64::checked_abs)
                                .is_some_and(|drift| {
                                    drift <= state.config.max_timestamp_drift_secs
                                });
                            let ack_valid = peer_key
                                .as_ref()
                                .is_some_and(|key| verify_peer_quarantine_ack(key, &ack))
                                && ack_drift
                                && ack.payload.incident_id == req.incident_id
                                && ack.payload.key_id == req.key_id
                                && ack
                                    .payload
                                    .incident_digest
                                    .eq_ignore_ascii_case(&req.incident_digest)
                                && ack.payload.party_index == party_index
                                && ack.payload.session_key == req.session_key
                                && !ack.payload.request_nonce.trim().is_empty()
                                && ack.payload.locked;
                            if ack_valid {
                                if state
                                    .db
                                    .acknowledge_gateway_quarantine_peer(
                                        &req.incident_id,
                                        party_index,
                                        &req.key_id,
                                        &req.incident_digest,
                                        &chrono::Utc::now().to_rfc3339(),
                                    )
                                    .is_err()
                                {
                                    eprintln!("CUSTODY_QUARANTINE_RECONCILE_ACK_PERSIST_FAILED");
                                }
                            } else {
                                let _ = state.db.record_gateway_quarantine_peer_failure(
                                    &req.incident_id,
                                    party_index,
                                    "ACK_SIGNATURE_OR_BINDING_INVALID",
                                    &chrono::Utc::now().to_rfc3339(),
                                );
                            }
                        }
                        Err(_) => {
                            let _ = state.db.record_gateway_quarantine_peer_failure(
                                &req.incident_id,
                                party_index,
                                "PEER_TRANSPORT_UNAVAILABLE",
                                &chrono::Utc::now().to_rfc3339(),
                            );
                        }
                    }
                }
            }
        }
        Err(_) => eprintln!("CUSTODY_QUARANTINE_RECONCILE_STATE_QUERY_FAILED"),
    }
}

/// Retry durable quarantine fan-outs after startup and periodically thereafter.
pub async fn run_gateway_quarantine_reconciler(state: Arc<GatewayAppState>) {
    loop {
        reconcile_gateway_quarantine_once(&state).await;
        tokio::time::sleep(std::time::Duration::from_secs(30)).await;
    }
}

pub async fn process_gateway_sign(
    state: &GatewayAppState,
    client_cert: Option<&VerifiedClientCert>,
    headers: &HeaderMap,
    raw_bytes: &[u8],
    operation_guard: &mut Option<tokio::sync::OwnedRwLockReadGuard<()>>,
) -> (StatusCode, Json<serde_json::Value>) {
    if state.config.production_mode || state.config.enforce_mtls {
        if state.config.expected_client_sans.is_empty() {
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(serde_json::json!({ "error": "CUSTODY_GATEWAY_CLIENT_SANS_NOT_CONFIGURED" })),
            );
        }
        let Some(cert) = client_cert else {
            return (
                StatusCode::UNAUTHORIZED,
                Json(serde_json::json!({ "error": "CUSTODY_GATEWAY_MTLS_CERT_REQUIRED" })),
            );
        };
        if !state
            .config
            .expected_client_sans
            .iter()
            .any(|s| cert.matches_san(s))
        {
            return (
                StatusCode::FORBIDDEN,
                Json(serde_json::json!({ "error": "CUSTODY_GATEWAY_MTLS_SAN_UNAUTHORIZED" })),
            );
        }
    }

    if raw_bytes.len() > state.config.max_body_bytes {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(serde_json::json!({ "error": "CUSTODY_GATEWAY_PAYLOAD_TOO_LARGE" })),
        );
    }

    let request_id = header_ci(headers, "X-Wayones-Signer-Request-Id");
    let ts_raw = header_ci(headers, "X-Wayones-Signer-Timestamp");
    let sig_hex = header_ci(headers, "X-Wayones-Signer-Signature");
    let header_idem = header_ci(headers, "X-Wayones-Signer-Idempotency-Key");

    if request_id.is_empty() || ts_raw.is_empty() || sig_hex.is_empty() {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": "CUSTODY_GATEWAY_MISSING_AUTH_HEADERS" })),
        );
    }

    let Ok(parsed_ts) = ts_raw.parse::<i64>() else {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": "CUSTODY_GATEWAY_INVALID_TIMESTAMP" })),
        );
    };
    let now_sec = chrono::Utc::now().timestamp();
    if (now_sec - parsed_ts).abs() > state.config.max_timestamp_drift_secs {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": "CUSTODY_GATEWAY_TIMESTAMP_EXPIRED" })),
        );
    }

    let Ok(raw_body) = std::str::from_utf8(raw_bytes) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "CUSTODY_GATEWAY_INVALID_UTF8" })),
        );
    };

    let Ok(parsed_req) = serde_json::from_str::<GatewaySignRequest>(raw_body) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "CUSTODY_GATEWAY_INVALID_JSON_OR_FIELDS" })),
        );
    };

    if parsed_req.request_id != request_id {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "CUSTODY_GATEWAY_MALFORMED_BODY" })),
        );
    }

    if !verify_gateway_hmac(
        &state.config.hmac_secret.value,
        ts_raw,
        request_id,
        &parsed_req.intent_digest,
        raw_body,
        sig_hex,
    ) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": "CUSTODY_GATEWAY_INVALID_HMAC_SIGNATURE" })),
        );
    }

    let key_id = parsed_req.key_id.trim().to_string();
    let idempotency_key: Option<String> = {
        let candidate = if !header_idem.is_empty() {
            header_idem
        } else {
            parsed_req.idempotency_key.as_deref().unwrap_or("")
        }
        .trim();
        if candidate.is_empty() {
            None
        } else {
            Some(candidate.to_string())
        }
    };

    let now_iso = chrono::Utc::now().to_rfc3339();
    let now_ms = chrono::Utc::now().timestamp_millis();

    if !state.config.allowed_key_ids.iter().any(|k| k == &key_id) {
        let _ = state.db.append_audit_event(
            &Uuid::new_v4().to_string(),
            &now_iso,
            request_id,
            idempotency_key.as_deref(),
            &parsed_req.intent.operation_id,
            &key_id,
            &parsed_req.intent_digest,
            None,
            None,
            "REJECTED",
            Some("CUSTODY_GATEWAY_KEY_ID_UNAUTHORIZED"),
            None,
        );
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": "CUSTODY_GATEWAY_KEY_ID_UNAUTHORIZED" })),
        );
    }

    let verified_digest = match verify_signing_intent_policy(
        &parsed_req.intent,
        Some(&parsed_req.intent_digest),
        now_ms,
    ) {
        Ok(d) => d,
        Err(reason) => {
            let _ = state.db.append_audit_event(
                &Uuid::new_v4().to_string(),
                &now_iso,
                request_id,
                idempotency_key.as_deref(),
                &parsed_req.intent.operation_id,
                &key_id,
                &parsed_req.intent_digest,
                None,
                None,
                "REJECTED",
                Some(&reason),
                None,
            );
            return (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(
                    serde_json::json!({ "error": format!("CUSTODY_GATEWAY_POLICY_REJECTED:{reason}") }),
                ),
            );
        }
    };

    // Mandatory cryptographic policy authorization verification BEFORE reserving / touching peers.
    let Some(policy_auth) = parsed_req.policy_authorization.as_ref() else {
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(serde_json::json!({ "error": "CUSTODY_GATEWAY_POLICY_ATTESTATION_REQUIRED" })),
        );
    };

    if let Err(reason) = verify_signed_policy_authorization(
        policy_auth,
        &parsed_req.intent,
        &verified_digest,
        &key_id,
        &state.config.trusted_attestor_pubkeys,
        &state.config.revoked_attestation_ids,
        now_ms,
    ) {
        let _ = state.db.append_audit_event(
            &Uuid::new_v4().to_string(),
            &now_iso,
            request_id,
            idempotency_key.as_deref(),
            &parsed_req.intent.operation_id,
            &key_id,
            &verified_digest,
            None,
            None,
            "REJECTED",
            Some(&reason),
            None,
        );
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(
                serde_json::json!({ "error": format!("CUSTODY_GATEWAY_ATTESTATION_REJECTED:{reason}") }),
            ),
        );
    }

    match state.db.reserve_gateway_intent(
        request_id,
        &key_id,
        idempotency_key.as_deref(),
        &parsed_req.intent.operation_id,
        &verified_digest,
        Some(policy_auth.payload.attestation_id.trim()),
        &now_iso,
    ) {
        Ok(ReservationCheck::IdempotentReplay(stored_json)) => {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&stored_json) {
                return (StatusCode::OK, Json(val));
            }
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": "CUSTODY_GATEWAY_CORRUPT_IDEMPOTENT_RECORD" })),
            );
        }
        Ok(ReservationCheck::ProceedNew) => {}
        Err(conflict_err) => {
            return (
                StatusCode::CONFLICT,
                Json(serde_json::json!({ "error": conflict_err })),
            );
        }
    }

    // Reuse the authenticated request ID as the durable signing-session ID so
    // the app reservation, gateway audit and signer result share one correlation key.
    let signing_session_id = request_id.to_string();
    let peer_pool: Vec<u8> = state.config.peers.iter().map(|p| p.party_index).collect();
    let candidates =
        generate_quorum_candidates(&peer_pool, usize::from(state.config.threshold_required));

    let sig_count = if parsed_req.intent.network_code == "BTC" {
        parsed_req
            .intent
            .policy_context
            .as_ref()
            .and_then(|c| c.utxo_inputs.as_ref())
            .map(|v| v.len())
            .unwrap_or(1)
    } else {
        1
    };

    let mut chosen_peers: Option<Vec<u8>> = None;
    let mut derived_pk_opt = None;
    let mut gathered_sigs: Vec<([u8; 32], [u8; 32], u8)> = Vec::new();
    let mut last_err = String::from("QUORUM_UNAVAILABLE");

    for quorum in &candidates {
        let mut quorum_failed = false;
        let mut retryable_peer_unavailable = false;
        let mut temp_sigs = Vec::with_capacity(sig_count);
        let mut pk_ref = None;
        for task_idx in 0..sig_count {
            match coordinate_distributed_signature(
                &state.transport,
                quorum,
                &key_id,
                &verified_digest,
                &parsed_req.intent,
                policy_auth,
                task_idx,
                sig_count,
                &format!(
                    "{signing_session_id}-q{}",
                    quorum.iter().map(|x| x.to_string()).collect::<String>()
                ),
            )
            .await
            {
                Ok((dpk, sig)) => {
                    if let Some(prev) = pk_ref {
                        if prev != dpk {
                            last_err = "DERIVED_PK_INCONSISTENT".to_string();
                            quorum_failed = true;
                            break;
                        }
                    } else {
                        pk_ref = Some(dpk);
                    }
                    temp_sigs.push(sig);
                }
                Err(e) => {
                    last_err = e;
                    if let Some((_reporting_peer, phase, abort)) =
                        parse_dkls23_abort_error(&last_err)
                    {
                        if matches!(&abort.kind, AbortKind::BanCounterparty(_)) {
                            // Never upgrade a held read permit: release it before
                            // waiting for the exclusive quarantine/drain permit.
                            drop(operation_guard.take());
                            match propagate_dkls23_ban(state, &key_id, &phase, abort).await {
                                Ok(incident_id) => {
                                    last_err =
                                        format!("DKLS23_BAN_QUARANTINED_INCIDENT_{incident_id}");
                                }
                                Err(quarantine_error) => {
                                    last_err = format!(
                                        "DKLS23_BAN_QUARANTINE_INCOMPLETE:{quarantine_error}"
                                    );
                                }
                            }
                        } else {
                            last_err = format!("DKLS23_RECOVERABLE_ABORT:{last_err}");
                        }
                    } else if last_err.contains("_DKLS23_ABORT:") {
                        last_err = format!("DKLS23_ABORT_UNPARSEABLE_FAIL_CLOSED:{last_err}");
                    } else if temp_sigs.is_empty() && is_retryable_peer_unavailable(&last_err) {
                        // Only retry a quorum when a peer is unavailable before
                        // any signature task has succeeded. Never retry after a
                        // partial multi-input signing session or a protocol abort.
                        retryable_peer_unavailable = true;
                    }
                    quorum_failed = true;
                    break;
                }
            }
        }
        if !quorum_failed {
            chosen_peers = Some(quorum.clone());
            derived_pk_opt = pk_ref;
            gathered_sigs = temp_sigs;
            break;
        }
        if !retryable_peer_unavailable {
            break;
        }
    }

    let (Some(peers_used), Some(derived_pk)) = (chosen_peers, derived_pk_opt) else {
        let _ = state.db.fail_gateway_intent(
            idempotency_key.as_deref(),
            &parsed_req.intent.operation_id,
            &verified_digest,
            "FAILED",
        );
        let _ = state.db.append_audit_event(
            &Uuid::new_v4().to_string(),
            &chrono::Utc::now().to_rfc3339(),
            request_id,
            idempotency_key.as_deref(),
            &parsed_req.intent.operation_id,
            &key_id,
            &verified_digest,
            Some(&signing_session_id),
            None,
            "FAILED",
            Some(&last_err),
            None,
        );
        return (
            StatusCode::BAD_GATEWAY,
            Json(
                serde_json::json!({ "error": format!("CUSTODY_GATEWAY_SIGNING_FAILED:{last_err}") }),
            ),
        );
    };

    let task: ChainSigningTask = match reconstruct_chain_signing_task(
        &parsed_req.intent,
        &derived_pk,
    ) {
        Ok(t) => t,
        Err(reason) => {
            let _ = state.db.fail_gateway_intent(
                idempotency_key.as_deref(),
                &parsed_req.intent.operation_id,
                &verified_digest,
                "REJECTED",
            );
            return (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(
                    serde_json::json!({ "error": format!("CUSTODY_GATEWAY_RECONSTRUCT_FAILED:{reason}") }),
                ),
            );
        }
    };

    let (raw_signed_tx_hex, tx_hash, signed_psbt_base64, tron_signatures_hex, tron_permission_id) =
        match finalize_signed_task(task, &gathered_sigs, &derived_pk) {
            Ok(out) => out,
            Err(reason) => {
                let _ = state.db.fail_gateway_intent(
                    idempotency_key.as_deref(),
                    &parsed_req.intent.operation_id,
                    &verified_digest,
                    "REJECTED",
                );
                let _ = state.db.append_audit_event(
                    &Uuid::new_v4().to_string(),
                    &chrono::Utc::now().to_rfc3339(),
                    request_id,
                    idempotency_key.as_deref(),
                    &parsed_req.intent.operation_id,
                    &key_id,
                    &verified_digest,
                    Some(&signing_session_id),
                    Some(&peers_used),
                    "REJECTED",
                    Some(&reason),
                    None,
                );
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(
                        serde_json::json!({ "error": format!("CUSTODY_GATEWAY_ENVELOPE_REJECTED:{reason}") }),
                    ),
                );
            }
        };

    let envelope = SignedTransactionEnvelope {
        signer_provider: format!("wayones_dkls23_{}_gateway", DKLS23_PINNED_VERSION),
        key_id: key_id.clone(),
        intent_digest: verified_digest.clone(),
        raw_signed_tx_hex,
        tx_hash: tx_hash.clone(),
        signed_psbt_base64,
        tron_signatures_hex,
        tron_permission_id,
        signing_session_id: Some(signing_session_id.clone()),
        participating_peers: Some(peers_used.clone()),
        attested_at_iso: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
    };

    if let Err(e) = state.db.complete_gateway_intent(
        idempotency_key.as_deref(),
        &parsed_req.intent.operation_id,
        &verified_digest,
        &envelope,
    ) {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e })),
        );
    }

    let _ = state.db.append_audit_event(
        &Uuid::new_v4().to_string(),
        &chrono::Utc::now().to_rfc3339(),
        request_id,
        idempotency_key.as_deref(),
        &parsed_req.intent.operation_id,
        &key_id,
        &verified_digest,
        Some(&signing_session_id),
        Some(&peers_used),
        "SIGNED",
        None,
        Some(&tx_hash),
    );

    (
        StatusCode::OK,
        Json(serde_json::to_value(envelope).unwrap_or_default()),
    )
}

pub fn build_gateway_router(state: Arc<GatewayAppState>) -> Router {
    async fn health(State(st): State<Arc<GatewayAppState>>) -> Json<serde_json::Value> {
        let chain_ok = st.db.verify_audit_chain().is_ok();
        Json(serde_json::json!({
            "status": if chain_ok { "ok" } else { "degraded" },
            "role": "dkls23-gateway",
            "dkls23Version": DKLS23_PINNED_VERSION,
            "dkls23Commit": DKLS23_PINNED_COMMIT,
            "thresholdRequired": st.config.threshold_required,
            "configuredPeers": st.config.peers.iter().map(|p| p.party_index).collect::<Vec<_>>(),
            "allowedKeyIdsCount": st.config.allowed_key_ids.len(),
        }))
    }

    async fn sign_handler(
        State(st): State<Arc<GatewayAppState>>,
        cert_ext: Option<Extension<VerifiedClientCert>>,
        headers: HeaderMap,
        body: Bytes,
    ) -> axum::response::Response {
        // Keep the read permit through Axum's Json -> HTTP response conversion.
        let mut operation_guard = Some(st.operation_gate.clone().read_owned().await);
        let (status, json) = process_gateway_sign(
            &st,
            cert_ext.as_ref().map(|e| &e.0),
            &headers,
            &body,
            &mut operation_guard,
        )
        .await;
        let response = (status, json).into_response();
        drop(operation_guard);
        response
    }

    Router::new()
        .route("/healthz", get(health))
        .route("/sign", post(sign_handler))
        .route("/", post(sign_handler))
        .with_state(state)
}

#[allow(deprecated)] // The crate enables rustls-ring only; no alternative provider is configured.
pub fn build_rustls_server_config(tls: &TlsMaterialPaths) -> Result<ServerConfig, String> {
    let cert_file =
        fs::File::open(&tls.cert_pem_path).map_err(|e| format!("TLS_CERT_OPEN_FAILED:{e}"))?;
    let key_file =
        fs::File::open(&tls.key_pem_path).map_err(|e| format!("TLS_KEY_OPEN_FAILED:{e}"))?;

    let certs: Vec<CertificateDer<'static>> = rustls_pemfile::certs(&mut BufReader::new(cert_file))
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("TLS_CERT_PARSE_FAILED:{e}"))?;
    let key: PrivateKeyDer<'static> = rustls_pemfile::private_key(&mut BufReader::new(key_file))
        .map_err(|e| format!("TLS_KEY_PARSE_FAILED:{e}"))?
        .ok_or_else(|| "TLS_NO_PRIVATE_KEY_FOUND".to_string())?;

    let provider = Arc::new(rustls::crypto::ring::default_provider());

    if let Some(ca_path) = &tls.client_ca_pem_path {
        let ca_file =
            fs::File::open(ca_path).map_err(|e| format!("TLS_CLIENT_CA_OPEN_FAILED:{e}"))?;
        let mut root_store = RootCertStore::empty();
        for cert in rustls_pemfile::certs(&mut BufReader::new(ca_file)) {
            let der = cert.map_err(|e| format!("TLS_CLIENT_CA_PARSE_FAILED:{e}"))?;
            root_store
                .add(der)
                .map_err(|e| format!("TLS_CLIENT_CA_ADD_FAILED:{e}"))?;
        }
        let verifier =
            WebPkiClientVerifier::builder_with_provider(Arc::new(root_store), provider.clone())
                .build()
                .map_err(|e| format!("TLS_CLIENT_VERIFIER_BUILD_FAILED:{e}"))?;
        ServerConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map_err(|e| format!("TLS_PROTO_VERSIONS_FAILED:{e}"))?
            .with_client_cert_verifier(verifier)
            .with_single_cert(certs, key)
            .map_err(|e| format!("TLS_SERVER_CONFIG_FAILED:{e}"))
    } else {
        ServerConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map_err(|e| format!("TLS_PROTO_VERSIONS_FAILED:{e}"))?
            .with_no_client_auth()
            .with_single_cert(certs, key)
            .map_err(|e| format!("TLS_SERVER_CONFIG_FAILED:{e}"))
    }
}

pub async fn serve_router(
    listen_addr: &str,
    router: Router,
    tls: Option<&TlsMaterialPaths>,
) -> Result<(), String> {
    let listener = TcpListener::bind(listen_addr)
        .await
        .map_err(|e| format!("LISTEN_BIND_FAILED:{listen_addr}:{e}"))?;

    if let Some(tls_paths) = tls {
        let server_cfg = Arc::new(build_rustls_server_config(tls_paths)?);
        let acceptor = TlsAcceptor::from(server_cfg);
        loop {
            let (tcp_stream, _) = listener
                .accept()
                .await
                .map_err(|e| format!("TCP_ACCEPT_FAILED:{e}"))?;
            let acc = acceptor.clone();
            let svc = router.clone();
            tokio::spawn(async move {
                if let Ok(tls_stream) = acc.accept(tcp_stream).await {
                    let verified_cert: Option<VerifiedClientCert> = tls_stream
                        .get_ref()
                        .1
                        .peer_certificates()
                        .and_then(|certs| certs.first())
                        .and_then(|leaf| extract_verified_cert_sans(leaf.as_ref()).ok());

                    let io = TokioIo::new(tls_stream);
                    let mapped_svc = svc.map_request(move |mut req: hyper::Request<Incoming>| {
                        if let Some(ref cert) = verified_cert {
                            req.extensions_mut().insert(cert.clone());
                        }
                        req
                    });
                    let hyper_svc = TowerToHyperService::new(mapped_svc);
                    let _ = HyperServerBuilder::new(TokioExecutor::new())
                        .serve_connection(io, hyper_svc)
                        .await;
                }
            });
        }
    } else {
        axum::serve(listener, router)
            .await
            .map_err(|e| format!("AXUM_SERVE_FAILED:{e}"))
    }
}

#[cfg(test)]
mod failover_error_tests {
    use super::is_retryable_peer_unavailable;

    #[test]
    fn retries_only_explicit_missing_or_connection_refused_peer_errors() {
        assert!(is_retryable_peer_unavailable("PEER_2_MISSING"));
        assert!(is_retryable_peer_unavailable("PEER_255_MISSING"));
        assert!(!is_retryable_peer_unavailable("PEER_0_MISSING"));
        assert!(is_retryable_peer_unavailable(
            "PEER_2_HTTP_UNAVAILABLE:CONNECT"
        ));
        assert!(!is_retryable_peer_unavailable(
            "PEER_2_HTTP_UNAVAILABLE:TIMEOUT"
        ));
        assert!(!is_retryable_peer_unavailable(
            "PEER_2_HTTP_UNAVAILABLE:REQUEST"
        ));
        assert!(!is_retryable_peer_unavailable(
            "PEER_2_HTTP_UNAVAILABLE:TRANSPORT"
        ));
        assert!(!is_retryable_peer_unavailable(
            "PEER_2_BODY_READ_FAILED:closed"
        ));
        assert!(!is_retryable_peer_unavailable("PEER_2_DKLS23_ABORT:{}"));
        assert!(!is_retryable_peer_unavailable("PEER_2_NOT_CONFIGURED"));
        assert!(!is_retryable_peer_unavailable("PEER_X_MISSING"));
    }
}

#[cfg(test)]
mod quarantine_outbox_identity_binding_tests {
    use super::quarantine_identity_snapshots_match;
    use crate::config::{PeerEndpointConfig, QuarantinePeerIdentitySnapshot};
    use std::collections::BTreeMap;

    fn peer(index: u8, ed_byte: u8, box_byte: u8) -> PeerEndpointConfig {
        PeerEndpointConfig {
            party_index: index,
            base_url: format!("https://peer-{index}.example"),
            ed25519_pubkey_hex: hex::encode([ed_byte; 32]),
            box_pubkey_hex: format!("02{}", hex::encode([box_byte; 32])),
            expected_tls_san: Some(format!("peer-{index}.example")),
        }
    }

    fn snapshots(peers: &[PeerEndpointConfig]) -> BTreeMap<u8, QuarantinePeerIdentitySnapshot> {
        peers
            .iter()
            .map(|peer| {
                (
                    peer.party_index,
                    QuarantinePeerIdentitySnapshot::from_endpoint(peer).unwrap(),
                )
            })
            .collect()
    }

    #[test]
    fn exact_peer_roster_identity_snapshot_is_accepted() {
        let peers = vec![peer(1, 11, 21), peer(2, 12, 22), peer(3, 13, 23)];
        let pinned = snapshots(&peers);
        assert!(quarantine_identity_snapshots_match(&peers, &pinned));
    }

    #[test]
    fn endpoint_key_box_key_tls_san_and_roster_drift_are_rejected() {
        let peers = vec![peer(1, 11, 21), peer(2, 12, 22), peer(3, 13, 23)];
        let pinned = snapshots(&peers);

        let mut changed_url = peers.clone();
        changed_url[1].base_url = "https://replacement.example".into();
        assert!(!quarantine_identity_snapshots_match(&changed_url, &pinned));

        let mut changed_ed25519 = peers.clone();
        changed_ed25519[1].ed25519_pubkey_hex = hex::encode([99u8; 32]);
        assert!(!quarantine_identity_snapshots_match(
            &changed_ed25519,
            &pinned
        ));

        let mut changed_box = peers.clone();
        changed_box[1].box_pubkey_hex = format!("02{}", hex::encode([98u8; 32]));
        assert!(!quarantine_identity_snapshots_match(&changed_box, &pinned));

        let mut changed_san = peers.clone();
        changed_san[1].expected_tls_san = Some("other.example".into());
        assert!(!quarantine_identity_snapshots_match(&changed_san, &pinned));

        let mut changed_roster = peers.clone();
        changed_roster.pop();
        assert!(!quarantine_identity_snapshots_match(
            &changed_roster,
            &pinned
        ));
    }
}

#[cfg(test)]
mod gateway_operation_gate_tests {
    use std::sync::Arc;
    use tokio::sync::RwLock;

    #[tokio::test]
    async fn quarantine_writer_excludes_new_signing_readers_until_lock_released() {
        let gate = Arc::new(RwLock::new(()));
        let in_flight_signing = gate.clone().read_owned().await;

        let quarantine_gate = gate.clone();
        let (quarantine_started_tx, quarantine_started_rx) = tokio::sync::oneshot::channel();
        let quarantine = tokio::spawn(async move {
            let _ = quarantine_started_tx.send(());
            let _quarantine_guard = quarantine_gate.write_owned().await;
        });

        quarantine_started_rx.await.unwrap();
        tokio::task::yield_now().await;
        assert!(
            !quarantine.is_finished(),
            "quarantine must wait for the in-flight signing operation to release its read permit"
        );

        drop(in_flight_signing);
        quarantine.await.unwrap();

        let _quarantine_guard = gate.clone().write_owned().await;
        let signing_gate = gate.clone();
        let signing = tokio::spawn(async move {
            let _signing_guard = signing_gate.read_owned().await;
        });
        tokio::task::yield_now().await;
        assert!(
            !signing.is_finished(),
            "new signing operations must remain blocked while quarantine holds the exclusive permit"
        );
        drop(_quarantine_guard);
        signing.await.unwrap();
    }
}
