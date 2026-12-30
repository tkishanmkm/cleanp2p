#![cfg(feature = "pkcs11-hsm")]

use std::env;
use std::path::PathBuf;
use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use base64::Engine;
use serde::{Deserialize, Serialize};
use tokio::sync::Semaphore;
use wayones_custody_signer::api::serve_router;
use wayones_custody_signer::config::TlsMaterialPaths;
use wayones_custody_signer::policy_attestor_hsm::Pkcs11Ed25519PolicySigner;
use wayones_custody_signer::state::DurableState;
use wayones_custody_signer::transport::VerifiedClientCert;

const MAX_MESSAGE_BYTES: usize = 64 * 1024;

trait PolicySigner: Send + Sync {
    fn public_key_bytes(&self) -> [u8; 32];
    fn sign(&self, message: &[u8]) -> Result<Vec<u8>, String>;
}

impl PolicySigner for Pkcs11Ed25519PolicySigner {
    fn public_key_bytes(&self) -> [u8; 32] {
        Pkcs11Ed25519PolicySigner::public_key_bytes(self)
    }

    fn sign(&self, message: &[u8]) -> Result<Vec<u8>, String> {
        Pkcs11Ed25519PolicySigner::sign(self, message)
    }
}

struct AppState {
    signer: Arc<dyn PolicySigner>,
    provider_id: String,
    key_id: String,
    evidence_ref: String,
    allowed_client_sans: Vec<String>,
    replay_db: Arc<DurableState>,
    inflight: Semaphore,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct KeyMetadata {
    provider_id: String,
    key_id: String,
    algorithm: &'static str,
    public_key_hex: String,
    hardware_backed: bool,
    exportable: bool,
    attestation_evidence_ref: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SignRequest {
    request_id: String,
    message_base64: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SignResponse {
    signature_base64: String,
}

fn harden_process() -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        let limits = libc::rlimit {
            rlim_cur: 0,
            rlim_max: 0,
        };
        // SAFETY: valid initialized rlimit structure.
        if unsafe { libc::setrlimit(libc::RLIMIT_CORE, &limits) } != 0 {
            return Err("POLICY_HSM_BRIDGE_CORE_DUMP_DISABLE_FAILED".into());
        }
        // SAFETY: PR_SET_DUMPABLE=0 disables process dumpability.
        if unsafe { libc::prctl(libc::PR_SET_DUMPABLE, 0, 0, 0, 0) } != 0 {
            return Err("POLICY_HSM_BRIDGE_DUMPABILITY_DISABLE_FAILED".into());
        }
        // SAFETY: process-local file creation mask.
        unsafe { libc::umask(0o077) };
        Ok(())
    }
    #[cfg(not(target_os = "linux"))]
    {
        Err("POLICY_HSM_BRIDGE_REQUIRES_LINUX".into())
    }
}

fn validate_attestation_evidence_ref(value: String) -> Result<String, String> {
    let normalized = value.trim();
    let lower = normalized.to_ascii_lowercase();
    if normalized.is_empty()
        || normalized.len() > 512
        || normalized.chars().any(char::is_control)
        || lower.contains("replace_with")
        || lower.starts_with("todo")
        || lower.starts_with("tbd")
        || lower.starts_with("example")
        || lower.starts_with("test-only")
    {
        return Err("POLICY_HSM_BRIDGE_ATTESTATION_EVIDENCE_REFERENCE_INVALID".into());
    }
    Ok(normalized.to_string())
}
fn required(name: &str) -> Result<String, String> {
    env::var(name)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .ok_or_else(|| format!("POLICY_HSM_BRIDGE_ENV_REQUIRED:{name}"))
}

fn validate_tls_material_paths(tls: &TlsMaterialPaths) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::MetadataExt;
        let etc = PathBuf::from("/etc");
        let wayones = etc.join("wayones");
        let tls_dir = wayones.join("hsm-bridge");
        let expected = [
            tls_dir.join("server-chain.pem"),
            tls_dir.join("server-key.pem"),
            tls_dir.join("attestor-client-ca.pem"),
        ];
        if tls.cert_pem_path != expected[0]
            || tls.key_pem_path != expected[1]
            || tls.client_ca_pem_path.as_ref() != Some(&expected[2])
        {
            return Err("POLICY_HSM_BRIDGE_TLS_PATHS_NOT_CANONICAL".into());
        }
        let service_gid = unsafe { libc::getegid() };
        for (path, mode, gid) in [
            (&etc, 0o755, 0),
            (&wayones, 0o755, 0),
            (&tls_dir, 0o750, service_gid),
        ] {
            let metadata = std::fs::symlink_metadata(path)
                .map_err(|_| "POLICY_HSM_BRIDGE_TLS_DIRECTORY_METADATA_FAILED")?;
            if metadata.file_type().is_symlink()
                || !metadata.is_dir()
                || metadata.uid() != 0
                || metadata.gid() != gid
                || metadata.mode() & 0o7777 != mode
            {
                return Err("POLICY_HSM_BRIDGE_TLS_DIRECTORY_PERMISSIONS_INVALID".into());
            }
        }
        for path in &expected {
            let metadata = std::fs::symlink_metadata(path)
                .map_err(|_| "POLICY_HSM_BRIDGE_TLS_FILE_METADATA_FAILED")?;
            if metadata.file_type().is_symlink()
                || !metadata.is_file()
                || metadata.uid() != 0
                || metadata.gid() != service_gid
                || metadata.mode() & 0o7777 != 0o440
                || metadata.nlink() != 1
                || metadata.size() == 0
                || metadata.size() > 1_048_576
            {
                return Err("POLICY_HSM_BRIDGE_TLS_FILE_PERMISSIONS_INVALID".into());
            }
        }
        Ok(())
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = tls;
        Err("POLICY_HSM_BRIDGE_REQUIRES_LINUX".into())
    }
}
fn load_state() -> Result<(Arc<AppState>, String, TlsMaterialPaths), String> {
    if env::var("CUSTODY_ENV").ok().as_deref() != Some("production") {
        return Err("POLICY_HSM_BRIDGE_REQUIRES_PRODUCTION_MODE".into());
    }
    if !cfg!(target_os = "linux") {
        return Err("POLICY_HSM_BRIDGE_REQUIRES_LINUX".into());
    }
    let listen = required("WAYONES_POLICY_HSM_BRIDGE_LISTEN")?;
    if !listen.starts_with("127.0.0.1:") && !listen.starts_with("[::1]:") {
        return Err("POLICY_HSM_BRIDGE_LISTENER_MUST_BE_LOOPBACK".into());
    }
    let tls = TlsMaterialPaths {
        cert_pem_path: required("WAYONES_POLICY_HSM_BRIDGE_TLS_CERT")?.into(),
        key_pem_path: required("WAYONES_POLICY_HSM_BRIDGE_TLS_KEY")?.into(),
        client_ca_pem_path: Some(required("WAYONES_POLICY_HSM_BRIDGE_CLIENT_CA")?.into()),
    };
    validate_tls_material_paths(&tls)?;
    let provider_id = required("WAYONES_POLICY_HSM_PROVIDER_ID")?;
    let evidence_ref = validate_attestation_evidence_ref(required(
        "WAYONES_POLICY_HSM_ATTESTATION_EVIDENCE_REF",
    )?)?;
    let replay_db_path = PathBuf::from(required("WAYONES_POLICY_HSM_BRIDGE_STATE_DB")?);
    if !replay_db_path.is_absolute() || replay_db_path.file_name().is_none() {
        return Err("POLICY_HSM_BRIDGE_STATE_DB_PATH_INVALID".into());
    }
    if let Ok(metadata) = std::fs::symlink_metadata(&replay_db_path) {
        if metadata.file_type().is_symlink() || !metadata.is_file() {
            return Err("POLICY_HSM_BRIDGE_STATE_DB_MUST_BE_REGULAR_FILE".into());
        }
    }
    let allowed_client_sans: Vec<String> =
        required("WAYONES_POLICY_HSM_BRIDGE_ALLOWED_CLIENT_SANS")?
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect();
    if allowed_client_sans.is_empty() {
        return Err("POLICY_HSM_BRIDGE_CLIENT_SAN_ALLOWLIST_REQUIRED".into());
    }
    let replay_db = Arc::new(DurableState::open(&replay_db_path)?);
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let db_meta = std::fs::symlink_metadata(&replay_db_path)
            .map_err(|_| "POLICY_HSM_BRIDGE_STATE_DB_METADATA_FAILED")?;
        let parent = replay_db_path
            .parent()
            .ok_or("POLICY_HSM_BRIDGE_STATE_DB_PARENT_REQUIRED")?;
        let parent_meta = std::fs::metadata(parent)
            .map_err(|_| "POLICY_HSM_BRIDGE_STATE_DB_PARENT_METADATA_FAILED")?;
        if db_meta.file_type().is_symlink()
            || !db_meta.is_file()
            || db_meta.mode() & 0o077 != 0
            || db_meta.uid() != unsafe { libc::geteuid() }
            || !parent_meta.is_dir()
            || parent_meta.mode() & 0o077 != 0
            || parent_meta.uid() != unsafe { libc::geteuid() }
        {
            return Err("POLICY_HSM_BRIDGE_STATE_DB_PERMISSIONS_INVALID".into());
        }
    }
    let signer = Pkcs11Ed25519PolicySigner::from_env()?;
    let key_id = signer.key_id_hex();
    let state = Arc::new(AppState {
        signer: Arc::new(signer),
        provider_id,
        key_id,
        evidence_ref,
        allowed_client_sans,
        replay_db,
        inflight: Semaphore::new(8),
    });
    Ok((state, listen, tls))
}

fn matches_allowed_client_san(identity: &VerifiedClientCert, expected: &str) -> bool {
    // Client authorization is intentionally based on Subject Alternative Names only.
    // Do not treat the legacy Common Name as an identity SAN.
    let target = expected.trim().to_ascii_lowercase();
    identity
        .dns_sans
        .iter()
        .any(|name| name.trim().to_ascii_lowercase() == target)
        || identity
            .ip_sans
            .iter()
            .any(|address| address.trim().to_ascii_lowercase() == target)
}

fn authorized(state: &AppState, cert: Option<&VerifiedClientCert>) -> bool {
    cert.is_some_and(|identity| {
        state
            .allowed_client_sans
            .iter()
            .any(|san| matches_allowed_client_san(identity, san))
    })
}

async fn health() -> (StatusCode, Json<serde_json::Value>) {
    (StatusCode::OK, Json(serde_json::json!({"status":"ok"})))
}

async fn key_handler(
    State(state): State<Arc<AppState>>,
    cert: Option<Extension<VerifiedClientCert>>,
) -> (StatusCode, Json<serde_json::Value>) {
    if !authorized(&state, cert.as_ref().map(|v| &v.0)) {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({"error":"CLIENT_IDENTITY_NOT_AUTHORIZED"})),
        );
    }
    let metadata = KeyMetadata {
        provider_id: state.provider_id.clone(),
        key_id: state.key_id.clone(),
        algorithm: "Ed25519",
        public_key_hex: hex::encode(state.signer.public_key_bytes()),
        hardware_backed: true,
        exportable: false,
        attestation_evidence_ref: state.evidence_ref.clone(),
    };
    (
        StatusCode::OK,
        Json(serde_json::to_value(metadata).unwrap_or_default()),
    )
}

async fn sign_handler(
    State(state): State<Arc<AppState>>,
    cert: Option<Extension<VerifiedClientCert>>,
    body: Bytes,
) -> (StatusCode, Json<serde_json::Value>) {
    if !authorized(&state, cert.as_ref().map(|v| &v.0)) {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({"error":"CLIENT_IDENTITY_NOT_AUTHORIZED"})),
        );
    }
    let Ok(_permit) = state.inflight.try_acquire() else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({"error":"SIGNING_CAPACITY_EXHAUSTED"})),
        );
    };
    if body.is_empty() || body.len() > MAX_MESSAGE_BYTES * 2 {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(serde_json::json!({"error":"REQUEST_SIZE_INVALID"})),
        );
    }
    let parsed: SignRequest = match serde_json::from_slice(&body) {
        Ok(value) => value,
        Err(_) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({"error":"REQUEST_INVALID"})),
            )
        }
    };
    if uuid::Uuid::parse_str(&parsed.request_id).is_err() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"error":"REQUEST_ID_INVALID"})),
        );
    }
    let message = match base64::engine::general_purpose::STANDARD.decode(&parsed.message_base64) {
        Ok(value) if !value.is_empty() && value.len() <= MAX_MESSAGE_BYTES => value,
        _ => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({"error":"MESSAGE_INVALID"})),
            )
        }
    };
    if base64::engine::general_purpose::STANDARD.encode(&message) != parsed.message_base64 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"error":"MESSAGE_ENCODING_INVALID"})),
        );
    }
    if let Err(reason) = state
        .replay_db
        .reserve_policy_hsm_request_id(&parsed.request_id, &chrono::Utc::now().to_rfc3339())
    {
        let status = if reason == "POLICY_HSM_BRIDGE_REQUEST_REPLAYED" {
            StatusCode::CONFLICT
        } else {
            StatusCode::SERVICE_UNAVAILABLE
        };
        return (status, Json(serde_json::json!({"error":reason})));
    }
    match state.signer.sign(&message) {
        Ok(signature) => (
            StatusCode::OK,
            Json(
                serde_json::to_value(SignResponse {
                    signature_base64: base64::engine::general_purpose::STANDARD.encode(signature),
                })
                .unwrap_or_default(),
            ),
        ),
        Err(_) => (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({"error":"HARDWARE_SIGNING_FAILED"})),
        ),
    }
}

fn router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/healthz", get(health))
        .route("/v1/key", get(key_handler))
        .route("/v1/sign", post(sign_handler))
        .layer(DefaultBodyLimit::max(MAX_MESSAGE_BYTES * 2))
        .with_state(state)
}

#[tokio::main]
async fn main() {
    if let Err(error) = run().await {
        eprintln!("POLICY_HSM_BRIDGE_FATAL: {error}");
        std::process::exit(1);
    }
}

async fn run() -> Result<(), String> {
    harden_process()?;
    let (state, listen, tls) = load_state()?;
    serve_router(&listen, router(state), Some(&tls)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::{to_bytes, Body};
    use ed25519_dalek::{Signer, SigningKey};
    use hyper::body::Incoming;
    use hyper::http::Request;
    use hyper_util::rt::{TokioExecutor, TokioIo};
    use hyper_util::server::conn::auto::Builder as HyperServerBuilder;
    use hyper_util::service::TowerToHyperService;
    use sha2::Digest;
    use tokio::net::TcpListener;
    use tokio_rustls::TlsAcceptor;
    use tower::ServiceExt;

    struct TestOnlySigner(SigningKey);

    impl PolicySigner for TestOnlySigner {
        fn public_key_bytes(&self) -> [u8; 32] {
            self.0.verifying_key().to_bytes()
        }

        fn sign(&self, message: &[u8]) -> Result<Vec<u8>, String> {
            Ok(self.0.sign(message).to_bytes().to_vec())
        }
    }

    #[test]
    fn attestation_evidence_reference_rejects_templates_and_malformed_values() {
        let invalid_values = vec![
            "REPLACE_WITH_VERIFIED_VENDOR_EVIDENCE_REFERENCE".to_string(),
            "todo: collect vendor evidence".to_string(),
            "TBD".to_string(),
            "example-evidence".to_string(),
            "test-only-evidence".to_string(),
            "bad\nreference".to_string(),
            "x".repeat(513),
        ];
        for invalid in invalid_values {
            assert!(validate_attestation_evidence_ref(invalid).is_err());
        }
        assert_eq!(
            validate_attestation_evidence_ref("vendor-audit://evidence/wayones-2026-001".into())
                .unwrap(),
            "vendor-audit://evidence/wayones-2026-001"
        );
    }
    fn test_state() -> (Arc<AppState>, tempfile::TempDir) {
        let directory = tempfile::tempdir().expect("temporary test directory");
        let state_db = Arc::new(
            DurableState::open(&directory.path().join("bridge-test.sqlite"))
                .expect("test durable state"),
        );
        let state = Arc::new(AppState {
            signer: Arc::new(TestOnlySigner(SigningKey::from_bytes(&[7u8; 32]))),
            provider_id: "test-only-provider".into(),
            key_id: "test-only-key".into(),
            evidence_ref: "test-only-evidence".into(),
            allowed_client_sans: vec!["wayones-policy-attestor-test-client".into()],
            replay_db: state_db,
            inflight: Semaphore::new(8),
        });
        (state, directory)
    }

    fn authorized_test_identity() -> VerifiedClientCert {
        VerifiedClientCert {
            dns_sans: vec!["wayones-policy-attestor-test-client".into()],
            ip_sans: vec![],
            common_names: vec![],
        }
    }

    #[test]
    fn bridge_client_authorization_requires_exact_subject_alternative_name() {
        let expected = "wayones-policy-attestor-test-client";
        let san_identity = VerifiedClientCert {
            dns_sans: vec![expected.to_ascii_uppercase()],
            ip_sans: vec![],
            common_names: vec!["unrelated-cn".into()],
        };
        assert!(matches_allowed_client_san(&san_identity, expected));

        let common_name_only = VerifiedClientCert {
            dns_sans: vec![],
            ip_sans: vec![],
            common_names: vec![expected.into()],
        };
        assert!(!matches_allowed_client_san(&common_name_only, expected));

        let suffix_mismatch = VerifiedClientCert {
            dns_sans: vec![format!("{expected}.attacker.invalid")],
            ip_sans: vec![],
            common_names: vec![],
        };
        assert!(!matches_allowed_client_san(&suffix_mismatch, expected));
    }

    async fn call_router(
        app: Router,
        method: &str,
        path: &str,
        body: &'static str,
        identity: Option<VerifiedClientCert>,
    ) -> (StatusCode, Vec<u8>) {
        let mut builder = Request::builder().method(method).uri(path);
        if method == "POST" {
            builder = builder.header("content-type", "application/json");
        }
        let mut request = builder.body(Body::from(body)).expect("request");
        if let Some(cert) = identity {
            request.extensions_mut().insert(cert);
        }
        let response = app.oneshot(request).await.expect("router response");
        let status = response.status();
        let bytes = to_bytes(response.into_body(), MAX_MESSAGE_BYTES * 2)
            .await
            .expect("response body");
        (status, bytes.to_vec())
    }

    fn issue_test_leaf(
        ca: &rcgen::Certificate,
        ca_key: &rcgen::KeyPair,
        sans: Vec<String>,
    ) -> (String, String) {
        let key = rcgen::KeyPair::generate().expect("leaf key");
        let mut params = rcgen::CertificateParams::new(sans).expect("leaf params");
        params.distinguished_name = rcgen::DistinguishedName::new();
        params.distinguished_name.push(
            rcgen::DnType::CommonName,
            "WAYONES Disposable mTLS Test Leaf",
        );
        params.extended_key_usages = vec![
            rcgen::ExtendedKeyUsagePurpose::ServerAuth,
            rcgen::ExtendedKeyUsagePurpose::ClientAuth,
        ];
        let cert = params.signed_by(&key, ca, ca_key).expect("signed leaf");
        (cert.pem(), key.serialize_pem())
    }

    async fn spawn_live_mtls_server(
        app: Router,
        server_cert_pem: &str,
        server_key_pem: &str,
        client_ca_pem: &str,
    ) -> (String, tokio::task::JoinHandle<()>, tempfile::TempDir) {
        let dir = tempfile::tempdir().expect("tls material dir");
        let cert_path = dir.path().join("server.pem");
        let key_path = dir.path().join("server.key");
        let ca_path = dir.path().join("client-ca.pem");
        std::fs::write(&cert_path, server_cert_pem).unwrap();
        std::fs::write(&key_path, server_key_pem).unwrap();
        std::fs::write(&ca_path, client_ca_pem).unwrap();

        let tls = TlsMaterialPaths {
            cert_pem_path: cert_path,
            key_pem_path: key_path,
            client_ca_pem_path: Some(ca_path),
        };
        let server_config = Arc::new(
            wayones_custody_signer::api::build_rustls_server_config(&tls)
                .expect("mTLS server config"),
        );
        // Keep the temporary certificate files alive until the server task exits.
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!(
            "https://localhost:{}",
            listener.local_addr().unwrap().port()
        );
        let acceptor = TlsAcceptor::from(server_config);
        let task = tokio::spawn(async move {
            loop {
                let Ok((tcp, _)) = listener.accept().await else {
                    break;
                };
                let acceptor = acceptor.clone();
                let app = app.clone();
                tokio::spawn(async move {
                    if let Ok(tls_stream) = acceptor.accept(tcp).await {
                        let verified_cert = tls_stream
                            .get_ref()
                            .1
                            .peer_certificates()
                            .and_then(|certs| certs.first())
                            .and_then(|leaf| {
                                wayones_custody_signer::transport::extract_verified_cert_sans(
                                    leaf.as_ref(),
                                )
                                .ok()
                            });
                        let svc = app.map_request(move |mut req: hyper::Request<Incoming>| {
                            if let Some(ref cert) = verified_cert {
                                req.extensions_mut().insert(cert.clone());
                            }
                            req
                        });
                        let io = TokioIo::new(tls_stream);
                        let hyper_svc = TowerToHyperService::new(svc);
                        let _ = HyperServerBuilder::new(TokioExecutor::new())
                            .serve_connection(io, hyper_svc)
                            .await;
                    }
                });
            }
        });
        (address, task, dir)
    }

    fn test_ca_and_leafs() -> (String, String, String, String, String) {
        let mut ca_params =
            rcgen::CertificateParams::new(vec!["wayones-test-ca".to_string()]).unwrap();
        ca_params.is_ca = rcgen::IsCa::Ca(rcgen::BasicConstraints::Unconstrained);
        ca_params.distinguished_name = rcgen::DistinguishedName::new();
        ca_params.distinguished_name.push(
            rcgen::DnType::CommonName,
            "WAYONES Disposable mTLS Test Root",
        );
        let ca_key = rcgen::KeyPair::generate().unwrap();
        let ca_cert = ca_params.self_signed(&ca_key).unwrap();
        let ca_pem = ca_cert.pem();
        let (server_cert, server_key) = issue_test_leaf(
            &ca_cert,
            &ca_key,
            vec!["localhost".into(), "127.0.0.1".into()],
        );
        let (client_cert, client_key) = issue_test_leaf(
            &ca_cert,
            &ca_key,
            vec!["wayones-policy-attestor-test-client".into()],
        );
        (ca_pem, server_cert, server_key, client_cert, client_key)
    }

    #[tokio::test]
    async fn live_tcp_mtls_listener_authenticates_client_and_routes_signed_request() {
        let (ca_pem, server_cert, server_key, client_cert, client_key) = test_ca_and_leafs();
        let (state, _directory) = test_state();
        let (endpoint, server, _tls_dir) =
            spawn_live_mtls_server(router(state), &server_cert, &server_key, &ca_pem).await;

        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        let root = reqwest::Certificate::from_pem(ca_pem.as_bytes()).unwrap();
        let identity_pem = format!("{client_cert}\n{client_key}");
        let identity = reqwest::Identity::from_pem(identity_pem.as_bytes()).unwrap();
        let client = reqwest::Client::builder()
            .add_root_certificate(root)
            .identity(identity)
            .build()
            .unwrap();

        let metadata = client
            .get(format!("{endpoint}/v1/key"))
            .send()
            .await
            .expect("live mTLS metadata request");
        assert_eq!(metadata.status(), reqwest::StatusCode::OK);
        let metadata: serde_json::Value = metadata.json().await.unwrap();
        assert_eq!(metadata["providerId"], "test-only-provider");
        assert_eq!(metadata["keyId"], "test-only-key");

        let signed = client
            .post(format!("{endpoint}/v1/sign"))
            .json(&serde_json::json!({
                "requestId": "00000000-0000-4000-8000-000000000003",
                "messageBase64": "d2F5b25lcy10ZXN0LW1lc3NhZ2U="
            }))
            .send()
            .await
            .expect("live mTLS signing request");
        assert_eq!(signed.status(), reqwest::StatusCode::OK);
        let response: SignResponse = signed.json().await.unwrap();
        let signature = base64::engine::general_purpose::STANDARD
            .decode(response.signature_base64)
            .unwrap();
        let test_key = SigningKey::from_bytes(&[7u8; 32]);
        test_key
            .verifying_key()
            .verify_strict(
                b"wayones-test-message",
                &ed25519_dalek::Signature::from_slice(&signature).unwrap(),
            )
            .expect("live mTLS signature verifies");
        server.abort();
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn node_https_client_completes_live_mtls_metadata_and_signing_roundtrip() {
        let (ca_pem, server_cert, server_key, client_cert, client_key) = test_ca_and_leafs();
        let (state, _state_dir) = test_state();
        let (endpoint, server, tls_dir) =
            spawn_live_mtls_server(router(state), &server_cert, &server_key, &ca_pem).await;

        let cert_path = tls_dir.path().join("client.pem");
        let key_path = tls_dir.path().join("client.key");
        let ca_path = tls_dir.path().join("ca.pem");
        let server_cert_path = tls_dir.path().join("server.pem");
        std::fs::write(&cert_path, &client_cert).unwrap();
        std::fs::write(&key_path, &client_key).unwrap();
        std::fs::write(&ca_path, &ca_pem).unwrap();
        std::fs::write(&server_cert_path, &server_cert).unwrap();

        let cert_der = server_cert
            .lines()
            .filter(|line| !line.starts_with("-----"))
            .collect::<String>();
        let cert_der = base64::engine::general_purpose::STANDARD
            .decode(cert_der)
            .unwrap();
        let fingerprint = hex::encode(sha2::Sha256::digest(&cert_der));
        let public_key_hex = hex::encode(
            SigningKey::from_bytes(&[7u8; 32])
                .verifying_key()
                .to_bytes(),
        );
        let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../..")
            .canonicalize()
            .unwrap();

        let node_script = r#"
          import { readFileSync } from 'node:fs';
          import { X509Certificate } from 'node:crypto';
          import { createPublicKey, verify } from 'node:crypto';
          import { Pkcs11BridgeSigningProvider } from './src/lib/custody/pkcs11-bridge-signing-provider.ts';
          const serverCertificate = new X509Certificate(readFileSync(process.env.WAYONES_TEST_SERVER_CERT));
          const rootCertificate = new X509Certificate(readFileSync(process.env.WAYONES_TEST_CA));
          if (!serverCertificate.verify(rootCertificate.publicKey)) throw new Error('test server certificate CA signature invalid');
          const provider = new Pkcs11BridgeSigningProvider({
            endpoint: process.env.WAYONES_TEST_ENDPOINT,
            clientCertificatePem: readFileSync(process.env.WAYONES_TEST_CLIENT_CERT),
            clientPrivateKeyPem: readFileSync(process.env.WAYONES_TEST_CLIENT_KEY),
            trustedServerCaPem: readFileSync(process.env.WAYONES_TEST_CA),
            expectedServerFingerprint256: process.env.WAYONES_TEST_SERVER_FP,
            expectedProviderId: 'test-only-provider',
            expectedKeyId: 'test-only-key',
            expectedPublicKeyHex: process.env.WAYONES_TEST_PUBLIC_KEY,
          });
          const metadata = await provider.getKeyMetadata();
          if (metadata.providerId !== 'test-only-provider') throw new Error('metadata mismatch');
          const message = Buffer.from('wayones-node-live-mtls-signing');
          const signature = Buffer.from(await provider.sign(message));
          const spki = Buffer.concat([
            Buffer.from('302a300506032b6570032100', 'hex'),
            Buffer.from(process.env.WAYONES_TEST_PUBLIC_KEY, 'hex'),
          ]);
          const publicKey = createPublicKey({ key: spki, format: 'der', type: 'spki' });
          if (!verify(null, message, publicKey, signature)) throw new Error('signature invalid');
          const badPinProvider = new Pkcs11BridgeSigningProvider({
            endpoint: process.env.WAYONES_TEST_ENDPOINT,
            clientCertificatePem: readFileSync(process.env.WAYONES_TEST_CLIENT_CERT),
            clientPrivateKeyPem: readFileSync(process.env.WAYONES_TEST_CLIENT_KEY),
            trustedServerCaPem: Buffer.concat([
              readFileSync(process.env.WAYONES_TEST_CA),
              readFileSync(process.env.WAYONES_TEST_SERVER_CERT),
            ]),
            expectedServerFingerprint256: '0'.repeat(64),
            expectedProviderId: 'test-only-provider',
            expectedKeyId: 'test-only-key',
            expectedPublicKeyHex: process.env.WAYONES_TEST_PUBLIC_KEY,
          });
          let rejectedBadPin = false;
          try { await badPinProvider.getKeyMetadata(); } catch { rejectedBadPin = true; }
          if (!rejectedBadPin) throw new Error('server certificate pin mismatch was accepted');
          process.stdout.write('NODE_LIVE_MTLS_OK');
        "#;
        let output = std::process::Command::new("node")
            .args(["--import", "tsx", "--input-type=module", "-e", node_script])
            .current_dir(repo_root)
            .env("WAYONES_TEST_ENDPOINT", &endpoint)
            .env("WAYONES_TEST_CLIENT_CERT", &cert_path)
            .env("WAYONES_TEST_CLIENT_KEY", &key_path)
            .env("WAYONES_TEST_CA", &ca_path)
            .env("WAYONES_TEST_SERVER_CERT", &server_cert_path)
            .env("WAYONES_TEST_SERVER_FP", fingerprint)
            .env("WAYONES_TEST_PUBLIC_KEY", public_key_hex)
            .output()
            .expect("launch Node HTTPS integration client");
        server.abort();
        assert!(
            output.status.success(),
            "Node mTLS client failed: stdout={} stderr={}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(String::from_utf8_lossy(&output.stdout).contains("NODE_LIVE_MTLS_OK"));
    }

    #[tokio::test]
    async fn live_tcp_mtls_listener_rejects_client_without_trusted_certificate() {
        let (ca_pem, server_cert, server_key, _client_cert, _client_key) = test_ca_and_leafs();
        let (state, _directory) = test_state();
        let (endpoint, server, _tls_dir) =
            spawn_live_mtls_server(router(state), &server_cert, &server_key, &ca_pem).await;
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        let root = reqwest::Certificate::from_pem(ca_pem.as_bytes()).unwrap();
        let client = reqwest::Client::builder()
            .add_root_certificate(root)
            .build()
            .unwrap();
        let result = client.get(format!("{endpoint}/v1/key")).send().await;
        assert!(
            result.is_err(),
            "mTLS server must reject missing client certificate"
        );
        server.abort();
    }

    #[tokio::test]
    async fn test_only_signer_serves_metadata_and_valid_ed25519_signatures() {
        let (state, _directory) = test_state();
        let app = router(state);
        let identity = authorized_test_identity();
        let (status, metadata) =
            call_router(app.clone(), "GET", "/v1/key", "", Some(identity.clone())).await;
        assert_eq!(status, StatusCode::OK);
        let metadata: serde_json::Value = serde_json::from_slice(&metadata).unwrap();
        assert_eq!(metadata["providerId"], "test-only-provider");
        assert_eq!(metadata["hardwareBacked"], true);
        assert_eq!(metadata["exportable"], false);

        let payload = r#"{"requestId":"00000000-0000-4000-8000-000000000001","messageBase64":"d2F5b25lcy10ZXN0LW1lc3NhZ2U="}"#;
        let (status, response) =
            call_router(app, "POST", "/v1/sign", payload, Some(identity)).await;
        assert_eq!(status, StatusCode::OK);
        let response: SignResponse = serde_json::from_slice(&response).unwrap();
        let signature = base64::engine::general_purpose::STANDARD
            .decode(response.signature_base64)
            .unwrap();
        let test_key = SigningKey::from_bytes(&[7u8; 32]);
        let signature = ed25519_dalek::Signature::from_slice(&signature).unwrap();
        test_key
            .verifying_key()
            .verify_strict(b"wayones-test-message", &signature)
            .expect("signature must verify");
    }

    #[tokio::test]
    async fn bridge_rejects_missing_or_unallowlisted_client_identity() {
        let (state, _directory) = test_state();
        let app = router(state);
        let (status, _) = call_router(app.clone(), "GET", "/v1/key", "", None).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        let wrong = VerifiedClientCert {
            dns_sans: vec!["attacker.invalid".into()],
            ip_sans: vec![],
            common_names: vec![],
        };
        let (status, _) = call_router(app, "GET", "/v1/key", "", Some(wrong)).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn bridge_replay_guard_persists_request_id_and_rejects_replay() {
        let (state, directory) = test_state();
        let app = router(state.clone());
        let payload = r#"{"requestId":"00000000-0000-4000-8000-000000000002","messageBase64":"d2F5b25lcy10ZXN0LW1lc3NhZ2U="}"#;
        let identity = authorized_test_identity();
        let (first, _) = call_router(
            app.clone(),
            "POST",
            "/v1/sign",
            payload,
            Some(identity.clone()),
        )
        .await;
        assert_eq!(first, StatusCode::OK);
        drop(app);
        drop(state);

        let reopened = Arc::new(
            DurableState::open(&directory.path().join("bridge-test.sqlite"))
                .expect("reopen durable state"),
        );
        let state = Arc::new(AppState {
            signer: Arc::new(TestOnlySigner(SigningKey::from_bytes(&[7u8; 32]))),
            provider_id: "test-only-provider".into(),
            key_id: "test-only-key".into(),
            evidence_ref: "test-only-evidence".into(),
            allowed_client_sans: vec!["wayones-policy-attestor-test-client".into()],
            replay_db: reopened,
            inflight: Semaphore::new(8),
        });
        let (replayed, _) =
            call_router(router(state), "POST", "/v1/sign", payload, Some(identity)).await;
        assert_eq!(replayed, StatusCode::CONFLICT);
    }

    #[tokio::test]
    async fn bridge_rejects_malformed_payloads_without_signing() {
        let (state, _directory) = test_state();
        let (status, _) = call_router(
            router(state),
            "POST",
            "/v1/sign",
            r#"{"requestId":"not-a-uuid","messageBase64":"AQ=="}"#,
            Some(authorized_test_identity()),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
    }

    #[test]
    fn bridge_request_rejects_unknown_json_fields() {
        let parsed = serde_json::from_str::<SignRequest>(
            r#"{"requestId":"00000000-0000-4000-8000-000000000001","messageBase64":"AQ==","extra":"no"}"#,
        );
        assert!(parsed.is_err());
    }

    #[test]
    fn bridge_request_requires_uuid_and_canonical_base64() {
        assert!(uuid::Uuid::parse_str("not-a-uuid").is_err());
        let decoded = base64::engine::general_purpose::STANDARD
            .decode("AQ==")
            .unwrap();
        assert_eq!(
            base64::engine::general_purpose::STANDARD.encode(decoded),
            "AQ=="
        );
        assert!(base64::engine::general_purpose::STANDARD
            .decode("AQ=")
            .is_err());
    }
}
