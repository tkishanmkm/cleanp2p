use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;

use aes_gcm::aead::{Aead, KeyInit as AeadKeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use dkls23_secp256k1::{Party, PublicKeyPackage};
use hmac::{Hmac, KeyInit as HmacKeyInit, Mac};
use k256::elliptic_curve::group::GroupEncoding;
use rand::RngExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

mod provider_broker;
mod provider_nonce_sqlite;
pub use provider_broker::{
    issue_authenticated_share_kek, BrokerFuture, DurableProviderNonceStore,
    NonExportableShareKekBackend, PeerCertificateRoster, PinnedProviderSignerIdentity,
    ProtectedProviderResponseSigner, VerifiedPeerCertificate,
};
pub use provider_nonce_sqlite::SqliteProviderNonceStore;

mod provider_http;
pub use provider_http::HttpsShareKekProvider;

type HmacSha256 = Hmac<Sha256>;

/// Honest key-protection provenance boundary for share wrapping keys (KEKs).
/// Loading a 32-byte KEK from a local file or environment variable is suitable ONLY
/// for isolated local tests/development and is NOT hardware HSM or managed KMS custody.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShareKeyProtectionMode {
    /// Non-production test/dev file or env-variable KEK loading. Forbidden in production.
    LocalTestFileOrEnv,
    /// Production hardware HSM / managed KMS envelope unsealing requirement.
    /// Production startup fails closed until a real vendor HSM/KMS integration is implemented.
    ExternalKmsOrHsmUnprovisioned,
}

#[derive(Clone, Zeroize, ZeroizeOnDrop)]
pub struct ShareKek {
    raw: [u8; 32],
}

impl std::fmt::Debug for ShareKek {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ShareKek([REDACTED])")
    }
}

impl ShareKek {
    pub fn from_bytes(bytes: [u8; 32]) -> Result<Self, String> {
        if bytes.iter().all(|&b| b == 0) {
            return Err("CUSTODY_SHARE_KEK_ALL_ZERO_REJECTED".to_string());
        }
        Ok(Self { raw: bytes })
    }

    pub fn from_hex(hex_str: &str) -> Result<Self, String> {
        let clean = hex_str.trim().trim_start_matches("0x");
        let bytes = Zeroizing::new(
            hex::decode(clean).map_err(|_| "CUSTODY_SHARE_KEK_INVALID_HEX".to_string())?,
        );
        if bytes.len() != 32 {
            return Err("CUSTODY_SHARE_KEK_MUST_BE_32_BYTES".to_string());
        }
        let mut arr = [0u8; 32];
        arr.copy_from_slice(&bytes);
        Self::from_bytes(arr)
    }

    pub fn from_file(path: &Path) -> Result<Self, String> {
        let content = Zeroizing::new(
            fs::read_to_string(path)
                .map_err(|e| format!("CUSTODY_SHARE_KEK_FILE_READ_FAILED:{e}"))?,
        );
        Self::from_hex(&content)
    }

    pub fn derive_subkey(&self, aad_context: &[u8]) -> Result<Zeroizing<[u8; 32]>, String> {
        // RFC 5869 HKDF-SHA256 Extract + single-block Expand (32 bytes)
        let mut extract =
            <HmacSha256 as HmacKeyInit>::new_from_slice(b"wayones-custody-kek-salt-v1")
                .map_err(|_| "HKDF_EXTRACT_INIT_FAILED".to_string())?;
        extract.update(&self.raw);
        let prk = Zeroizing::new(extract.finalize().into_bytes());

        let mut expand = <HmacSha256 as HmacKeyInit>::new_from_slice(&prk)
            .map_err(|_| "HKDF_EXPAND_INIT_FAILED".to_string())?;
        expand.update(aad_context);
        expand.update(&[0x01u8]);
        let okm = Zeroizing::new(expand.finalize().into_bytes());
        let mut out = Zeroizing::new([0u8; 32]);
        out.copy_from_slice(&okm[..32]);
        Ok(out)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SealedShareEnvelope {
    pub version: u32,
    pub cipher: String,
    pub kdf: String,
    pub party_index: u8,
    pub key_id: String,
    pub session_id_hex: String,
    pub pk_hex: String,
    pub chain_code_hex: String,
    pub nonce_hex: String,
    pub ciphertext_hex: String,
    pub envelope_sha256: String,
}

fn build_aad(party_index: u8, key_id: &str, pk_hex: &str) -> Vec<u8> {
    format!("wayones-dkls23-share-v1|{party_index}|{key_id}|{pk_hex}").into_bytes()
}

pub fn party_compressed_pk_hex(party: &Party) -> String {
    let encoded = party.pk.to_bytes();
    let slice: &[u8] = encoded.as_ref();
    hex::encode(slice)
}

pub fn seal_party_share(
    key_id: &str,
    party: &Party,
    kek: &ShareKek,
    out_path: &Path,
) -> Result<SealedShareEnvelope, String> {
    let trimmed_key_id = key_id.trim();
    if trimmed_key_id.is_empty() {
        return Err("CUSTODY_SHARE_KEY_ID_EMPTY".to_string());
    }
    let pk_hex = party_compressed_pk_hex(party);
    let aad = build_aad(party.party_index.as_u8(), trimmed_key_id, &pk_hex);
    let wrapping_key = kek.derive_subkey(&aad)?;

    let plaintext = Zeroizing::new(
        postcard::to_allocvec(party).map_err(|e| format!("CUSTODY_SHARE_SERIALIZE_FAILED:{e}"))?,
    );

    let mut nonce_bytes = [0u8; 12];
    rand::rng().fill(&mut nonce_bytes);

    let cipher = Aes256Gcm::new_from_slice(&*wrapping_key)
        .map_err(|_| "CUSTODY_SHARE_AEAD_INIT_FAILED".to_string())?;
    let ciphertext = cipher
        .encrypt(
            Nonce::from_slice(&nonce_bytes),
            Payload {
                msg: &plaintext,
                aad: &aad,
            },
        )
        .map_err(|_| "CUSTODY_SHARE_AEAD_ENCRYPT_FAILED".to_string())?;

    let nonce_hex = hex::encode(nonce_bytes);
    let ciphertext_hex = hex::encode(&ciphertext);
    let session_id_hex = hex::encode(&party.session_id);
    let chain_code_hex = hex::encode(party.derivation_data.chain_code);

    let envelope_sha256 = hex::encode(Sha256::digest(
        format!(
            "1|aes-256-gcm|hkdf-sha256-v1|{}|{}|{}|{}|{}|{}|{}",
            party.party_index.as_u8(),
            trimmed_key_id,
            session_id_hex,
            pk_hex,
            chain_code_hex,
            nonce_hex,
            ciphertext_hex
        )
        .as_bytes(),
    ));

    let envelope = SealedShareEnvelope {
        version: 1,
        cipher: "aes-256-gcm".to_string(),
        kdf: "hkdf-sha256-v1".to_string(),
        party_index: party.party_index.as_u8(),
        key_id: trimmed_key_id.to_string(),
        session_id_hex,
        pk_hex,
        chain_code_hex,
        nonce_hex,
        ciphertext_hex,
        envelope_sha256,
    };

    if let Some(parent) = out_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("CUSTODY_SHARE_CREATE_DIR_FAILED:{e}"))?;
    }
    let serialized = serde_json::to_string_pretty(&envelope)
        .map_err(|e| format!("CUSTODY_SHARE_JSON_ENCODE_FAILED:{e}"))?;

    let tmp_path = out_path.with_extension("sealed.tmp");
    fs::write(&tmp_path, serialized.as_bytes())
        .map_err(|e| format!("CUSTODY_SHARE_WRITE_FAILED:{e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o600));
    }
    fs::rename(&tmp_path, out_path).map_err(|e| format!("CUSTODY_SHARE_RENAME_FAILED:{e}"))?;

    Ok(envelope)
}

pub fn unseal_party_share(
    path: &Path,
    expected_party_index: u8,
    expected_key_id: &str,
    kek: &ShareKek,
) -> Result<Party, String> {
    let raw = fs::read_to_string(path).map_err(|e| format!("CUSTODY_SHARE_READ_FAILED:{e}"))?;
    let envelope: SealedShareEnvelope =
        serde_json::from_str(&raw).map_err(|e| format!("CUSTODY_SHARE_JSON_DECODE_FAILED:{e}"))?;

    if envelope.version != 1 || envelope.cipher != "aes-256-gcm" || envelope.kdf != "hkdf-sha256-v1"
    {
        return Err("CUSTODY_SHARE_UNSUPPORTED_ENVELOPE".to_string());
    }
    if envelope.party_index != expected_party_index {
        return Err("CUSTODY_SHARE_PARTY_INDEX_MISMATCH".to_string());
    }
    if envelope.key_id != expected_key_id.trim() {
        return Err("CUSTODY_SHARE_KEY_ID_MISMATCH".to_string());
    }

    let expected_sha = hex::encode(Sha256::digest(
        format!(
            "1|aes-256-gcm|hkdf-sha256-v1|{}|{}|{}|{}|{}|{}|{}",
            envelope.party_index,
            envelope.key_id,
            envelope.session_id_hex,
            envelope.pk_hex,
            envelope.chain_code_hex,
            envelope.nonce_hex,
            envelope.ciphertext_hex
        )
        .as_bytes(),
    ));
    if expected_sha != envelope.envelope_sha256 {
        return Err("CUSTODY_SHARE_INTEGRITY_DIGEST_MISMATCH".to_string());
    }

    let nonce_bytes =
        hex::decode(&envelope.nonce_hex).map_err(|_| "CUSTODY_SHARE_NONCE_HEX_INVALID")?;
    if nonce_bytes.len() != 12 {
        return Err("CUSTODY_SHARE_NONCE_LEN_INVALID".to_string());
    }
    let ciphertext =
        hex::decode(&envelope.ciphertext_hex).map_err(|_| "CUSTODY_SHARE_CT_HEX_INVALID")?;

    let aad = build_aad(envelope.party_index, &envelope.key_id, &envelope.pk_hex);
    let wrapping_key = kek.derive_subkey(&aad)?;
    let cipher = Aes256Gcm::new_from_slice(&*wrapping_key)
        .map_err(|_| "CUSTODY_SHARE_AEAD_INIT_FAILED".to_string())?;
    let plaintext = Zeroizing::new(
        cipher
            .decrypt(
                Nonce::from_slice(&nonce_bytes),
                Payload {
                    msg: &ciphertext,
                    aad: &aad,
                },
            )
            .map_err(|_| "CUSTODY_SHARE_AEAD_DECRYPT_OR_AUTH_FAILED".to_string())?,
    );

    let party: Party = postcard::from_bytes(&plaintext)
        .map_err(|e| format!("CUSTODY_SHARE_DESERIALIZE_FAILED:{e}"))?;
    if party.party_index.as_u8() != expected_party_index {
        return Err("CUSTODY_SHARE_INNER_PARTY_MISMATCH".to_string());
    }
    if party_compressed_pk_hex(&party) != envelope.pk_hex {
        return Err("CUSTODY_SHARE_PK_BINDING_MISMATCH".to_string());
    }
    Ok(party)
}

pub fn save_public_key_package(
    key_id: &str,
    pkg: &PublicKeyPackage,
    out_path: &Path,
) -> Result<(), String> {
    if let Some(parent) = out_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("CUSTODY_PKG_CREATE_DIR_FAILED:{e}"))?;
    }
    #[derive(Serialize)]
    struct WrappedPkg<'a> {
        version: u32,
        key_id: &'a str,
        package: &'a PublicKeyPackage,
    }
    let payload = serde_json::to_string_pretty(&WrappedPkg {
        version: 1,
        key_id: key_id.trim(),
        package: pkg,
    })
    .map_err(|e| format!("CUSTODY_PKG_ENCODE_FAILED:{e}"))?;
    fs::write(out_path, payload.as_bytes()).map_err(|e| format!("CUSTODY_PKG_WRITE_FAILED:{e}"))
}

pub fn load_public_key_package(
    expected_key_id: &str,
    path: &Path,
) -> Result<PublicKeyPackage, String> {
    #[derive(Deserialize)]
    struct WrappedPkg {
        version: u32,
        key_id: String,
        package: PublicKeyPackage,
    }
    let raw = fs::read_to_string(path).map_err(|e| format!("CUSTODY_PKG_READ_FAILED:{e}"))?;
    let wrapped: WrappedPkg =
        serde_json::from_str(&raw).map_err(|e| format!("CUSTODY_PKG_DECODE_FAILED:{e}"))?;
    if wrapped.version != 1 || wrapped.key_id != expected_key_id.trim() {
        return Err("CUSTODY_PKG_KEY_ID_MISMATCH".to_string());
    }
    Ok(wrapped.package)
}

/// Immutable identity and purpose binding supplied to an external share-key provider.
/// A production provider MUST bind all fields into its KMS encryption context / policy.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ShareKekRequest {
    pub peer_index: u8,
    pub key_id: String,
    pub envelope_version: u32,
    pub purpose: ShareKekPurpose,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShareKekPurpose {
    /// Wraps/unlocks this peer's local DKLs23 share envelope only.
    Dkls23ShareEnvelope,
}

impl ShareKekRequest {
    pub fn new(peer_index: u8, key_id: &str) -> Result<Self, String> {
        let key_id = key_id.trim();
        if !(1..=3).contains(&peer_index) {
            return Err("CUSTODY_SHARE_PROVIDER_PEER_INDEX_INVALID".to_string());
        }
        if key_id.is_empty() || key_id.len() > 128 || key_id.chars().any(char::is_control) {
            return Err("CUSTODY_SHARE_PROVIDER_KEY_ID_INVALID".to_string());
        }
        Ok(Self {
            peer_index,
            key_id: key_id.to_string(),
            envelope_version: 1,
            purpose: ShareKekPurpose::Dkls23ShareEnvelope,
        })
    }
}

/// Async boundary for retrieving a peer-scoped data-encryption key (DEK).
///
/// Implementations must fail closed on provider outage, authorization mismatch,
/// stale/replayed response, wrong peer/key/purpose, or malformed key material.
/// Each implementation must sign the response with its provisioned Ed25519 identity
/// and echo the unpredictable request nonce exactly.
/// The returned `ShareKek` is the unwrapped DEK and therefore exists in signer
/// process memory; the provider's KEK must never be returned or exported.
/// This interface alone is NOT a production KMS implementation or attestation.
pub trait ShareKekProvider: Send + Sync {
    fn load_share_kek<'a>(
        &'a self,
        request: ShareKekRequest,
        request_nonce: [u8; 32],
    ) -> std::pin::Pin<
        Box<
            dyn std::future::Future<Output = Result<AuthenticatedShareKekResponse, String>>
                + Send
                + 'a,
        >,
    >;
}

/// Provider response metadata is checked locally before the DEK is accepted.
/// A real adapter must authenticate this metadata (e.g. signed response or
/// mutually-authenticated channel); echoing caller input alone is not proof.
pub struct ShareKekResponse {
    pub peer_index: u8,
    pub key_id: String,
    pub envelope_version: u32,
    pub purpose: ShareKekPurpose,
    pub share_kek: ShareKek,
}

impl ShareKekResponse {
    pub fn validate_for(self, request: &ShareKekRequest) -> Result<ShareKek, String> {
        if self.peer_index != request.peer_index {
            return Err("CUSTODY_SHARE_PROVIDER_PEER_MISMATCH".to_string());
        }
        if self.key_id != request.key_id {
            return Err("CUSTODY_SHARE_PROVIDER_KEY_ID_MISMATCH".to_string());
        }
        if self.envelope_version != request.envelope_version {
            return Err("CUSTODY_SHARE_PROVIDER_ENVELOPE_VERSION_MISMATCH".to_string());
        }
        if self.purpose != request.purpose {
            return Err("CUSTODY_SHARE_PROVIDER_PURPOSE_MISMATCH".to_string());
        }
        Ok(self.share_kek)
    }
}

/// Fetches a peer DEK and enforces response/request binding in one call.
/// Callers should use this helper rather than validating provider responses ad hoc.
pub async fn load_validated_share_kek(
    provider: &dyn ShareKekProvider,
    request: ShareKekRequest,
    now_unix: u64,
    max_age_secs: u64,
    provider_key: &ed25519_dalek::VerifyingKey,
) -> Result<ShareKek, String> {
    let request_nonce = generate_share_kek_request_nonce();
    let response = provider
        .load_share_kek(request.clone(), request_nonce)
        .await?;
    response.verify_for(
        &request,
        &request_nonce,
        now_unix,
        max_age_secs,
        provider_key,
    )
}

/// Loads every configured custody-key DEK before peer startup. Duplicate or
/// invalid key IDs fail closed; no partially populated map is returned.
/// Requests are intentionally sequential to bound provider concurrency and
/// make startup failure deterministic.
pub async fn load_validated_share_keks(
    provider: &dyn ShareKekProvider,
    peer_index: u8,
    key_ids: &[String],
    now_unix: u64,
    max_age_secs: u64,
    provider_key: &ed25519_dalek::VerifyingKey,
) -> Result<BTreeMap<String, ShareKek>, String> {
    if key_ids.is_empty() {
        return Err("CUSTODY_SHARE_PROVIDER_KEY_SCOPE_EMPTY".to_string());
    }

    let mut seen = BTreeSet::new();
    let mut loaded = BTreeMap::new();
    for key_id in key_ids {
        let request = ShareKekRequest::new(peer_index, key_id)?;
        if !seen.insert(request.key_id.clone()) {
            return Err("CUSTODY_SHARE_PROVIDER_DUPLICATE_KEY_SCOPE".to_string());
        }
        let share_kek = load_validated_share_kek(
            provider,
            request.clone(),
            now_unix,
            max_age_secs,
            provider_key,
        )
        .await?;
        loaded.insert(request.key_id, share_kek);
    }
    Ok(loaded)
}

#[cfg(test)]
mod multi_key_provider_loader_tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    struct TestProvider {
        signing_key: SigningKey,
    }

    impl ShareKekProvider for TestProvider {
        fn load_share_kek<'a>(
            &'a self,
            request: ShareKekRequest,
            request_nonce: [u8; 32],
        ) -> std::pin::Pin<
            Box<
                dyn std::future::Future<Output = Result<AuthenticatedShareKekResponse, String>>
                    + Send
                    + 'a,
            >,
        > {
            Box::pin(async move {
                let response = ShareKekResponse {
                    peer_index: request.peer_index,
                    key_id: request.key_id,
                    envelope_version: request.envelope_version,
                    purpose: request.purpose,
                    share_kek: ShareKek::from_bytes([request.peer_index; 32])?,
                };
                let mut authenticated = AuthenticatedShareKekResponse {
                    response,
                    issued_at_unix: 10_000,
                    request_nonce,
                    signature: [0u8; 64],
                };
                authenticated.signature = self
                    .signing_key
                    .sign(&authenticated.signing_payload()?)
                    .to_bytes();
                Ok(authenticated)
            })
        }
    }

    #[tokio::test]
    async fn loads_exact_peer_scoped_deks_for_every_unique_key() {
        let provider = TestProvider {
            signing_key: SigningKey::from_bytes(&[0x42; 32]),
        };
        let keys = vec!["wallet-a".to_string(), "wallet-b".to_string()];
        let loaded = load_validated_share_keks(
            &provider,
            2,
            &keys,
            10_010,
            30,
            &provider.signing_key.verifying_key(),
        )
        .await
        .unwrap();

        assert_eq!(loaded.len(), 2);
        assert!(loaded.contains_key("wallet-a"));
        assert!(loaded.contains_key("wallet-b"));
    }

    #[tokio::test]
    async fn rejects_empty_and_duplicate_key_scopes_before_returning_map() {
        let provider = TestProvider {
            signing_key: SigningKey::from_bytes(&[0x42; 32]),
        };
        let empty: Vec<String> = Vec::new();
        assert_eq!(
            load_validated_share_keks(
                &provider,
                2,
                &empty,
                10_010,
                30,
                &provider.signing_key.verifying_key(),
            )
            .await
            .unwrap_err(),
            "CUSTODY_SHARE_PROVIDER_KEY_SCOPE_EMPTY"
        );

        let duplicate = vec!["wallet-a".to_string(), "wallet-a".to_string()];
        assert_eq!(
            load_validated_share_keks(
                &provider,
                2,
                &duplicate,
                10_010,
                30,
                &provider.signing_key.verifying_key(),
            )
            .await
            .unwrap_err(),
            "CUSTODY_SHARE_PROVIDER_DUPLICATE_KEY_SCOPE"
        );
    }
}

#[cfg(test)]
mod provider_contract_tests {
    use super::*;

    #[test]
    fn provider_request_binds_peer_key_version_and_purpose() {
        let request = ShareKekRequest::new(2, " treasury-key-01 ").unwrap();
        assert_eq!(request.peer_index, 2);
        assert_eq!(request.key_id, "treasury-key-01");
        assert_eq!(request.envelope_version, 1);
        assert_eq!(request.purpose, ShareKekPurpose::Dkls23ShareEnvelope);
    }

    #[test]
    fn provider_request_rejects_invalid_peer_and_key_identifiers() {
        assert_eq!(
            ShareKekRequest::new(0, "key").unwrap_err(),
            "CUSTODY_SHARE_PROVIDER_PEER_INDEX_INVALID"
        );
        assert_eq!(
            ShareKekRequest::new(4, "key").unwrap_err(),
            "CUSTODY_SHARE_PROVIDER_PEER_INDEX_INVALID"
        );
        assert_eq!(
            ShareKekRequest::new(1, "  ").unwrap_err(),
            "CUSTODY_SHARE_PROVIDER_KEY_ID_INVALID"
        );
        assert_eq!(
            ShareKekRequest::new(1, &"k".repeat(129)).unwrap_err(),
            "CUSTODY_SHARE_PROVIDER_KEY_ID_INVALID"
        );
        assert_eq!(
            ShareKekRequest::new(1, &format!("bad{}key", char::from(10))).unwrap_err(),
            "CUSTODY_SHARE_PROVIDER_KEY_ID_INVALID"
        );
    }
}

/// Generates an unpredictable per-request challenge for provider response binding.
/// The caller must retain it only for the lifetime of the outstanding request.
pub fn generate_share_kek_request_nonce() -> [u8; 32] {
    let mut nonce = [0u8; 32];
    rand::rng().fill(&mut nonce);
    nonce
}

/// Authenticated provider response. The signature covers the exact request scope,
/// freshness fields, nonce, and DEK bytes; transport metadata alone is not trusted.
pub struct AuthenticatedShareKekResponse {
    pub response: ShareKekResponse,
    pub issued_at_unix: u64,
    pub request_nonce: [u8; 32],
    pub signature: [u8; 64],
}

impl AuthenticatedShareKekResponse {
    pub(crate) fn signing_payload(&self) -> Result<Zeroizing<Vec<u8>>, String> {
        if self.response.key_id.is_empty()
            || self.response.key_id.len() > 128
            || self.response.key_id.chars().any(char::is_control)
        {
            return Err("CUSTODY_SHARE_PROVIDER_KEY_ID_INVALID".to_string());
        }
        let key_id_len = u32::try_from(self.response.key_id.len())
            .map_err(|_| "CUSTODY_SHARE_PROVIDER_KEY_ID_INVALID".to_string())?;
        let mut payload = Zeroizing::new(b"WAYONES_SHARE_KEK_PROVIDER_RESPONSE_V1\0".to_vec());
        payload.push(self.response.peer_index);
        payload.extend_from_slice(&key_id_len.to_be_bytes());
        payload.extend_from_slice(self.response.key_id.as_bytes());
        payload.extend_from_slice(&self.response.envelope_version.to_be_bytes());
        payload.push(match self.response.purpose {
            ShareKekPurpose::Dkls23ShareEnvelope => 1,
        });
        payload.extend_from_slice(&self.issued_at_unix.to_be_bytes());
        payload.extend_from_slice(&self.request_nonce);
        payload.extend_from_slice(&self.response.share_kek.raw);
        Ok(payload)
    }

    /// Verifies provider identity, request binding, replay nonce, freshness, and
    /// signature before releasing the DEK to the caller.
    pub fn verify_for(
        self,
        request: &ShareKekRequest,
        expected_nonce: &[u8; 32],
        now_unix: u64,
        max_age_secs: u64,
        provider_key: &ed25519_dalek::VerifyingKey,
    ) -> Result<ShareKek, String> {
        if self.request_nonce != *expected_nonce {
            return Err("CUSTODY_SHARE_PROVIDER_NONCE_MISMATCH".to_string());
        }
        if self.issued_at_unix > now_unix
            || now_unix.saturating_sub(self.issued_at_unix) > max_age_secs
        {
            return Err("CUSTODY_SHARE_PROVIDER_RESPONSE_STALE".to_string());
        }
        let signature = ed25519_dalek::Signature::from_bytes(&self.signature);
        let payload = self.signing_payload()?;
        provider_key
            .verify_strict(&payload, &signature)
            .map_err(|_| "CUSTODY_SHARE_PROVIDER_SIGNATURE_INVALID".to_string())?;
        self.response.validate_for(request)
    }
}

#[cfg(test)]
mod authenticated_provider_response_tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    fn signed_response(
        signing_key: &SigningKey,
        nonce: [u8; 32],
        issued_at_unix: u64,
    ) -> AuthenticatedShareKekResponse {
        let response = ShareKekResponse {
            peer_index: 2,
            key_id: "wallet-key-7".to_string(),
            envelope_version: 1,
            purpose: ShareKekPurpose::Dkls23ShareEnvelope,
            share_kek: ShareKek::from_bytes([7u8; 32]).unwrap(),
        };
        let mut signed = AuthenticatedShareKekResponse {
            response,
            issued_at_unix,
            request_nonce: nonce,
            signature: [0u8; 64],
        };
        let payload = signed.signing_payload().unwrap();
        signed.signature = signing_key.sign(&payload).to_bytes();
        signed
    }

    #[test]
    fn request_nonce_is_random_and_nonzero() {
        let first = generate_share_kek_request_nonce();
        let second = generate_share_kek_request_nonce();
        assert_ne!(first, [0u8; 32]);
        assert_ne!(second, [0u8; 32]);
        assert_ne!(first, second);
    }

    #[test]
    fn accepts_valid_signature_scope_nonce_and_freshness() {
        let signing_key = SigningKey::from_bytes(&[9u8; 32]);
        let nonce = [3u8; 32];
        let result = signed_response(&signing_key, nonce, 1_000).verify_for(
            &ShareKekRequest::new(2, "wallet-key-7").unwrap(),
            &nonce,
            1_010,
            30,
            &signing_key.verifying_key(),
        );
        assert!(result.is_ok());
    }

    #[test]
    fn rejects_wrong_provider_signing_key() {
        let signing_key = SigningKey::from_bytes(&[9u8; 32]);
        let other_key = SigningKey::from_bytes(&[8u8; 32]);
        let nonce = [3u8; 32];
        let result = signed_response(&signing_key, nonce, 1_000).verify_for(
            &ShareKekRequest::new(2, "wallet-key-7").unwrap(),
            &nonce,
            1_010,
            30,
            &other_key.verifying_key(),
        );
        assert_eq!(
            result.unwrap_err(),
            "CUSTODY_SHARE_PROVIDER_SIGNATURE_INVALID"
        );
    }

    #[test]
    fn rejects_replayed_nonce_and_stale_or_future_responses() {
        let signing_key = SigningKey::from_bytes(&[9u8; 32]);
        let nonce = [3u8; 32];
        let request = ShareKekRequest::new(2, "wallet-key-7").unwrap();
        assert_eq!(
            signed_response(&signing_key, nonce, 1_000)
                .verify_for(
                    &request,
                    &[4u8; 32],
                    1_010,
                    30,
                    &signing_key.verifying_key()
                )
                .unwrap_err(),
            "CUSTODY_SHARE_PROVIDER_NONCE_MISMATCH"
        );
        assert_eq!(
            signed_response(&signing_key, nonce, 900)
                .verify_for(&request, &nonce, 1_000, 30, &signing_key.verifying_key())
                .unwrap_err(),
            "CUSTODY_SHARE_PROVIDER_RESPONSE_STALE"
        );
        assert_eq!(
            signed_response(&signing_key, nonce, 1_001)
                .verify_for(&request, &nonce, 1_000, 30, &signing_key.verifying_key())
                .unwrap_err(),
            "CUSTODY_SHARE_PROVIDER_RESPONSE_STALE"
        );
    }

    #[test]
    fn rejects_tampered_dek_even_when_metadata_matches() {
        let signing_key = SigningKey::from_bytes(&[9u8; 32]);
        let nonce = [3u8; 32];
        let mut response = signed_response(&signing_key, nonce, 1_000);
        response.response.share_kek = ShareKek::from_bytes([6u8; 32]).unwrap();
        assert_eq!(
            response
                .verify_for(
                    &ShareKekRequest::new(2, "wallet-key-7").unwrap(),
                    &nonce,
                    1_010,
                    30,
                    &signing_key.verifying_key()
                )
                .unwrap_err(),
            "CUSTODY_SHARE_PROVIDER_SIGNATURE_INVALID"
        );
    }
}
