use std::collections::{BTreeMap, HashSet};
use std::path::PathBuf;

use ed25519_dalek::SigningKey;
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

use crate::share_store::ShareKeyProtectionMode;

fn validate_allowed_key_ids(ids: &[String]) -> Result<(), String> {
    let mut seen = HashSet::new();
    for key_id in ids {
        if key_id.is_empty()
            || key_id.len() > 128
            || !key_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
            || !seen.insert(key_id.as_str())
        {
            return Err("CUSTODY_ALLOWED_KEY_ID_INVALID_OR_DUPLICATE".to_string());
        }
    }
    Ok(())
}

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
    let raw =
        Zeroizing::new(hex::decode(clean).map_err(|_| "ED25519_SEED_INVALID_HEX".to_string())?);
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
    let raw =
        Zeroizing::new(hex::decode(clean).map_err(|_| "SECP256K1_PRIV_INVALID_HEX".to_string())?);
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
    if production_mode {
        let expected_indices: HashSet<u8> = [1, 2, 3].into_iter().collect();
        let configured_indices: HashSet<u8> = peers.iter().map(|peer| peer.party_index).collect();
        if threshold_required != 2 || peers.len() != 3 || configured_indices != expected_indices {
            return Err("CUSTODY_PRODUCTION_REQUIRES_EXACT_2_OF_3_QUORUM".to_string());
        }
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
        validate_allowed_key_ids(&self.allowed_key_ids)?;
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
        validate_allowed_key_ids(&self.allowed_key_ids)?;

        if self.production_mode {
            let expected_indices: HashSet<u8> = [1, 2, 3].into_iter().collect();
            let configured_indices: HashSet<u8> = self.peer_directory.keys().copied().collect();
            if configured_indices != expected_indices
                || !self.peer_directory.contains_key(&self.party_index)
            {
                return Err("CUSTODY_PRODUCTION_REQUIRES_EXACT_2_OF_3_PEER_DIRECTORY".to_string());
            }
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
            match self.key_protection_mode {
                ShareKeyProtectionMode::LocalTestFileOrEnv => {
                    return Err("CUSTODY_PRODUCTION_FILE_OR_ENV_KEK_FORBIDDEN".to_string());
                }
                ShareKeyProtectionMode::ExternalKmsOrHsmUnprovisioned => {
                    return Err(
                        "CUSTODY_PRODUCTION_HSM_KMS_UNPROVISIONED: No production share-protection provider was selected."
                            .to_string(),
                    );
                }
                ShareKeyProtectionMode::Pkcs11Hsm => {
                    if !cfg!(feature = "pkcs11-hsm") {
                        return Err("CUSTODY_PRODUCTION_PKCS11_FEATURE_REQUIRED".to_string());
                    }
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod production_topology_tests {
    use super::*;

    #[test]
    fn allowed_key_ids_are_unique_bounded_and_path_safe() {
        assert!(
            validate_allowed_key_ids(&["wallet-main".to_string(), "wallet_fee".to_string()])
                .is_ok()
        );
        assert!(
            validate_allowed_key_ids(&["wallet-main".to_string(), "wallet-main".to_string()])
                .is_err()
        );
        for unsafe_id in [
            "",
            "../outside",
            "nested/key",
            "white space",
            "wallet.main",
            &"a".repeat(129),
        ] {
            assert!(validate_allowed_key_ids(&[unsafe_id.to_string()]).is_err());
        }
    }

    fn endpoint(index: u8, host: &str) -> PeerEndpointConfig {
        PeerEndpointConfig {
            party_index: index,
            base_url: format!("https://{host}:9443"),
            ed25519_pubkey_hex: format!("{:02x}", index + 10).repeat(32),
            box_pubkey_hex: format!("02{}", format!("{:02x}", index + 20).repeat(32)),
            expected_tls_san: Some(host.to_string()),
        }
    }

    #[test]
    fn production_gateway_requires_exact_two_of_three_peers() {
        let peers = vec![
            endpoint(1, "peer-1.example.com"),
            endpoint(2, "peer-2.example.com"),
            endpoint(3, "peer-3.example.com"),
        ];
        assert!(validate_peer_endpoint_set(&peers, &"ff".repeat(32), 2, true, false).is_ok());

        assert_eq!(
            validate_peer_endpoint_set(&peers[..2], &"ff".repeat(32), 2, true, false).unwrap_err(),
            "CUSTODY_PRODUCTION_REQUIRES_EXACT_2_OF_3_QUORUM",
        );
        let non_contiguous = vec![
            endpoint(1, "peer-1.example.com"),
            endpoint(2, "peer-2.example.com"),
            endpoint(4, "peer-4.example.com"),
        ];
        assert_eq!(
            validate_peer_endpoint_set(&non_contiguous, &"ff".repeat(32), 2, true, false)
                .unwrap_err(),
            "CUSTODY_PRODUCTION_REQUIRES_EXACT_2_OF_3_QUORUM",
        );
        assert_eq!(
            validate_peer_endpoint_set(&peers, &"ff".repeat(32), 3, true, false).unwrap_err(),
            "CUSTODY_PRODUCTION_REQUIRES_EXACT_2_OF_3_QUORUM",
        );
    }

    #[test]
    fn production_peer_requires_all_three_directory_identities_including_itself() {
        let peer_directory = [
            (
                1,
                TrustedPeerIdentity {
                    party_index: 1,
                    ed25519_pubkey_hex: "11".repeat(32),
                    box_pubkey_hex: format!("02{}", "22".repeat(32)),
                },
            ),
            (
                2,
                TrustedPeerIdentity {
                    party_index: 2,
                    ed25519_pubkey_hex: "33".repeat(32),
                    box_pubkey_hex: format!("02{}", "44".repeat(32)),
                },
            ),
        ]
        .into_iter()
        .collect();

        let mut config = PeerDaemonConfig {
            party_index: 1,
            listen_addr: "127.0.0.1:9101".to_string(),
            peer_ed25519_signing_key_hex: SecretHexString {
                value: "11".repeat(32),
            },
            peer_box_privkey_hex: SecretHexString {
                value: "01".repeat(32),
            },
            trusted_gateway_ed25519_pubkey_hex: "ff".repeat(32),
            expected_gateway_tls_san: Some("gateway.example.com".to_string()),
            peer_directory,
            trusted_attestor_pubkeys: [("attestor-1".to_string(), "aa".repeat(32))]
                .into_iter()
                .collect(),
            revoked_attestation_ids: HashSet::new(),
            share_dir: PathBuf::from("/srv/wayones/shares"),
            allowed_key_ids: vec!["wayones-mainnet".to_string()],
            state_db_path: PathBuf::from("/srv/wayones/state.sqlite"),
            tls: Some(TlsMaterialPaths {
                cert_pem_path: PathBuf::from("/run/secrets/peer-cert.pem"),
                key_pem_path: PathBuf::from("/run/secrets/peer-key.pem"),
                client_ca_pem_path: Some(PathBuf::from("/run/secrets/gateway-ca.pem")),
            }),
            key_protection_mode: ShareKeyProtectionMode::ExternalKmsOrHsmUnprovisioned,
            enforce_mtls: true,
            production_mode: true,
        };

        assert_eq!(
            config.validate().unwrap_err(),
            "CUSTODY_PRODUCTION_REQUIRES_EXACT_2_OF_3_PEER_DIRECTORY",
        );

        // Even a complete, identity-consistent 2-of-3 topology must not bypass
        // the independent production HSM/KMS provisioning gate.
        let own_ed_pk = ed25519_pubkey_hex_from_seed_hex(&"11".repeat(32)).unwrap();
        let own_box_pk = secp256k1_pubkey_hex_from_priv_hex(&"01".repeat(32)).unwrap();
        config.peer_directory.insert(
            1,
            TrustedPeerIdentity {
                party_index: 1,
                ed25519_pubkey_hex: own_ed_pk,
                box_pubkey_hex: own_box_pk,
            },
        );
        config.peer_directory.insert(
            3,
            TrustedPeerIdentity {
                party_index: 3,
                ed25519_pubkey_hex: "55".repeat(32),
                box_pubkey_hex: format!("02{}", "66".repeat(32)),
            },
        );
        assert_eq!(
            config.validate().unwrap_err(),
            "CUSTODY_PRODUCTION_HSM_KMS_UNPROVISIONED: No production share-protection provider was selected.",
        );

        // Feature-enabled production configuration may select PKCS#11. The daemon
        // still must initialize the real token and prove the key policy before serving.
        config.key_protection_mode = ShareKeyProtectionMode::Pkcs11Hsm;
        if cfg!(feature = "pkcs11-hsm") {
            assert!(config.validate().is_ok());
        } else {
            assert_eq!(
                config.validate().unwrap_err(),
                "CUSTODY_PRODUCTION_PKCS11_FEATURE_REQUIRED",
            );
        }
    }
}
