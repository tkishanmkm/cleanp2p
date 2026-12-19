use std::collections::{BTreeMap, HashSet};
use std::path::PathBuf;

use ed25519_dalek::SigningKey;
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

pub fn ed25519_pubkey_hex_from_seed_hex(seed_hex: &str) -> Result<String, String> {
    let clean = seed_hex.trim().trim_start_matches("0x").trim_start_matches("0X");
    let raw = hex::decode(clean).map_err(|_| "ED25519_SEED_INVALID_HEX".to_string())?;
    if raw.len() != 32 {
        return Err("ED25519_SEED_MUST_BE_32_BYTES".to_string());
    }
    let mut seed = [0u8; 32];
    seed.copy_from_slice(&raw);
    let sk = SigningKey::from_bytes(&seed);
    seed.zeroize();
    Ok(hex::encode(sk.verifying_key().to_bytes()))
}

pub fn secp256k1_pubkey_hex_from_priv_hex(priv_hex: &str) -> Result<String, String> {
    let clean = priv_hex.trim().trim_start_matches("0x").trim_start_matches("0X");
    let raw = hex::decode(clean).map_err(|_| "SECP256K1_PRIV_INVALID_HEX".to_string())?;
    if raw.len() != 32 {
        return Err("SECP256K1_PRIV_MUST_BE_32_BYTES".to_string());
    }
    let sk = k256::SecretKey::from_slice(&raw)
        .map_err(|_| "SECP256K1_PRIV_INVALID_SCALAR".to_string())?;
    let pk = sk.public_key();
    Ok(hex::encode(pk.to_sec1_bytes()))
}

#[derive(Clone, Debug)]
pub struct PeerEndpointConfig {
    pub party_index: u8,
    pub base_url: String,
    pub ed25519_pubkey_hex: String,
    pub box_pubkey_hex: String,
    pub expected_tls_san: Option<String>,
}

#[derive(Clone, Debug)]
pub struct TrustedPeerIdentity {
    pub party_index: u8,
    pub ed25519_pubkey_hex: String,
    pub box_pubkey_hex: String,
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
    pub gateway_ed25519_signing_key_hex: SecretHexString,
    pub trusted_attestor_pubkeys: BTreeMap<String, String>,
    pub revoked_attestation_ids: HashSet<String>,
    pub allowed_key_ids: Vec<String>,
    pub peers: Vec<PeerEndpointConfig>,
    pub threshold_required: u8,
    pub max_timestamp_drift_secs: i64,
    pub max_body_bytes: usize,
    pub state_db_path: PathBuf,
    pub tls: Option<TlsMaterialPaths>,
    pub expected_client_sans: Vec<String>,
    pub allow_insecure_http_loopback: bool,
    pub production_mode: bool,
}

impl GatewayConfig {
    pub fn validate(&self) -> Result<(), String> {
        if self.hmac_secret.value.trim().len() < 32 {
            return Err("CUSTODY_GATEWAY_HMAC_SECRET_TOO_WEAK".to_string());
        }
        let gw_pub = ed25519_pubkey_hex_from_seed_hex(&self.gateway_ed25519_signing_key_hex.value)
            .map_err(|_| "CUSTODY_GATEWAY_ED25519_KEY_INVALID".to_string())?;

        if self.trusted_attestor_pubkeys.is_empty() {
            return Err("CUSTODY_ATTESTOR_PUBKEYS_NOT_CONFIGURED".to_string());
        }
        for (kid, pk) in &self.trusted_attestor_pubkeys {
            if kid.trim().is_empty() {
                return Err("CUSTODY_ATTESTOR_KEY_ID_EMPTY".to_string());
            }
            let b = hex::decode(pk.trim()).map_err(|_| "CUSTODY_ATTESTOR_PUBKEY_INVALID_HEX")?;
            if b.len() != 32 {
                return Err("CUSTODY_ATTESTOR_PUBKEY_MUST_BE_32_BYTES".to_string());
            }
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
        let mut seen_ed_pks = HashSet::new();
        let mut seen_box_pks = HashSet::new();
        let mut seen_sans = HashSet::new();

        for peer in &self.peers {
            if peer.party_index == 0 || !seen_idx.insert(peer.party_index) {
                return Err("CUSTODY_GATEWAY_DUPLICATE_OR_ZERO_PEER_INDEX".to_string());
            }
            let norm = peer.base_url.trim().trim_end_matches('/').to_lowercase();
            if !seen_urls.insert(norm.clone()) {
                return Err("CUSTODY_GATEWAY_DUPLICATE_PEER_URL".to_string());
            }
            let pk_norm = peer.ed25519_pubkey_hex.trim().to_lowercase();
            if hex::decode(&pk_norm).map(|b| b.len()).unwrap_or(0) != 32 {
                return Err("CUSTODY_PEER_ED25519_PUBKEY_INVALID".to_string());
            }
            if pk_norm == gw_pub {
                return Err("CUSTODY_IDENTITY_KEY_REUSE_FORBIDDEN".to_string());
            }
            if !seen_ed_pks.insert(pk_norm) {
                return Err("CUSTODY_DUPLICATE_PEER_ED25519_PUBKEY".to_string());
            }
            let box_norm = peer.box_pubkey_hex.trim().to_lowercase();
            if hex::decode(&box_norm).map(|b| b.len()).unwrap_or(0) != 33 {
                return Err("CUSTODY_PEER_BOX_PUBKEY_INVALID".to_string());
            }
            if !seen_box_pks.insert(box_norm) {
                return Err("CUSTODY_DUPLICATE_PEER_BOX_PUBKEY".to_string());
            }
            if self.production_mode {
                if !norm.starts_with("https://") {
                    return Err("CUSTODY_PRODUCTION_REQUIRES_HTTPS_PEERS".to_string());
                }
                let san = peer
                    .expected_tls_san
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| "CUSTODY_PRODUCTION_REQUIRES_PEER_SAN".to_string())?;
                if !seen_sans.insert(san.to_lowercase()) {
                    return Err("CUSTODY_DUPLICATE_PEER_SAN".to_string());
                }
            } else if !self.allow_insecure_http_loopback && !norm.starts_with("https://") {
                return Err("CUSTODY_PEER_URL_MUST_BE_HTTPS".to_string());
            }
        }
        if self.production_mode {
            if self.allow_insecure_http_loopback {
                return Err("CUSTODY_PRODUCTION_FORBIDS_INSECURE_HTTP".to_string());
            }
            if self.state_db_path.as_os_str().is_empty()
                || self.state_db_path.to_string_lossy() == ":memory:"
            {
                return Err("CUSTODY_PRODUCTION_REQUIRES_DURABLE_STATE_DB".to_string());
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
    pub peer_ed25519_signing_key_hex: SecretHexString,
    pub peer_box_privkey_hex: SecretHexString,
    pub trusted_gateway_ed25519_pubkey_hex: String,
    pub expected_gateway_tls_san: Option<String>,
    pub peer_directory: BTreeMap<u8, TrustedPeerIdentity>,
    pub trusted_attestor_pubkeys: BTreeMap<String, String>,
    pub revoked_attestation_ids: HashSet<String>,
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
        let own_ed_pk = ed25519_pubkey_hex_from_seed_hex(&self.peer_ed25519_signing_key_hex.value)
            .map_err(|_| "CUSTODY_PEER_ED25519_KEY_INVALID".to_string())?;
        let own_box_pk = secp256k1_pubkey_hex_from_priv_hex(&self.peer_box_privkey_hex.value)
            .map_err(|_| "CUSTODY_PEER_BOX_PRIVKEY_INVALID".to_string())?;

        let gw_pk = self.trusted_gateway_ed25519_pubkey_hex.trim().to_lowercase();
        if hex::decode(&gw_pk).map(|b| b.len()).unwrap_or(0) != 32 {
            return Err("CUSTODY_TRUSTED_GATEWAY_PUBKEY_INVALID".to_string());
        }
        if gw_pk == own_ed_pk {
            return Err("CUSTODY_PEER_CANNOT_SHARE_GATEWAY_IDENTITY_KEY".to_string());
        }
        if self.trusted_attestor_pubkeys.is_empty() {
            return Err("CUSTODY_ATTESTOR_PUBKEYS_NOT_CONFIGURED".to_string());
        }
        if self.allowed_key_ids.is_empty() {
            return Err("CUSTODY_PEER_ALLOWED_KEY_IDS_EMPTY".to_string());
        }

        if let Some(self_entry) = self.peer_directory.get(&self.party_index) {
            if !self_entry.ed25519_pubkey_hex.trim().eq_ignore_ascii_case(&own_ed_pk) {
                return Err("CUSTODY_PEER_DIRECTORY_ED25519_MISMATCH".to_string());
            }
            if !self_entry.box_pubkey_hex.trim().eq_ignore_ascii_case(&own_box_pk) {
                return Err("CUSTODY_PEER_DIRECTORY_BOX_PK_MISMATCH".to_string());
            }
        }

        if self.production_mode {
            if self.state_db_path.as_os_str().is_empty()
                || self.state_db_path.to_string_lossy() == ":memory:"
            {
                return Err("CUSTODY_PRODUCTION_REQUIRES_DURABLE_STATE_DB".to_string());
            }
            let tls = self
                .tls
                .as_ref()
                .ok_or_else(|| "CUSTODY_PRODUCTION_REQUIRES_PEER_TLS".to_string())?;
            if tls.client_ca_pem_path.is_none() {
                return Err("CUSTODY_PRODUCTION_REQUIRES_PEER_MTLS_CLIENT_CA".to_string());
            }
            if self
                .expected_gateway_tls_san
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .is_none()
            {
                return Err("CUSTODY_PRODUCTION_REQUIRES_GATEWAY_SAN".to_string());
            }
        }
        Ok(())
    }
}
