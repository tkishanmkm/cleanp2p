use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::Path;

#[cfg(unix)]
use std::os::fd::AsRawFd;
#[cfg(windows)]
use std::os::windows::io::AsRawHandle;

use aes_gcm::aead::{Aead, KeyInit as AeadKeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use dkls23_core::protocols::PartyIndex;
use dkls23_secp256k1::{Party, PublicKeyPackage};
use ed25519_dalek::{Signature as Ed25519Sig, Signer as _, SigningKey, VerifyingKey};
use hmac::{Hmac, KeyInit as HmacKeyInit, Mac};
use k256::elliptic_curve::group::GroupEncoding;
use rand::RngExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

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
    /// PKCS#11 provider selected; startup must initialize and verify the actual token/key.
    Pkcs11Hsm,
}

/// Opaque boundary for protecting serialized DKLS party shares.
/// Production implementations must keep KEK and derived keys inside the device.
pub trait ShareProtectionProvider: Send + Sync {
    fn seal(
        &self,
        key_id: &str,
        aad: &[u8],
        plaintext: &[u8],
    ) -> Result<SealedSharePayload, String>;
    fn unseal(
        &self,
        key_id: &str,
        aad: &[u8],
        nonce: &[u8],
        ciphertext: &[u8],
    ) -> Result<Zeroizing<Vec<u8>>, String>;

    /// Check that the configured protection backend can still perform its
    /// required cryptographic operations. Implementations must not expose secrets.
    fn health_check(&self) -> Result<(), String> {
        Ok(())
    }
}

pub struct SealedSharePayload {
    pub nonce: [u8; 12],
    pub ciphertext: Vec<u8>,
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

impl ShareProtectionProvider for ShareKek {
    fn seal(
        &self,
        _key_id: &str,
        aad: &[u8],
        plaintext: &[u8],
    ) -> Result<SealedSharePayload, String> {
        let wrapping_key = self.derive_subkey(aad)?;
        let mut nonce = [0u8; 12];
        rand::rng().fill(&mut nonce);
        let cipher = Aes256Gcm::new_from_slice(&*wrapping_key)
            .map_err(|_| "CUSTODY_SHARE_AEAD_INIT_FAILED".to_string())?;
        let ciphertext = cipher
            .encrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: plaintext,
                    aad,
                },
            )
            .map_err(|_| "CUSTODY_SHARE_AEAD_ENCRYPT_FAILED".to_string())?;
        Ok(SealedSharePayload { nonce, ciphertext })
    }

    fn unseal(
        &self,
        _key_id: &str,
        aad: &[u8],
        nonce: &[u8],
        ciphertext: &[u8],
    ) -> Result<Zeroizing<Vec<u8>>, String> {
        if nonce.len() != 12 {
            return Err("CUSTODY_SHARE_NONCE_LEN_INVALID".to_string());
        }
        let wrapping_key = self.derive_subkey(aad)?;
        let cipher = Aes256Gcm::new_from_slice(&*wrapping_key)
            .map_err(|_| "CUSTODY_SHARE_AEAD_INIT_FAILED".to_string())?;
        let plaintext = cipher
            .decrypt(
                Nonce::from_slice(nonce),
                Payload {
                    msg: ciphertext,
                    aad,
                },
            )
            .map_err(|_| "CUSTODY_SHARE_AEAD_DECRYPT_OR_AUTH_FAILED".to_string())?;
        Ok(Zeroizing::new(plaintext))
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

/// Cloudflare Durable Object DKG envelope v1. This is deliberately a ciphertext
/// transport format; the peer decrypts it only inside its own process and then
/// immediately re-encrypts it with that peer's configured ShareProtectionProvider.
#[derive(Debug, Deserialize, Serialize)]
pub struct CloudflareDkgShareEnvelope {
    pub version: u32,
    pub cipher: String,
    pub session_id: String,
    pub key_id: String,
    pub party_index: u8,
    pub public_key_sha256: String,
    pub nonce_hex: String,
    pub ciphertext_hex: String,
}

/// Import one peer's encrypted DKG share into that peer's local protected share store.
/// The Cloudflare wrapping key is only used to decrypt in-process; the resulting Party
/// is re-sealed by the configured local provider (production must be a real HSM/KMS).
pub fn import_cloudflare_dkg_share(
    envelope_json: &[u8],
    expected_session_id: &str,
    expected_key_id: &str,
    expected_party_index: u8,
    cloudflare_wrapping_key: &[u8],
    local_protection: &dyn ShareProtectionProvider,
    out_path: &Path,
) -> Result<SealedShareEnvelope, String> {
    const MAX_ENVELOPE_BYTES: usize = 2 * 1024 * 1024;
    if envelope_json.is_empty() || envelope_json.len() > MAX_ENVELOPE_BYTES {
        return Err("CUSTODY_DKG_IMPORT_ENVELOPE_SIZE_INVALID".into());
    }
    if expected_session_id.is_empty()
        || expected_session_id.len() > 128
        || expected_key_id.is_empty()
        || expected_key_id.len() > 128
        || !(1..=3).contains(&expected_party_index)
        || cloudflare_wrapping_key.len() != 32
        || cloudflare_wrapping_key.iter().all(|byte| *byte == 0)
    {
        return Err("CUSTODY_DKG_IMPORT_BINDING_INVALID".into());
    }
    let envelope: CloudflareDkgShareEnvelope = serde_json::from_slice(envelope_json)
        .map_err(|_| "CUSTODY_DKG_IMPORT_ENVELOPE_INVALID".to_string())?;
    if envelope.version != 1
        || envelope.cipher != "aes-256-gcm"
        || envelope.session_id != expected_session_id
        || envelope.key_id != expected_key_id
        || envelope.party_index != expected_party_index
        || envelope.public_key_sha256.len() != 64
        || !envelope
            .public_key_sha256
            .bytes()
            .all(|b| b.is_ascii_hexdigit())
    {
        return Err("CUSTODY_DKG_IMPORT_ENVELOPE_BINDING_MISMATCH".into());
    }
    let nonce = hex::decode(&envelope.nonce_hex)
        .map_err(|_| "CUSTODY_DKG_IMPORT_NONCE_INVALID".to_string())?;
    if nonce.len() != 12 {
        return Err("CUSTODY_DKG_IMPORT_NONCE_INVALID".into());
    }
    let ciphertext = hex::decode(&envelope.ciphertext_hex)
        .map_err(|_| "CUSTODY_DKG_IMPORT_CIPHERTEXT_INVALID".to_string())?;
    if ciphertext.len() < 16 || ciphertext.len() > 1_048_592 {
        return Err("CUSTODY_DKG_IMPORT_CIPHERTEXT_SIZE_INVALID".into());
    }
    let aad = format!(
        "wayones-dkls23-share-v1|{}|{}|{}|{}",
        envelope.session_id, envelope.key_id, envelope.party_index, envelope.public_key_sha256
    );
    let cipher = Aes256Gcm::new_from_slice(cloudflare_wrapping_key)
        .map_err(|_| "CUSTODY_DKG_IMPORT_CIPHER_INIT_FAILED".to_string())?;
    let plaintext = cipher
        .decrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: &ciphertext,
                aad: aad.as_bytes(),
            },
        )
        .map_err(|_| "CUSTODY_DKG_IMPORT_AUTHENTICATION_FAILED".to_string())?;
    let plaintext = Zeroizing::new(plaintext);
    let party: Party = postcard::from_bytes(&plaintext)
        .map_err(|_| "CUSTODY_DKG_IMPORT_PARTY_DECODE_FAILED".to_string())?;
    if party.party_index.as_u8() != expected_party_index
        || party.session_id.as_slice() != expected_session_id.as_bytes()
    {
        return Err("CUSTODY_DKG_IMPORT_PARTY_BINDING_MISMATCH".into());
    }
    let public_key = party.pk.to_bytes();
    let public_key_slice: &[u8] = public_key.as_ref();
    if hex::encode(Sha256::digest(public_key_slice)) != envelope.public_key_sha256 {
        return Err("CUSTODY_DKG_IMPORT_PUBLIC_KEY_MISMATCH".into());
    }
    // Never replace a previously provisioned share, even if it appears corrupt.
    if fs::symlink_metadata(out_path).is_ok() {
        return Err("CUSTODY_DKG_IMPORT_TARGET_ALREADY_EXISTS".into());
    }
    seal_party_share(expected_key_id, &party, local_protection, out_path)
}
/// HSM/KMS boundary for opening the Cloudflare transport envelope.
pub trait CloudflareShareUnwrapper: Send + Sync {
    fn unseal_cloudflare_share(
        &self,
        key_id: &str,
        aad: &[u8],
        nonce: &[u8; 12],
        ciphertext: &[u8],
    ) -> Result<Zeroizing<Vec<u8>>, String>;
}

/// HSM/KMS-backed import; accepts no raw transport wrapping-key bytes.
pub fn import_cloudflare_dkg_share_with_unwrapper(
    envelope_json: &[u8],
    expected_session_id: &str,
    expected_key_id: &str,
    expected_party_index: u8,
    unwrapper: &dyn CloudflareShareUnwrapper,
    local_protection: &dyn ShareProtectionProvider,
    out_path: &Path,
) -> Result<SealedShareEnvelope, String> {
    const MAX_ENVELOPE_BYTES: usize = 2 * 1024 * 1024;
    if envelope_json.is_empty()
        || envelope_json.len() > MAX_ENVELOPE_BYTES
        || expected_session_id.is_empty()
        || expected_session_id.len() > 128
        || expected_key_id.is_empty()
        || expected_key_id.len() > 128
        || !(1..=3).contains(&expected_party_index)
    {
        return Err("CUSTODY_DKG_IMPORT_BINDING_INVALID".into());
    }
    let envelope: CloudflareDkgShareEnvelope = serde_json::from_slice(envelope_json)
        .map_err(|_| "CUSTODY_DKG_IMPORT_ENVELOPE_INVALID".to_string())?;
    if envelope.version != 1
        || envelope.cipher != "aes-256-gcm"
        || envelope.session_id != expected_session_id
        || envelope.key_id != expected_key_id
        || envelope.party_index != expected_party_index
        || envelope.public_key_sha256.len() != 64
        || !envelope
            .public_key_sha256
            .bytes()
            .all(|b| b.is_ascii_hexdigit())
    {
        return Err("CUSTODY_DKG_IMPORT_ENVELOPE_BINDING_MISMATCH".into());
    }
    let nonce_bytes = hex::decode(&envelope.nonce_hex)
        .map_err(|_| "CUSTODY_DKG_IMPORT_NONCE_INVALID".to_string())?;
    let nonce: [u8; 12] = nonce_bytes
        .as_slice()
        .try_into()
        .map_err(|_| "CUSTODY_DKG_IMPORT_NONCE_INVALID".to_string())?;
    let ciphertext = hex::decode(&envelope.ciphertext_hex)
        .map_err(|_| "CUSTODY_DKG_IMPORT_CIPHERTEXT_INVALID".to_string())?;
    if ciphertext.len() < 16 || ciphertext.len() > 1_048_592 {
        return Err("CUSTODY_DKG_IMPORT_CIPHERTEXT_SIZE_INVALID".into());
    }
    let aad = format!(
        "wayones-dkls23-share-v1|{}|{}|{}|{}",
        envelope.session_id, envelope.key_id, envelope.party_index, envelope.public_key_sha256
    );
    let plaintext =
        unwrapper.unseal_cloudflare_share(expected_key_id, aad.as_bytes(), &nonce, &ciphertext)?;
    let party: Party = postcard::from_bytes(&plaintext)
        .map_err(|_| "CUSTODY_DKG_IMPORT_PARTY_DECODE_FAILED".to_string())?;
    if party.party_index.as_u8() != expected_party_index
        || party.session_id.as_slice() != expected_session_id.as_bytes()
    {
        return Err("CUSTODY_DKG_IMPORT_PARTY_BINDING_MISMATCH".into());
    }
    let public_key = party.pk.to_bytes();
    let public_key_slice: &[u8] = public_key.as_ref();
    if hex::encode(Sha256::digest(public_key_slice)) != envelope.public_key_sha256 {
        return Err("CUSTODY_DKG_IMPORT_PUBLIC_KEY_MISMATCH".into());
    }
    if fs::symlink_metadata(out_path).is_ok() {
        return Err("CUSTODY_DKG_IMPORT_TARGET_ALREADY_EXISTS".into());
    }
    seal_party_share(expected_key_id, &party, local_protection, out_path)
}
pub fn party_compressed_pk_hex(party: &Party) -> String {
    let encoded = party.pk.to_bytes();
    let slice: &[u8] = encoded.as_ref();
    hex::encode(slice)
}

pub fn seal_party_share(
    key_id: &str,
    party: &Party,
    provider: &dyn ShareProtectionProvider,
    out_path: &Path,
) -> Result<SealedShareEnvelope, String> {
    seal_party_share_inner(key_id, party, provider, out_path, None)
}

/// Cross-process advisory lock for the stable sidecar path associated with a share.
/// The sidecar is intentionally persistent: unlinking it after unlock permits inode
/// replacement races between waiters. Its parent directory must be service-owned.
struct ShareReplacementLock {
    file: File,
    #[cfg(windows)]
    overlapped: windows_sys::Win32::System::IO::OVERLAPPED,
}

impl ShareReplacementLock {
    fn acquire(out_path: &Path) -> Result<Self, String> {
        let file_name = out_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("sealed-share");
        let lock_path = out_path.with_file_name(format!(".{file_name}.replace.lock"));
        let mut options = OpenOptions::new();
        options.read(true).write(true).create(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options
                .mode(0o600)
                .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC);
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            options.custom_flags(
                windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT,
            );
        }
        let file = options
            .open(&lock_path)
            .map_err(|e| format!("CUSTODY_SHARE_LOCK_OPEN_FAILED:{}", e.kind()))?;
        let metadata = file
            .metadata()
            .map_err(|e| format!("CUSTODY_SHARE_LOCK_METADATA_FAILED:{}", e.kind()))?;
        if !metadata.is_file() {
            return Err("CUSTODY_SHARE_LOCK_NOT_REGULAR_FILE".to_string());
        }
        #[cfg(windows)]
        if metadata.file_type().is_symlink() {
            return Err("CUSTODY_SHARE_LOCK_REPARSE_POINT_REJECTED".to_string());
        }
        #[cfg(unix)]
        let lock_result = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX) };
        #[cfg(windows)]
        let (lock_result, overlapped) = {
            use windows_sys::Win32::Storage::FileSystem::{LockFileEx, LOCKFILE_EXCLUSIVE_LOCK};
            let mut overlapped = windows_sys::Win32::System::IO::OVERLAPPED::default();
            let result = unsafe {
                LockFileEx(
                    file.as_raw_handle() as _,
                    LOCKFILE_EXCLUSIVE_LOCK,
                    0,
                    1,
                    0,
                    &mut overlapped,
                )
            };
            (result, overlapped)
        };
        #[cfg(unix)]
        let lock_failed = lock_result != 0;
        #[cfg(windows)]
        let lock_failed = lock_result == 0;
        if lock_failed {
            return Err(format!(
                "CUSTODY_SHARE_LOCK_ACQUIRE_FAILED:{}",
                std::io::Error::last_os_error().kind()
            ));
        }
        Ok(Self {
            file,
            #[cfg(windows)]
            overlapped,
        })
    }
}

impl Drop for ShareReplacementLock {
    fn drop(&mut self) {
        #[cfg(unix)]
        unsafe {
            let _ = libc::flock(self.file.as_raw_fd(), libc::LOCK_UN);
        }
        #[cfg(windows)]
        unsafe {
            use windows_sys::Win32::Storage::FileSystem::UnlockFileEx;
            let _ = UnlockFileEx(
                self.file.as_raw_handle() as _,
                0,
                1,
                0,
                &mut self.overlapped,
            );
        }
    }
}

/// Atomically rotate an existing share only if its on-disk envelope is unchanged
/// from the version observed when the refresh ceremony began. A stable sidecar lock
/// serializes the digest check and replacement across independent signer processes.
/// Replace a previously verified file atomically on the current platform.
/// Windows std::fs::rename does not replace an existing destination; use the
/// native same-volume replace operation there instead of a remove-then-rename gap.
fn atomic_replace_file(source: &Path, destination: &Path) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::ReplaceFileW;
        let source_wide: Vec<u16> = source
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let destination_wide: Vec<u16> = destination
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        for attempt in 0..5u32 {
            let replaced = unsafe {
                ReplaceFileW(
                    destination_wide.as_ptr(),
                    source_wide.as_ptr(),
                    std::ptr::null(),
                    0,
                    std::ptr::null(),
                    std::ptr::null(),
                )
            };
            if replaced != 0 {
                return Ok(());
            }
            let error = std::io::Error::last_os_error();
            let raw = error.raw_os_error();
            if matches!(raw, Some(32 | 1175 | 1176)) && attempt < 4 {
                std::thread::sleep(std::time::Duration::from_millis(30));
                continue;
            }
            return Err(std::io::Error::new(
                error.kind(),
                format!(
                    "ReplaceFileW failed; win32_error={:?}: {error}",
                    error.raw_os_error()
                ),
            ));
        }
        unreachable!()
    }
    #[cfg(not(windows))]
    {
        fs::rename(source, destination)
    }
}

/// Persist directory-entry changes before a caller commits durable import metadata.
/// On Unix/Linux, syncing the containing directory makes the hard-link/rename
/// durable across a sudden power loss after the file contents were synced.
fn sync_parent_directory(path: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        let parent = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        let directory = File::open(parent)
            .map_err(|e| format!("CUSTODY_SHARE_PARENT_DIR_OPEN_FAILED:{}", e.kind()))?;
        directory
            .sync_all()
            .map_err(|e| format!("CUSTODY_SHARE_PARENT_DIR_SYNC_FAILED:{}", e.kind()))?;
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
    Ok(())
}
pub fn replace_party_share_if_unchanged(
    key_id: &str,
    party: &Party,
    provider: &dyn ShareProtectionProvider,
    out_path: &Path,
    expected_current_sha256: &[u8; 32],
) -> Result<SealedShareEnvelope, String> {
    seal_party_share_inner(
        key_id,
        party,
        provider,
        out_path,
        Some(expected_current_sha256),
    )
}

fn seal_party_share_inner(
    key_id: &str,
    party: &Party,
    provider: &dyn ShareProtectionProvider,
    out_path: &Path,
    replace_if_sha256: Option<&[u8; 32]>,
) -> Result<SealedShareEnvelope, String> {
    let trimmed_key_id = key_id.trim();
    if trimmed_key_id.is_empty() {
        return Err("CUSTODY_SHARE_KEY_ID_EMPTY".to_string());
    }
    let pk_hex = party_compressed_pk_hex(party);
    let aad = build_aad(party.party_index.as_u8(), trimmed_key_id, &pk_hex);
    let plaintext = Zeroizing::new(
        postcard::to_allocvec(party).map_err(|e| format!("CUSTODY_SHARE_SERIALIZE_FAILED:{e}"))?,
    );
    let sealed = provider.seal(trimmed_key_id, &aad, &plaintext)?;
    let nonce_hex = hex::encode(sealed.nonce);
    let ciphertext_hex = hex::encode(&sealed.ciphertext);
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

    // Use a unique same-directory temporary file and an atomic hard-link commit.
    // Unlike rename(), hard_link() never replaces an existing destination, so
    // concurrent/replayed DKG imports cannot overwrite an already provisioned share.
    let file_name = out_path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("sealed-share");
    let tmp_path =
        out_path.with_file_name(format!(".{file_name}.{}.sealed.tmp", uuid::Uuid::new_v4()));
    let write_result = (|| -> Result<(), String> {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        // Set the restrictive mode in open(2) itself; applying chmod after
        // creation leaves a window in which the process umask controls access.
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options
            .open(&tmp_path)
            .map_err(|e| format!("CUSTODY_SHARE_TEMP_CREATE_FAILED:{}", e.kind()))?;
        file.write_all(serialized.as_bytes())
            .map_err(|e| format!("CUSTODY_SHARE_WRITE_FAILED:{}", e.kind()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let metadata = file
                .metadata()
                .map_err(|_| "CUSTODY_SHARE_PERMISSIONS_VERIFY_FAILED".to_string())?;
            if metadata.permissions().mode() & 0o777 != 0o600 {
                return Err("CUSTODY_SHARE_PERMISSIONS_NOT_PRIVATE".to_string());
            }
        }
        file.sync_all()
            .map_err(|e| format!("CUSTODY_SHARE_SYNC_FAILED:{}", e.kind()))?;
        Ok(())
    })();
    if let Err(error) = write_result {
        let _ = fs::remove_file(&tmp_path);
        return Err(error);
    }
    if let Some(expected_sha256) = replace_if_sha256 {
        // Keep the lock through both the optimistic digest check and atomic replacement.
        let _replacement_lock = match ShareReplacementLock::acquire(out_path) {
            Ok(lock) => lock,
            Err(error) => {
                let _ = fs::remove_file(&tmp_path);
                return Err(error);
            }
        };
        let current_sha256 = match sealed_share_digest(out_path) {
            Ok(digest) => digest,
            Err(error) => {
                let _ = fs::remove_file(&tmp_path);
                return Err(format!(
                    "CUSTODY_SHARE_REPLACE_CURRENT_SHARE_INVALID:{error}"
                ));
            }
        };
        if &current_sha256 != expected_sha256 {
            let _ = fs::remove_file(&tmp_path);
            return Err("CUSTODY_SHARE_REPLACE_STALE_CURRENT_SHARE".to_string());
        }
        if let Err(error) = atomic_replace_file(&tmp_path, out_path) {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!(
                "CUSTODY_SHARE_ATOMIC_REPLACE_FAILED:{}",
                error.kind()
            ));
        }
    } else {
        if let Err(error) = fs::hard_link(&tmp_path, out_path) {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!(
                "CUSTODY_SHARE_COMMIT_NO_CLOBBER_FAILED:{}",
                error.kind()
            ));
        }
        let _ = fs::remove_file(&tmp_path);
    }

    sync_parent_directory(out_path)?;
    Ok(envelope)
}

/// Open a sealed share without following a final-component symlink/reparse point.
/// The metadata check is performed against the opened handle, avoiding a
/// symlink_metadata(path) -> reopen(path) time-of-check/time-of-use race.
fn open_share_file_no_follow(path: &Path) -> Result<File, String> {
    #[cfg(unix)]
    let options = {
        use std::os::unix::fs::OpenOptionsExt;
        let mut options = OpenOptions::new();
        options
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC);
        options
    };

    #[cfg(windows)]
    let options = {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        let mut options = OpenOptions::new();
        options
            .read(true)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
        options
    };

    #[cfg(not(any(unix, windows)))]
    return Err("CUSTODY_SHARE_NOFOLLOW_UNSUPPORTED_PLATFORM".to_string());

    #[allow(unused_mut)]
    let file = options
        .open(path)
        .map_err(|e| format!("CUSTODY_SHARE_OPEN_NOFOLLOW_FAILED:{e}"))?;
    let metadata = file
        .metadata()
        .map_err(|e| format!("CUSTODY_SHARE_HANDLE_METADATA_FAILED:{e}"))?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0000_0400;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err("CUSTODY_SHARE_REPARSE_POINT_REJECTED".to_string());
        }
    }

    if !metadata.is_file() {
        return Err("CUSTODY_SHARE_NOT_REGULAR_FILE".to_string());
    }

    Ok(file)
}

/// Hash a bounded share envelope through a no-follow opened handle. Used to
/// bind a refresh commit to the exact share version read at phase 1.
pub fn sealed_share_digest(path: &Path) -> Result<[u8; 32], String> {
    const MAX_SEALED_SHARE_BYTES: u64 = 4 * 1024 * 1024;
    let file = open_share_file_no_follow(path)?;
    let metadata = file
        .metadata()
        .map_err(|_| "CUSTODY_SHARE_HANDLE_METADATA_FAILED")?;
    if metadata.len() == 0 || metadata.len() > MAX_SEALED_SHARE_BYTES {
        return Err("CUSTODY_SHARE_DIGEST_SIZE_INVALID".to_string());
    }
    let mut bytes = Zeroizing::new(Vec::with_capacity(metadata.len() as usize));
    file.take(MAX_SEALED_SHARE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "CUSTODY_SHARE_DIGEST_READ_FAILED")?;
    if bytes.len() as u64 != metadata.len() || bytes.len() as u64 > MAX_SEALED_SHARE_BYTES {
        return Err("CUSTODY_SHARE_DIGEST_SIZE_CHANGED".to_string());
    }
    Ok(Sha256::digest(bytes.as_slice()).into())
}
pub fn unseal_party_share(
    path: &Path,
    expected_party_index: u8,
    expected_key_id: &str,
    provider: &dyn ShareProtectionProvider,
) -> Result<Party, String> {
    const MAX_SEALED_SHARE_BYTES: u64 = 4 * 1024 * 1024;
    let mut file = open_share_file_no_follow(path)?;
    let file_len = file
        .metadata()
        .map_err(|e| format!("CUSTODY_SHARE_HANDLE_METADATA_FAILED:{e}"))?
        .len();
    if file_len > MAX_SEALED_SHARE_BYTES {
        return Err("CUSTODY_SHARE_FILE_TOO_LARGE".to_string());
    }
    file.seek(SeekFrom::Start(0))
        .map_err(|e| format!("CUSTODY_SHARE_SEEK_FAILED:{e}"))?;
    let mut raw = String::new();
    file.take(MAX_SEALED_SHARE_BYTES + 1)
        .read_to_string(&mut raw)
        .map_err(|e| format!("CUSTODY_SHARE_READ_FAILED:{e}"))?;
    if raw.len() as u64 > MAX_SEALED_SHARE_BYTES {
        return Err("CUSTODY_SHARE_FILE_TOO_LARGE".to_string());
    }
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
    let plaintext = provider.unseal(expected_key_id.trim(), &aad, &nonce_bytes, &ciphertext)?;

    let party: Party = postcard::from_bytes(&plaintext)
        .map_err(|e| format!("CUSTODY_SHARE_DESERIALIZE_FAILED:{e}"))?;
    if party.party_index.as_u8() != expected_party_index {
        return Err("CUSTODY_SHARE_INNER_PARTY_MISMATCH".to_string());
    }
    if party_compressed_pk_hex(&party) != envelope.pk_hex {
        return Err("CUSTODY_SHARE_PK_BINDING_MISMATCH".to_string());
    }
    if hex::encode(&party.session_id) != envelope.session_id_hex {
        return Err("CUSTODY_SHARE_SESSION_ID_BINDING_MISMATCH".to_string());
    }
    if hex::encode(party.derivation_data.chain_code) != envelope.chain_code_hex {
        return Err("CUSTODY_SHARE_CHAIN_CODE_BINDING_MISMATCH".to_string());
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

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PeerPackageAttestation {
    pub party_index: u8,
    pub ed25519_pubkey_hex: String,
    pub signature_hex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthenticatedPublicPackage {
    pub version: u32,
    pub protocol: String,
    pub ceremony_id: String,
    pub session_id_hex: String,
    pub key_id: String,
    pub epoch: u64,
    pub threshold: u8,
    pub share_count: u8,
    pub pk_hex: String,
    pub chain_code_hex: String,
    pub account_xpub: String,
    pub account_zpub: String,
    pub root_eth_address: String,
    pub root_tron_address: String,
    pub root_btc_address: String,
    pub public_package: PublicKeyPackage,
    pub transcript_digest_sha256: String,
    pub package_sha256: String,
    pub peer_attestations: Vec<PeerPackageAttestation>,
}

fn is_valid_hex_len(value: &str, expected_bytes: usize) -> bool {
    value.len() == expected_bytes * 2 && value.bytes().all(|b| b.is_ascii_hexdigit())
}

#[allow(clippy::too_many_arguments)]
pub fn compute_public_package_digests(
    protocol: &str,
    ceremony_id: &str,
    session_id_hex: &str,
    key_id: &str,
    epoch: u64,
    pk_hex: &str,
    chain_code_hex: &str,
    account_xpub: &str,
    account_zpub: &str,
    root_eth_address: &str,
    root_tron_address: &str,
    root_btc_address: &str,
    public_package: &PublicKeyPackage,
) -> Result<(String, String), String> {
    if public_package.threshold() != 2 || public_package.share_count() != 3 {
        return Err("CUSTODY_AUTH_PKG_PARAMETERS_INVALID".to_string());
    }
    let mut verifying_shares_parts = Vec::with_capacity(3);
    for idx in 1..=3u8 {
        let pi = PartyIndex::new(idx).map_err(|_| "CUSTODY_AUTH_PKG_PARTY_INVALID".to_string())?;
        let share_pt = public_package
            .verifying_share(pi)
            .ok_or_else(|| "CUSTODY_AUTH_PKG_VERIFYING_SHARE_MISSING".to_string())?;
        verifying_shares_parts.push(format!("p{idx}:{}", hex::encode(share_pt.to_bytes())));
    }
    let transcript_preimage = format!(
        "wayones-public-package-transcript-v1|{}|{}|{}|{}|{}|2|3|{}|{}|{}|{}|{}|{}|{}|{}",
        protocol.trim(),
        ceremony_id.trim(),
        session_id_hex.trim().to_ascii_lowercase(),
        key_id.trim(),
        epoch,
        pk_hex.trim().to_ascii_lowercase(),
        chain_code_hex.trim().to_ascii_lowercase(),
        account_xpub.trim(),
        account_zpub.trim(),
        root_eth_address.trim(),
        root_tron_address.trim(),
        root_btc_address.trim(),
        verifying_shares_parts.join("|")
    );
    let transcript_digest_sha256 = hex::encode(Sha256::digest(transcript_preimage.as_bytes()));
    let pkg_bytes = postcard::to_allocvec(public_package)
        .map_err(|e| format!("CUSTODY_AUTH_PKG_POSTCARD_FAILED:{e}"))?;
    let package_preimage = format!(
        "wayones-authenticated-public-package-v1|{}|{}",
        transcript_digest_sha256,
        hex::encode(pkg_bytes)
    );
    let package_sha256 = hex::encode(Sha256::digest(package_preimage.as_bytes()));
    Ok((transcript_digest_sha256, package_sha256))
}

#[allow(clippy::too_many_arguments)]
pub fn build_authenticated_public_package(
    protocol: &str,
    ceremony_id: &str,
    session_id_hex: &str,
    key_id: &str,
    epoch: u64,
    pk_hex: &str,
    chain_code_hex: &str,
    account_xpub: &str,
    account_zpub: &str,
    root_eth_address: &str,
    root_tron_address: &str,
    root_btc_address: &str,
    public_package: PublicKeyPackage,
) -> Result<AuthenticatedPublicPackage, String> {
    let norm_session = session_id_hex.trim().to_ascii_lowercase();
    let norm_pk = pk_hex.trim().to_ascii_lowercase();
    let norm_cc = chain_code_hex.trim().to_ascii_lowercase();
    if !is_valid_hex_len(&norm_session, 32)
        || !is_valid_hex_len(&norm_pk, 33)
        || !is_valid_hex_len(&norm_cc, 32)
    {
        return Err("CUSTODY_AUTH_PKG_HEX_FIELD_INVALID".to_string());
    }
    let (transcript_digest_sha256, package_sha256) = compute_public_package_digests(
        protocol,
        ceremony_id,
        &norm_session,
        key_id,
        epoch,
        &norm_pk,
        &norm_cc,
        account_xpub,
        account_zpub,
        root_eth_address,
        root_tron_address,
        root_btc_address,
        &public_package,
    )?;
    Ok(AuthenticatedPublicPackage {
        version: 1,
        protocol: protocol.trim().to_string(),
        ceremony_id: ceremony_id.trim().to_string(),
        session_id_hex: norm_session,
        key_id: key_id.trim().to_string(),
        epoch,
        threshold: 2,
        share_count: 3,
        pk_hex: norm_pk,
        chain_code_hex: norm_cc,
        account_xpub: account_xpub.trim().to_string(),
        account_zpub: account_zpub.trim().to_string(),
        root_eth_address: root_eth_address.trim().to_string(),
        root_tron_address: root_tron_address.trim().to_string(),
        root_btc_address: root_btc_address.trim().to_string(),
        public_package,
        transcript_digest_sha256,
        package_sha256,
        peer_attestations: Vec::new(),
    })
}

fn package_attestation_message(pkg: &AuthenticatedPublicPackage, party_index: u8) -> Vec<u8> {
    format!(
        "wayones-peer-package-attestation-v1|{}|{}|{}|{}|{}",
        pkg.package_sha256, party_index, pkg.key_id, pkg.session_id_hex, pkg.epoch
    )
    .into_bytes()
}

pub fn sign_public_package_attestation(
    pkg: &AuthenticatedPublicPackage,
    party_index: u8,
    signing_key: &SigningKey,
) -> Result<PeerPackageAttestation, String> {
    if !(1..=3).contains(&party_index) {
        return Err("CUSTODY_AUTH_PKG_PARTY_INVALID".to_string());
    }
    let (expected_transcript, expected_pkg_hash) = compute_public_package_digests(
        &pkg.protocol,
        &pkg.ceremony_id,
        &pkg.session_id_hex,
        &pkg.key_id,
        pkg.epoch,
        &pkg.pk_hex,
        &pkg.chain_code_hex,
        &pkg.account_xpub,
        &pkg.account_zpub,
        &pkg.root_eth_address,
        &pkg.root_tron_address,
        &pkg.root_btc_address,
        &pkg.public_package,
    )?;
    if expected_transcript != pkg.transcript_digest_sha256
        || expected_pkg_hash != pkg.package_sha256
    {
        return Err("CUSTODY_AUTH_PKG_DIGEST_MISMATCH".to_string());
    }
    let msg = package_attestation_message(pkg, party_index);
    let sig = signing_key.sign(&msg);
    Ok(PeerPackageAttestation {
        party_index,
        ed25519_pubkey_hex: hex::encode(signing_key.verifying_key().to_bytes()),
        signature_hex: hex::encode(sig.to_bytes()),
    })
}

pub fn verify_authenticated_public_package(
    pkg: &AuthenticatedPublicPackage,
    expected_key_id: &str,
    trusted_peer_pubkeys: &BTreeMap<u8, String>,
) -> Result<(), String> {
    if pkg.version != 1
        || pkg.threshold != 2
        || pkg.share_count != 3
        || pkg.public_package.threshold() != 2
        || pkg.public_package.share_count() != 3
    {
        return Err("CUSTODY_AUTH_PKG_PARAMETERS_INVALID".to_string());
    }
    if pkg.key_id != expected_key_id.trim() || pkg.key_id.is_empty() || pkg.ceremony_id.is_empty() {
        return Err("CUSTODY_AUTH_PKG_KEY_OR_CEREMONY_INVALID".to_string());
    }
    if !is_valid_hex_len(&pkg.session_id_hex, 32)
        || !is_valid_hex_len(&pkg.pk_hex, 33)
        || !is_valid_hex_len(&pkg.chain_code_hex, 32)
    {
        return Err("CUSTODY_AUTH_PKG_HEX_FIELD_INVALID".to_string());
    }
    let pkg_vk_hex = hex::encode(pkg.public_package.verifying_key().to_bytes());
    if pkg_vk_hex != pkg.pk_hex.to_ascii_lowercase() {
        return Err("CUSTODY_AUTH_PKG_GROUP_KEY_MISMATCH".to_string());
    }
    let (expected_transcript, expected_pkg_hash) = compute_public_package_digests(
        &pkg.protocol,
        &pkg.ceremony_id,
        &pkg.session_id_hex,
        &pkg.key_id,
        pkg.epoch,
        &pkg.pk_hex,
        &pkg.chain_code_hex,
        &pkg.account_xpub,
        &pkg.account_zpub,
        &pkg.root_eth_address,
        &pkg.root_tron_address,
        &pkg.root_btc_address,
        &pkg.public_package,
    )?;
    if expected_transcript != pkg.transcript_digest_sha256
        || expected_pkg_hash != pkg.package_sha256
    {
        return Err("CUSTODY_AUTH_PKG_DIGEST_MISMATCH".to_string());
    }
    if trusted_peer_pubkeys.len() != 3 || pkg.peer_attestations.len() != 3 {
        return Err("CUSTODY_AUTH_PKG_ATTESTATION_QUORUM_INVALID".to_string());
    }
    let mut seen_parties = BTreeSet::new();
    for att in &pkg.peer_attestations {
        if !(1..=3).contains(&att.party_index) || !seen_parties.insert(att.party_index) {
            return Err("CUSTODY_AUTH_PKG_ATTESTATION_PARTY_INVALID".to_string());
        }
        let expected_pub = trusted_peer_pubkeys
            .get(&att.party_index)
            .ok_or_else(|| "CUSTODY_AUTH_PKG_TRUSTED_PEER_MISSING".to_string())?;
        if !expected_pub
            .trim()
            .eq_ignore_ascii_case(att.ed25519_pubkey_hex.trim())
        {
            return Err("CUSTODY_AUTH_PKG_PEER_PUBKEY_MISMATCH".to_string());
        }
        let pk_bytes = hex::decode(expected_pub.trim())
            .map_err(|_| "CUSTODY_AUTH_PKG_PEER_PUBKEY_HEX_INVALID".to_string())?;
        let pk_arr: [u8; 32] = pk_bytes
            .try_into()
            .map_err(|_| "CUSTODY_AUTH_PKG_PEER_PUBKEY_LEN_INVALID".to_string())?;
        let vk = VerifyingKey::from_bytes(&pk_arr)
            .map_err(|_| "CUSTODY_AUTH_PKG_PEER_PUBKEY_INVALID".to_string())?;
        let sig_bytes = hex::decode(att.signature_hex.trim())
            .map_err(|_| "CUSTODY_AUTH_PKG_SIG_HEX_INVALID".to_string())?;
        let sig = Ed25519Sig::from_slice(&sig_bytes)
            .map_err(|_| "CUSTODY_AUTH_PKG_SIG_INVALID".to_string())?;
        let msg = package_attestation_message(pkg, att.party_index);
        vk.verify_strict(&msg, &sig)
            .map_err(|_| "CUSTODY_AUTH_PKG_ATTESTATION_SIGNATURE_INVALID".to_string())?;
    }
    Ok(())
}

pub fn save_authenticated_public_package(
    pkg: &AuthenticatedPublicPackage,
    out_path: &Path,
    replace_if_file_sha256: Option<&[u8; 32]>,
) -> Result<[u8; 32], String> {
    if let Some(parent) = out_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("CUSTODY_AUTH_PKG_DIR_FAILED:{e}"))?;
    }
    let payload = serde_json::to_vec_pretty(pkg)
        .map_err(|e| format!("CUSTODY_AUTH_PKG_ENCODE_FAILED:{e}"))?;
    let file_sha256: [u8; 32] = Sha256::digest(&payload).into();
    let tmp_name = format!(
        ".{}.tmp.{}.{}",
        out_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("public_package"),
        std::process::id(),
        uuid::Uuid::new_v4()
    );
    let tmp_path = out_path.with_file_name(tmp_name);
    let write_result = (|| -> Result<(), String> {
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut file = opts
            .open(&tmp_path)
            .map_err(|e| format!("CUSTODY_AUTH_PKG_TMP_OPEN_FAILED:{e}"))?;
        file.write_all(&payload)
            .map_err(|e| format!("CUSTODY_AUTH_PKG_TMP_WRITE_FAILED:{e}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let meta = file
                .metadata()
                .map_err(|_| "CUSTODY_AUTH_PKG_TMP_META_FAILED".to_string())?;
            if meta.permissions().mode() & 0o777 != 0o600 {
                return Err("CUSTODY_AUTH_PKG_PERMISSIONS_NOT_PRIVATE".to_string());
            }
        }
        file.sync_all()
            .map_err(|e| format!("CUSTODY_AUTH_PKG_SYNC_FAILED:{e}"))?;
        Ok(())
    })();
    if let Err(err) = write_result {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Some(expected_sha) = replace_if_file_sha256 {
        let _replacement_lock = match ShareReplacementLock::acquire(out_path) {
            Ok(lock) => lock,
            Err(err) => {
                let _ = fs::remove_file(&tmp_path);
                return Err(err);
            }
        };
        let current_sha = match sealed_share_digest(out_path) {
            Ok(d) => d,
            Err(err) => {
                let _ = fs::remove_file(&tmp_path);
                return Err(format!("CUSTODY_AUTH_PKG_REPLACE_CURRENT_INVALID:{err}"));
            }
        };
        if &current_sha != expected_sha {
            let _ = fs::remove_file(&tmp_path);
            return Err("CUSTODY_AUTH_PKG_REPLACE_STALE_CURRENT".to_string());
        }
        if let Err(err) = atomic_replace_file(&tmp_path, out_path) {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!("CUSTODY_AUTH_PKG_ATOMIC_REPLACE_FAILED:{err}"));
        }
    } else {
        if let Err(err) = fs::hard_link(&tmp_path, out_path) {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!("CUSTODY_AUTH_PKG_COMMIT_NO_CLOBBER_FAILED:{err}"));
        }
        let _ = fs::remove_file(&tmp_path);
    }
    sync_parent_directory(out_path)?;
    Ok(file_sha256)
}

pub fn load_authenticated_public_package(
    path: &Path,
    expected_key_id: &str,
) -> Result<(AuthenticatedPublicPackage, [u8; 32]), String> {
    const MAX_PKG_BYTES: u64 = 4 * 1024 * 1024;
    let file = open_share_file_no_follow(path)?;
    let meta = file
        .metadata()
        .map_err(|_| "CUSTODY_AUTH_PKG_METADATA_FAILED".to_string())?;
    if meta.len() == 0 || meta.len() > MAX_PKG_BYTES {
        return Err("CUSTODY_AUTH_PKG_SIZE_INVALID".to_string());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if meta.uid() != unsafe { libc::geteuid() } || meta.mode() & 0o777 != 0o600 {
            return Err("CUSTODY_AUTH_PKG_PERMISSIONS_NOT_PRIVATE".to_string());
        }
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    file.take(MAX_PKG_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "CUSTODY_AUTH_PKG_READ_FAILED".to_string())?;
    if bytes.len() as u64 != meta.len() {
        return Err("CUSTODY_AUTH_PKG_SIZE_CHANGED".to_string());
    }
    let file_sha256: [u8; 32] = Sha256::digest(&bytes).into();
    let pkg: AuthenticatedPublicPackage = serde_json::from_slice(&bytes)
        .map_err(|e| format!("CUSTODY_AUTH_PKG_DECODE_FAILED:{e}"))?;
    if pkg.version != 1 || pkg.key_id != expected_key_id.trim() {
        return Err("CUSTODY_AUTH_PKG_KEY_ID_MISMATCH".to_string());
    }
    Ok((pkg, file_sha256))
}

#[cfg(feature = "pkcs11-hsm")]
pub mod pkcs11;

#[cfg(test)]
mod share_replacement_lock_tests {
    use super::ShareReplacementLock;
    use std::sync::mpsc;
    use std::time::Duration;

    #[test]
    fn sidecar_lock_serializes_independent_open_handles() {
        let dir = tempfile::tempdir().unwrap();
        let share = dir.path().join("party-1.sealed.json");
        let first = ShareReplacementLock::acquire(&share).unwrap();
        let (tx, rx) = mpsc::channel();
        let second_share = share.clone();
        let waiter = std::thread::spawn(move || {
            let _second = ShareReplacementLock::acquire(&second_share).unwrap();
            tx.send(()).unwrap();
        });
        assert!(rx.recv_timeout(Duration::from_millis(150)).is_err());
        drop(first);
        rx.recv_timeout(Duration::from_secs(2)).unwrap();
        waiter.join().unwrap();
        assert!(dir
            .path()
            .join(".party-1.sealed.json.replace.lock")
            .is_file());
    }

    #[test]
    fn lock_child_process_helper() {
        let Some(share) = std::env::var_os("WAYONES_LOCK_CHILD_SHARE") else {
            return;
        };
        let ready = std::path::PathBuf::from(std::env::var_os("WAYONES_LOCK_CHILD_READY").unwrap());
        let acquired =
            std::path::PathBuf::from(std::env::var_os("WAYONES_LOCK_CHILD_ACQUIRED").unwrap());
        std::fs::write(ready, b"ready").unwrap();
        let _lock = ShareReplacementLock::acquire(std::path::Path::new(&share)).unwrap();
        std::fs::write(acquired, b"acquired").unwrap();
    }

    #[test]
    fn sidecar_lock_serializes_separate_processes() {
        use std::process::{Command, Stdio};
        use std::thread;
        use std::time::Instant;

        let dir = tempfile::tempdir().unwrap();
        let share = dir.path().join("party-process.sealed.json");
        let ready = dir.path().join("child-ready");
        let acquired = dir.path().join("child-acquired");
        let first = ShareReplacementLock::acquire(&share).unwrap();
        let mut child = Command::new(std::env::current_exe().unwrap())
            .arg("--exact")
            .arg("share_store::share_replacement_lock_tests::lock_child_process_helper")
            .arg("--nocapture")
            .env("WAYONES_LOCK_CHILD_SHARE", &share)
            .env("WAYONES_LOCK_CHILD_READY", &ready)
            .env("WAYONES_LOCK_CHILD_ACQUIRED", &acquired)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while !ready.exists() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(10));
        }
        assert!(
            ready.exists(),
            "child process did not reach the lock attempt"
        );
        thread::sleep(Duration::from_millis(150));
        assert!(
            !acquired.exists(),
            "child acquired the lock while parent still held it"
        );
        drop(first);
        let status = child.wait().unwrap();
        assert!(status.success(), "child lock process failed: {status}");
        assert!(
            acquired.exists(),
            "child did not acquire the lock after release"
        );
    }
}

#[cfg(test)]
mod cloudflare_unwrapper_contract_tests {
    use super::*;

    struct MustNotBeCalled;
    impl CloudflareShareUnwrapper for MustNotBeCalled {
        fn unseal_cloudflare_share(
            &self,
            _key_id: &str,
            _aad: &[u8],
            _nonce: &[u8; 12],
            _ciphertext: &[u8],
        ) -> Result<Zeroizing<Vec<u8>>, String> {
            panic!("invalid envelope must be rejected before HSM/KMS invocation");
        }
    }

    #[test]
    fn hsm_import_rejects_invalid_party_before_unwrap() {
        let err = import_cloudflare_dkg_share_with_unwrapper(
            b"{}",
            "session_1234567890123456",
            "key_1234567890123456",
            0,
            &MustNotBeCalled,
            &MustNotBeCalledProtection,
            Path::new("unused"),
        )
        .unwrap_err();
        assert_eq!(err, "CUSTODY_DKG_IMPORT_BINDING_INVALID");
    }

    struct MustNotBeCalledProtection;
    impl ShareProtectionProvider for MustNotBeCalledProtection {
        fn seal(
            &self,
            _key_id: &str,
            _aad: &[u8],
            _plaintext: &[u8],
        ) -> Result<SealedSharePayload, String> {
            panic!("must not seal invalid input")
        }
        fn unseal(
            &self,
            _key_id: &str,
            _aad: &[u8],
            _nonce: &[u8],
            _ciphertext: &[u8],
        ) -> Result<Zeroizing<Vec<u8>>, String> {
            panic!("must not unseal invalid input")
        }
    }
}

#[cfg(all(test, unix))]
mod share_directory_durability_tests {
    use super::sync_parent_directory;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn parent_directory_sync_succeeds_after_share_entry_creation() {
        let dir = tempdir().unwrap();
        let share = dir.path().join("peer-1.sealed");
        fs::write(&share, b"sealed fixture").unwrap();
        sync_parent_directory(&share).unwrap();
        assert!(share.is_file());
    }
}
