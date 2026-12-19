use std::collections::HashSet;
use std::path::PathBuf;

use zeroize::{Zeroize, ZeroizeOnDrop};

#[derive(Clone, Zeroize, ZeroizeOnDrop)]
pub struct SecretHexString {
    pub value: String,
}

impl std::fmt::Debug for SecretHexString {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("[REDACTED]")
    }
}

#[derive(Clone, Debug)]
pub struct PeerEndpointConfig {
    pub party_index: u8,
    pub base_url: String,
}

#[derive(Clone, Debug)]
pub struct TlsMaterialPaths {
    pub cert_pem_path: PathBuf,
    pub key_pem_path: PathBuf,
    pub client_ca_pem_path: Option<PathBuf>,
}

#[derive(Clone)]
pub struct GatewayConfig {
    pub listen_addr: String,
    pub hmac_secret: SecretHexString,
    pub peer_auth_secret: SecretHexString,
    pub allowed_key_ids: Vec<String>,
    pub peers: Vec<PeerEndpointConfig>,
    pub threshold_required: u8,
    pub max_timestamp_drift_secs: i64,
    pub max_body_bytes: usize,
    pub state_db_path: PathBuf,
    pub tls: Option<TlsMaterialPaths>,
    pub allow_insecure_http_loopback: bool,
    pub production_mode: bool,
}

impl GatewayConfig {
    pub fn validate(&self) -> Result<(), String> {
        if self.hmac_secret.value.trim().len() < 32 {
            return Err("CUSTODY_GATEWAY_HMAC_SECRET_TOO_WEAK".to_string());
        }
        if self.peer_auth_secret.value.trim().len() < 32 {
            return Err("CUSTODY_PEER_AUTH_SECRET_TOO_WEAK".to_string());
        }
        if self.allowed_key_ids.is_empty() {
            return Err("CUSTODY_GATEWAY_ALLOWED_KEY_IDS_EMPTY".to_string());
        }
        if self.threshold_required < 2 {
            return Err("CUSTODY_GATEWAY_THRESHOLD_MUST_BE_AT_LEAST_2".to_string());
        }
        if self.peers.len() < usize::from(self.threshold_required) {
            return Err("CUSTODY_GATEWAY_INSUFFICIENT_PEERS_CONFIGURED".to_string());
        }
        let mut seen_idx = HashSet::new();
        let mut seen_urls = HashSet::new();
        for peer in &self.peers {
            if peer.party_index == 0 || !seen_idx.insert(peer.party_index) {
                return Err("CUSTODY_GATEWAY_DUPLICATE_OR_ZERO_PEER_INDEX".to_string());
            }
            let norm = peer.base_url.trim().trim_end_matches('/').to_lowercase();
            if !seen_urls.insert(norm.clone()) {
                return Err("CUSTODY_GATEWAY_DUPLICATE_PEER_URL".to_string());
            }
            if self.production_mode {
                if !norm.starts_with("https://") {
                    return Err("CUSTODY_PRODUCTION_REQUIRES_HTTPS_PEERS".to_string());
                }
            } else if !self.allow_insecure_http_loopback && !norm.starts_with("https://") {
                return Err("CUSTODY_PEER_URL_MUST_BE_HTTPS".to_string());
            }
        }
        if self.production_mode {
            if self.allow_insecure_http_loopback {
                return Err("CUSTODY_PRODUCTION_FORBIDS_INSECURE_HTTP".to_string());
            }
            let tls = self
                .tls
                .as_ref()
                .ok_or_else(|| "CUSTODY_PRODUCTION_REQUIRES_GATEWAY_TLS".to_string())?;
            if tls.client_ca_pem_path.is_none() {
                return Err("CUSTODY_PRODUCTION_REQUIRES_MTLS_CLIENT_CA".to_string());
            }
        }
        Ok(())
    }
}

#[derive(Clone)]
pub struct PeerDaemonConfig {
    pub party_index: u8,
    pub listen_addr: String,
    pub peer_auth_secret: SecretHexString,
    pub share_dir: PathBuf,
    pub allowed_key_ids: Vec<String>,
    pub state_db_path: PathBuf,
    pub tls: Option<TlsMaterialPaths>,
    pub production_mode: bool,
}

impl PeerDaemonConfig {
    pub fn validate(&self) -> Result<(), String> {
        if self.party_index == 0 {
            return Err("CUSTODY_PEER_PARTY_INDEX_ZERO".to_string());
        }
        if self.peer_auth_secret.value.trim().len() < 32 {
            return Err("CUSTODY_PEER_AUTH_SECRET_TOO_WEAK".to_string());
        }
        if self.allowed_key_ids.is_empty() {
            return Err("CUSTODY_PEER_ALLOWED_KEY_IDS_EMPTY".to_string());
        }
        if self.production_mode {
            let tls = self
                .tls
                .as_ref()
                .ok_or_else(|| "CUSTODY_PRODUCTION_REQUIRES_PEER_TLS".to_string())?;
            if tls.client_ca_pem_path.is_none() {
                return Err("CUSTODY_PRODUCTION_REQUIRES_PEER_MTLS_CLIENT_CA".to_string());
            }
        }
        Ok(())
    }
}
