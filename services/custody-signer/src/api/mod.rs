use std::fs;
use std::io::BufReader;
use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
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
use sha2::Sha256;
use subtle::ConstantTimeEq;
use tokio::net::TcpListener;
use tokio_rustls::TlsAcceptor;
use tower::ServiceExt;
use uuid::Uuid;

use crate::config::{GatewayConfig, TlsMaterialPaths};
use crate::mpc::{DKLS23_PINNED_COMMIT, DKLS23_PINNED_VERSION};
use crate::policy::{
    finalize_signed_task, reconstruct_chain_signing_task, verify_signed_policy_authorization,
    verify_signing_intent_policy, ChainSigningTask, GatewaySignRequest,
};
use crate::state::{DurableState, ReservationCheck, SignedTransactionEnvelope};
use crate::transport::{
    coordinate_distributed_signature, extract_verified_cert_sans, PeerTransport, VerifiedClientCert,
};

type HmacSha256 = Hmac<Sha256>;

pub struct GatewayAppState {
    pub config: GatewayConfig,
    pub db: Arc<DurableState>,
    pub transport: Arc<dyn PeerTransport>,
}

fn timestamp_within_drift(now_sec: i64, supplied_sec: i64, max_drift_secs: i64) -> bool {
    max_drift_secs >= 0 && now_sec.abs_diff(supplied_sec) <= max_drift_secs as u64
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

pub async fn process_gateway_sign(
    state: &GatewayAppState,
    client_cert: Option<&VerifiedClientCert>,
    headers: &HeaderMap,
    raw_bytes: &[u8],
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
    if !timestamp_within_drift(now_sec, parsed_ts, state.config.max_timestamp_drift_secs) {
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

    let signing_session_id = Uuid::new_v4().to_string();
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
        attested_at_iso: chrono::Utc::now().to_rfc3339(),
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
    ) -> (StatusCode, Json<serde_json::Value>) {
        process_gateway_sign(&st, cert_ext.as_ref().map(|e| &e.0), &headers, &body).await
    }

    Router::new()
        .route("/healthz", get(health))
        .route("/sign", post(sign_handler))
        .route("/", post(sign_handler))
        .with_state(state)
}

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

    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());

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
mod timestamp_validation_tests {
    use super::timestamp_within_drift;

    #[test]
    fn timestamp_drift_check_handles_signed_integer_extremes_without_overflow() {
        assert!(timestamp_within_drift(1_800_000_000, 1_800_000_030, 60));
        assert!(!timestamp_within_drift(1_800_000_000, 1_800_000_061, 60));
        assert!(!timestamp_within_drift(1_800_000_000, i64::MIN, 60));
        assert!(!timestamp_within_drift(1_800_000_000, i64::MAX, 60));
        assert!(!timestamp_within_drift(1_800_000_000, 1_800_000_000, -1));
    }
}
