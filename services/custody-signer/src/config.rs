use std::collections::{BTreeMap, HashSet};
use std::path::PathBuf;

use ed25519_dalek::SigningKey;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::{Zeroize, ZeroizeOnDrop};

use crate::share_store::ShareKeyProtectionMode;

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
    let clean = seed_hex
        .trim()
        .trim_start_matches("0x")
        .trim_start_matches("0X");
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
    let clean = priv_hex
        .trim()
        .trim_start_matches("0x")
        .trim_start_matches("0X");
    let raw = hex::decode(clean).map_err(|_| "SECP256K1_PRIV_INVALID_HEX".to_string())?;
    if raw.len() != 32 {
        return Err("SECP256K1_PRIV_MUST_BE_32_BYTES".to_string());
    }
    let sk = k256::SecretKey::from_slice(&raw)
        .map_err(|_| "SECP256K1_PRIV_INVALID_SCALAR".to_string())?;
    let pk = sk.public_key();
    Ok(hex::encode(pk.to_sec1_bytes()))
}

pub fn extract_url_host(raw_url: &str) -> Result<String, String> {
    let parsed =
        reqwest::Url::parse(raw_url.trim()).map_err(|_| "CUSTODY_PEER_URL_INVALID".to_string())?;
    let host = parsed
        .host_str()
        .map(str::trim)
        .filter(|h| !h.is_empty())
        .ok_or_else(|| "CUSTODY_PEER_URL_MISSING_HOST".to_string())?;
    Ok(host.to_lowercase())
}

#[derive(Clone, Debug)]
pub struct PeerEndpointConfig {
    pub party_index: u8,
    pub base_url: String,
    pub ed25519_pubkey_hex: String,
    pub box_pubkey_hex: String,
    pub expected_tls_san: Option<String>,
}

/// Public, non-secret recipient identity pinned into a durable quarantine outbox.
/// Fingerprints are SHA-256 over decoded public-key bytes, never secret material.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QuarantinePeerIdentitySnapshot {
    pub version: u8,
    pub party_index: u8,
    pub normalized_base_url: String,
    pub ed25519_public_key_sha256: String,
    pub box_public_key_sha256: String,
    pub expected_tls_san: Option<String>,
}

impl QuarantinePeerIdentitySnapshot {
    pub fn from_endpoint(peer: &PeerEndpointConfig) -> Result<Self, String> {
        if peer.party_index == 0 {
            return Err("CUSTODY_QUARANTINE_IDENTITY_PARTY_INDEX_INVALID".to_string());
        }
        let parsed = reqwest::Url::parse(peer.base_url.trim())
            .map_err(|_| "CUSTODY_QUARANTINE_IDENTITY_URL_INVALID".to_string())?;
        if parsed.query().is_some()
            || parsed.fragment().is_some()
            || !parsed.username().is_empty()
            || parsed.password().is_some()
        {
            return Err("CUSTODY_QUARANTINE_IDENTITY_URL_COMPONENT_FORBIDDEN".to_string());
        }
        let mut normalized_base_url = parsed.to_string();
        while normalized_base_url.ends_with('/') {
            normalized_base_url.pop();
        }
        let ed = decode_public_key(
            &peer.ed25519_pubkey_hex,
            32,
            "CUSTODY_QUARANTINE_IDENTITY_ED25519_INVALID",
        )?;
        let bx = decode_public_key(
            &peer.box_pubkey_hex,
            33,
            "CUSTODY_QUARANTINE_IDENTITY_BOX_KEY_INVALID",
        )?;
        let expected_tls_san = peer
            .expected_tls_san
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_ascii_lowercase);
        Ok(Self {
            version: 1,
            party_index: peer.party_index,
            normalized_base_url,
            ed25519_public_key_sha256: hex::encode(Sha256::digest(ed)),
            box_public_key_sha256: hex::encode(Sha256::digest(bx)),
            expected_tls_san,
        })
    }

    pub fn canonical_json(&self) -> Result<String, String> {
        serde_json::to_string(self)
            .map_err(|_| "CUSTODY_QUARANTINE_IDENTITY_SERIALIZE_FAILED".to_string())
    }

    pub fn digest_hex(&self) -> Result<String, String> {
        Ok(hex::encode(Sha256::digest(
            self.canonical_json()?.as_bytes(),
        )))
    }
}

fn decode_public_key(raw: &str, expected_len: usize, error: &str) -> Result<Vec<u8>, String> {
    let clean = raw.trim().trim_start_matches("0x").trim_start_matches("0X");
    let decoded = hex::decode(clean).map_err(|_| error.to_string())?;
    if decoded.len() != expected_len {
        return Err(error.to_string());
    }
    Ok(decoded)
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

pub fn validate_peer_endpoint_set(
    peers: &[PeerEndpointConfig],
    gateway_ed25519_pubkey_hex: &str,
    threshold_required: u8,
    production_mode: bool,
    allow_insecure_http_loopback: bool,
) -> Result<(), String> {
    if peers.len() < usize::from(threshold_required) {
        return Err("CUSTODY_GATEWAY_INSUFFICIENT_PEERS_CONFIGURED".to_string());
    }
    let gw_pub = gateway_ed25519_pubkey_hex.trim().to_lowercase();
    let mut seen_idx = HashSet::new();
    let mut seen_urls = HashSet::new();
    let mut seen_ed_pks = HashSet::new();
    let mut seen_box_pks = HashSet::new();
    let mut seen_sans = HashSet::new();

    for peer in peers {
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

        let host = extract_url_host(&norm)?;
        if production_mode {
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
            // Production peer endpoints must match their pinned TLS SAN hostname (and reject loopback IPs).
            if host == "127.0.0.1"
                || host == "localhost"
                || host == "::1"
                || host != san.to_lowercase()
            {
                return Err("CUSTODY_PEER_ENDPOINT_SAN_MISMATCH".to_string());
            }
        } else {
            if !allow_insecure_http_loopback && !norm.starts_with("https://") {
                return Err("CUSTODY_PEER_URL_MUST_BE_HTTPS".to_string());
            }
            if let Some(san) = peer
                .expected_tls_san
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                if !seen_sans.insert(san.to_lowercase()) {
                    return Err("CUSTODY_DUPLICATE_PEER_SAN".to_string());
                }
                let is_loopback = host == "127.0.0.1" || host == "localhost" || host == "::1";
                if norm.starts_with("https://") && !is_loopback && host != san.to_lowercase() {
                    return Err("CUSTODY_PEER_ENDPOINT_SAN_MISMATCH".to_string());
                }
            }
        }
    }
    Ok(())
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
    pub peer_ca_cert_pem_path: Option<PathBuf>,
    pub peer_client_identity_pem_path: Option<PathBuf>,
    pub expected_client_sans: Vec<String>,
    pub allow_insecure_http_loopback: bool,
    pub enforce_mtls: bool,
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

        validate_peer_endpoint_set(
            &self.peers,
            &gw_pub,
            self.threshold_required,
            self.production_mode,
            self.allow_insecure_http_loopback,
        )?;

        if self.production_mode || self.enforce_mtls {
            let valid_client_sans: Vec<&str> = self
                .expected_client_sans
                .iter()
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .collect();
            if valid_client_sans.is_empty() {
                return Err("CUSTODY_PRODUCTION_REQUIRES_GATEWAY_CLIENT_SANS".to_string());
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
            if self
                .peer_ca_cert_pem_path
                .as_ref()
                .map(|p| p.as_os_str().is_empty())
                .unwrap_or(true)
            {
                return Err("CUSTODY_PRODUCTION_REQUIRES_PEER_CA_CERT".to_string());
            }
            if self
                .peer_client_identity_pem_path
                .as_ref()
                .map(|p| p.as_os_str().is_empty())
                .unwrap_or(true)
            {
                return Err("CUSTODY_PRODUCTION_REQUIRES_PEER_CLIENT_IDENTITY".to_string());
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
    pub key_protection_mode: ShareKeyProtectionMode,
    pub enforce_mtls: bool,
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

        let gw_pk = self
            .trusted_gateway_ed25519_pubkey_hex
            .trim()
            .to_lowercase();
        if hex::decode(&gw_pk).map(|b| b.len()).unwrap_or(0) != 32 {
            return Err("CUSTODY_TRUSTED_GATEWAY_PUBKEY_INVALID".to_string());
        }
        if gw_pk == own_ed_pk {
            return Err("CUSTODY_PEER_CANNOT_SHARE_GATEWAY_IDENTITY_KEY".to_string());
        }
        if self.trusted_attestor_pubkeys.is_empty() {
            return Err("CUSTODY_ATTESTOR_PUBKEYS_NOT_CONFIGURED".to_string());
        }
        for (kid, pk) in &self.trusted_attestor_pubkeys {
            if kid.trim().is_empty() {
                return Err("CUSTODY_ATTESTOR_KEY_ID_EMPTY".to_string());
            }
            if hex::decode(pk.trim()).map(|b| b.len()).unwrap_or(0) != 32 {
                return Err("CUSTODY_ATTESTOR_PUBKEY_MUST_BE_32_BYTES".to_string());
            }
        }
        if self.allowed_key_ids.is_empty() {
            return Err("CUSTODY_PEER_ALLOWED_KEY_IDS_EMPTY".to_string());
        }

        let mut seen_dir_ed = HashSet::new();
        let mut seen_dir_box = HashSet::new();
        for (&idx, entry) in &self.peer_directory {
            if idx == 0 || entry.party_index != idx {
                return Err("CUSTODY_PEER_DIRECTORY_INDEX_INVALID".to_string());
            }
            let ed_norm = entry.ed25519_pubkey_hex.trim().to_lowercase();
            let box_norm = entry.box_pubkey_hex.trim().to_lowercase();
            if hex::decode(&ed_norm).map(|b| b.len()).unwrap_or(0) != 32 {
                return Err("CUSTODY_PEER_ED25519_PUBKEY_INVALID".to_string());
            }
            if hex::decode(&box_norm).map(|b| b.len()).unwrap_or(0) != 33 {
                return Err("CUSTODY_PEER_BOX_PUBKEY_INVALID".to_string());
            }
            if ed_norm == gw_pk {
                return Err("CUSTODY_PEER_CANNOT_SHARE_GATEWAY_IDENTITY_KEY".to_string());
            }
            if !seen_dir_ed.insert(ed_norm) {
                return Err("CUSTODY_DUPLICATE_PEER_ED25519_PUBKEY".to_string());
            }
            if !seen_dir_box.insert(box_norm) {
                return Err("CUSTODY_DUPLICATE_PEER_BOX_PUBKEY".to_string());
            }
        }

        if let Some(self_entry) = self.peer_directory.get(&self.party_index) {
            if !self_entry
                .ed25519_pubkey_hex
                .trim()
                .eq_ignore_ascii_case(&own_ed_pk)
            {
                return Err("CUSTODY_PEER_DIRECTORY_ED25519_MISMATCH".to_string());
            }
            if !self_entry
                .box_pubkey_hex
                .trim()
                .eq_ignore_ascii_case(&own_box_pk)
            {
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
            if self.key_protection_mode == ShareKeyProtectionMode::LocalTestFileOrEnv {
                return Err("CUSTODY_PRODUCTION_FILE_OR_ENV_KEK_FORBIDDEN".to_string());
            }
            return Err(
                "CUSTODY_PRODUCTION_HSM_KMS_UNPROVISIONED: No verified hardware HSM or managed KMS KEK provider is configured for production custody share wrapping."
                    .to_string(),
            );
        }
        Ok(())
    }
}

#[cfg(test)]
mod quarantine_identity_snapshot_tests {
    use super::*;

    fn peer() -> PeerEndpointConfig {
        PeerEndpointConfig {
            party_index: 2,
            base_url: "HTTPS://Peer-Two.Example:443/".to_string(),
            ed25519_pubkey_hex: "11".repeat(32),
            box_pubkey_hex: "02".to_string() + &"22".repeat(32),
            expected_tls_san: Some(" Peer-Two.Example ".to_string()),
        }
    }

    #[test]
    fn snapshot_normalizes_public_identity_and_is_deterministic() {
        let p = peer();
        let a = QuarantinePeerIdentitySnapshot::from_endpoint(&p).unwrap();
        let b = QuarantinePeerIdentitySnapshot::from_endpoint(&p).unwrap();
        assert_eq!(a, b);
        assert_eq!(a.normalized_base_url, "https://peer-two.example");
        assert_eq!(a.expected_tls_san.as_deref(), Some("peer-two.example"));
        assert_eq!(a.canonical_json().unwrap(), b.canonical_json().unwrap());
        assert_eq!(a.digest_hex().unwrap(), b.digest_hex().unwrap());
        let decoded: QuarantinePeerIdentitySnapshot =
            serde_json::from_str(&a.canonical_json().unwrap()).unwrap();
        assert_eq!(decoded, a);
        let roster = BTreeMap::from([(a.party_index, a.clone())]);
        let encoded_roster = serde_json::to_string(&roster).unwrap();
        let decoded_roster: BTreeMap<u8, QuarantinePeerIdentitySnapshot> =
            serde_json::from_str(&encoded_roster).unwrap();
        assert_eq!(decoded_roster, roster);
    }

    #[test]
    fn every_recipient_identity_dimension_changes_the_digest() {
        let original = QuarantinePeerIdentitySnapshot::from_endpoint(&peer()).unwrap();
        let mut variants = Vec::new();
        let mut p = peer();
        p.base_url = "https://other.example".to_string();
        variants.push(p);
        let mut p = peer();
        p.ed25519_pubkey_hex = "12".repeat(32);
        variants.push(p);
        let mut p = peer();
        p.box_pubkey_hex = "03".to_string() + &"22".repeat(32);
        variants.push(p);
        let mut p = peer();
        p.expected_tls_san = Some("other.example".to_string());
        variants.push(p);
        let mut p = peer();
        p.party_index = 3;
        variants.push(p);
        for changed in variants {
            let snapshot = QuarantinePeerIdentitySnapshot::from_endpoint(&changed).unwrap();
            assert_ne!(
                original.digest_hex().unwrap(),
                snapshot.digest_hex().unwrap()
            );
        }
    }

    #[test]
    fn rejects_ambiguous_or_malformed_recipient_identity() {
        let mut p = peer();
        p.base_url = "https://user:pass@peer-two.example".to_string();
        assert_eq!(
            QuarantinePeerIdentitySnapshot::from_endpoint(&p).unwrap_err(),
            "CUSTODY_QUARANTINE_IDENTITY_URL_COMPONENT_FORBIDDEN"
        );
        let mut p = peer();
        p.ed25519_pubkey_hex = "not-hex".to_string();
        assert_eq!(
            QuarantinePeerIdentitySnapshot::from_endpoint(&p).unwrap_err(),
            "CUSTODY_QUARANTINE_IDENTITY_ED25519_INVALID"
        );
    }
}
