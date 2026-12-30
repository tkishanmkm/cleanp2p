use super::{CloudflareShareUnwrapper, SealedSharePayload, ShareProtectionProvider};
use cryptoki::context::{CInitializeArgs, CInitializeFlags, Pkcs11};
use cryptoki::mechanism::aead::GcmParams;
use cryptoki::mechanism::{Mechanism, MechanismType};
use cryptoki::object::{Attribute, AttributeType, KeyType, ObjectClass};
use cryptoki::session::{Session, UserType};
use cryptoki::types::AuthPin;
use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use zeroize::Zeroizing;

/// In production, load PKCS#11 modules only from absolute, root-owned, non-writable
/// paths with no symlink components. This prevents an unprivileged actor from
/// replacing the provider library or redirecting the daemon to a different module.
pub fn validate_pkcs11_module_path(module: &str, production: bool) -> Result<(), String> {
    if !production {
        return Ok(());
    }
    let path = Path::new(module);
    if !path.is_absolute()
        || path
            .components()
            .any(|component| matches!(component, Component::CurDir | Component::ParentDir))
    {
        return Err("CUSTODY_PKCS11_MODULE_PATH_NOT_ABSOLUTE_OR_CANONICAL".to_string());
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let mut current = PathBuf::from("/");
        let components: Vec<_> = path.components().skip(1).collect();
        if components.is_empty() {
            return Err("CUSTODY_PKCS11_MODULE_PATH_NOT_FILE".to_string());
        }
        for (index, component) in components.iter().enumerate() {
            current.push(component.as_os_str());
            let metadata = std::fs::symlink_metadata(&current)
                .map_err(|_| "CUSTODY_PKCS11_MODULE_PATH_UNTRUSTED".to_string())?;
            if metadata.file_type().is_symlink()
                || metadata.uid() != 0
                || metadata.mode() & 0o022 != 0
            {
                return Err("CUSTODY_PKCS11_MODULE_PATH_UNTRUSTED".to_string());
            }
            let is_file = index + 1 == components.len();
            if (is_file && !metadata.file_type().is_file())
                || (!is_file && !metadata.file_type().is_dir())
            {
                return Err("CUSTODY_PKCS11_MODULE_PATH_TYPE_INVALID".to_string());
            }
        }
        Ok(())
    }
    #[cfg(not(unix))]
    {
        let _ = PathBuf::from(path);
        Err("CUSTODY_PKCS11_PRODUCTION_REQUIRES_UNIX_MODULE_PATH_CHECKS".to_string())
    }
}

/// Trim a PIN in place so no additional ordinary plaintext String is allocated.
fn trim_zeroizing_pin(
    mut contents: Zeroizing<String>,
    empty_error: &str,
) -> Result<Zeroizing<String>, String> {
    let trim_start = contents.len() - contents.trim_start().len();
    let trim_end = contents.trim_end().len();
    if trim_start >= trim_end {
        return Err(empty_error.to_string());
    }
    contents.truncate(trim_end);
    contents.drain(..trim_start);
    Ok(contents)
}

/// Load the token PIN from exactly one source. systemd credentials are supplied via
/// WAYONES_PKCS11_USER_PIN_FILE; plaintext environment variables remain supported
/// only for deployments with an external secret injector.
fn load_pin_from_sources(
    pin_env: Option<String>,
    pin_file_env: Option<String>,
) -> Result<Zeroizing<String>, String> {
    match (pin_env, pin_file_env) {
        (Some(_), Some(_)) => Err("CUSTODY_PKCS11_PIN_SOURCE_AMBIGUOUS".to_string()),
        (Some(pin), None) => trim_zeroizing_pin(Zeroizing::new(pin), "CUSTODY_PKCS11_PIN_EMPTY"),
        (None, Some(path)) => {
            let path = path.trim();
            if path.is_empty() {
                return Err("CUSTODY_PKCS11_PIN_FILE_PATH_EMPTY".to_string());
            }
            // On Unix, open the credential with O_NOFOLLOW and validate the opened
            // descriptor to prevent symlink substitution between metadata and read.
            #[cfg(unix)]
            let contents = {
                use std::io::Read;
                use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
                let file = std::fs::OpenOptions::new()
                    .read(true)
                    .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
                    .open(path)
                    .map_err(|_| "CUSTODY_PKCS11_PIN_FILE_OPEN_FAILED".to_string())?;
                let metadata = file
                    .metadata()
                    .map_err(|_| "CUSTODY_PKCS11_PIN_FILE_METADATA_FAILED".to_string())?;
                if !metadata.is_file()
                    || metadata.len() == 0
                    || metadata.len() > 4096
                    || metadata.uid() != unsafe { libc::geteuid() }
                    || metadata.mode() & 0o077 != 0
                {
                    return Err(
                        "CUSTODY_PKCS11_PIN_FILE_TYPE_SIZE_OR_PERMISSION_INVALID".to_string()
                    );
                }
                let mut contents = Zeroizing::new(String::with_capacity(metadata.len() as usize));
                file.take(4097)
                    .read_to_string(&mut contents)
                    .map_err(|_| "CUSTODY_PKCS11_PIN_FILE_ENCODING_OR_READ_FAILED".to_string())?;
                if contents.is_empty() || contents.len() > 4096 {
                    return Err("CUSTODY_PKCS11_PIN_FILE_TYPE_OR_SIZE_INVALID".to_string());
                }
                contents
            };
            #[cfg(not(unix))]
            let contents = {
                use std::io::Read;
                let metadata = std::fs::symlink_metadata(path)
                    .map_err(|_| "CUSTODY_PKCS11_PIN_FILE_METADATA_FAILED".to_string())?;
                if !metadata.file_type().is_file() || metadata.len() == 0 || metadata.len() > 4096 {
                    return Err("CUSTODY_PKCS11_PIN_FILE_TYPE_OR_SIZE_INVALID".to_string());
                }
                let file = std::fs::File::open(path)
                    .map_err(|_| "CUSTODY_PKCS11_PIN_FILE_OPEN_FAILED".to_string())?;
                let mut contents = Zeroizing::new(String::with_capacity(metadata.len() as usize));
                file.take(4097)
                    .read_to_string(&mut contents)
                    .map_err(|_| "CUSTODY_PKCS11_PIN_FILE_ENCODING_OR_READ_FAILED".to_string())?;
                if contents.is_empty() || contents.len() > 4096 {
                    return Err("CUSTODY_PKCS11_PIN_FILE_TYPE_OR_SIZE_INVALID".to_string());
                }
                contents
            };
            trim_zeroizing_pin(contents, "CUSTODY_PKCS11_PIN_FILE_EMPTY")
        }
        (None, None) => Err("CUSTODY_PKCS11_PIN_SOURCE_MISSING".to_string()),
    }
}

/// Uses only pre-provisioned non-exportable AES-256 key objects; never creates or exports key material.
pub struct Pkcs11ShareProtection {
    _context: Pkcs11,
    session: Mutex<Session>,
    key_handles: HashMap<String, cryptoki::object::ObjectHandle>,
}
impl std::fmt::Debug for Pkcs11ShareProtection {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Pkcs11ShareProtection")
            .field("configured_logical_key_count", &self.key_handles.len())
            .field("key_handles", &"[REDACTED]")
            .finish()
    }
}

/// Enforce that a peer's token configuration is explicitly bound to its DKLS party index.
/// Production peers must use systemd's credential file, never a plaintext PIN env var.
pub fn validate_peer_token_binding(
    expected_party_index: u8,
    configured_peer_index: Option<&str>,
    inline_pin_present: bool,
) -> Result<(), String> {
    if !(1..=3).contains(&expected_party_index) {
        return Err("CUSTODY_PKCS11_EXPECTED_PARTY_INDEX_INVALID".to_string());
    }
    let configured = configured_peer_index
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "CUSTODY_PKCS11_PEER_INDEX_MISSING".to_string())?;
    if configured != expected_party_index.to_string() {
        return Err("CUSTODY_PKCS11_PEER_INDEX_MISMATCH".to_string());
    }
    if inline_pin_present {
        return Err("CUSTODY_PKCS11_INLINE_PIN_FORBIDDEN_FOR_PEER".to_string());
    }
    Ok(())
}

/// Mapping is an explicit JSON array of [logical_key_id, object_id_hex] pairs.
/// An array (rather than a JSON object) lets us reject duplicate logical IDs.
fn parse_key_object_mapping(
    allowed_key_ids: &[String],
    raw: &str,
) -> Result<HashMap<String, Vec<u8>>, String> {
    if allowed_key_ids.is_empty() {
        return Err("CUSTODY_PKCS11_ALLOWED_KEY_IDS_EMPTY".to_string());
    }
    let mut allowed = HashSet::new();
    for key_id in allowed_key_ids {
        if key_id.is_empty()
            || key_id.len() > 128
            || !key_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
            || !allowed.insert(key_id.clone())
        {
            return Err("CUSTODY_PKCS11_ALLOWED_KEY_ID_INVALID_OR_DUPLICATE".to_string());
        }
    }
    let entries: Vec<(String, String)> = serde_json::from_str(raw)
        .map_err(|_| "CUSTODY_PKCS11_KEY_OBJECTS_JSON_INVALID".to_string())?;
    if entries.len() != allowed.len() {
        return Err("CUSTODY_PKCS11_KEY_OBJECT_MAPPING_COUNT_MISMATCH".to_string());
    }
    let mut mapping = HashMap::with_capacity(entries.len());
    let mut object_ids = HashSet::new();
    for (logical_key_id, object_id_hex) in entries {
        if !allowed.contains(&logical_key_id) || mapping.contains_key(&logical_key_id) {
            return Err("CUSTODY_PKCS11_KEY_OBJECT_LOGICAL_ID_INVALID_OR_DUPLICATE".to_string());
        }
        let object_id = hex::decode(object_id_hex.trim())
            .map_err(|_| "CUSTODY_PKCS11_OBJECT_ID_INVALID_HEX".to_string())?;
        if object_id.is_empty() || object_id.len() > 64 || !object_ids.insert(object_id.clone()) {
            return Err("CUSTODY_PKCS11_OBJECT_ID_EMPTY_TOO_LARGE_OR_REUSED".to_string());
        }
        mapping.insert(logical_key_id, object_id);
    }
    if mapping.len() != allowed.len() {
        return Err("CUSTODY_PKCS11_KEY_OBJECT_MAPPING_INCOMPLETE".to_string());
    }
    Ok(mapping)
}

fn find_verified_aes256_key(
    session: &Session,
    object_id: &[u8],
) -> Result<cryptoki::object::ObjectHandle, String> {
    let template = [
        Attribute::Class(ObjectClass::SECRET_KEY),
        Attribute::KeyType(KeyType::AES),
        Attribute::Id(object_id.to_vec()),
    ];
    let objects = session
        .find_objects(&template)
        .map_err(|e| format!("CUSTODY_PKCS11_KEY_LOOKUP_FAILED:{e}"))?;
    if objects.len() != 1 {
        return Err(format!(
            "CUSTODY_PKCS11_KEY_MATCH_COUNT_INVALID:{}",
            objects.len()
        ));
    }
    let handle = objects[0];
    let attrs = session
        .get_attributes(
            handle,
            &[
                AttributeType::Class,
                AttributeType::KeyType,
                AttributeType::ValueLen,
                AttributeType::Sensitive,
                AttributeType::Extractable,
                AttributeType::AlwaysSensitive,
                AttributeType::NeverExtractable,
                AttributeType::Encrypt,
                AttributeType::Decrypt,
                AttributeType::Token,
                AttributeType::Private,
                AttributeType::Modifiable,
                AttributeType::Copyable,
                AttributeType::AllowedMechanisms,
            ],
        )
        .map_err(|e| format!("CUSTODY_PKCS11_KEY_POLICY_READ_FAILED:{e}"))?;
    if !key_policy_attributes_proven(&attrs) {
        return Err("CUSTODY_PKCS11_KEY_POLICY_NOT_PROVEN".to_string());
    }
    Ok(handle)
}

/// Validate persistent key policy independently of a live token, enabling
/// regression tests for fail-closed attribute enforcement without HSM hardware.
fn key_policy_attributes_proven(attrs: &[Attribute]) -> bool {
    let (
        mut class_ok,
        mut type_ok,
        mut len_ok,
        mut sensitive_ok,
        mut extractable_ok,
        mut always_sensitive_ok,
        mut never_extractable_ok,
        mut encrypt_ok,
        mut decrypt_ok,
        mut token_object_ok,
        mut private_ok,
        mut modifiable_ok,
        mut copyable_ok,
        mut allowed_mechanisms_ok,
    ) = (
        false, false, false, false, false, false, false, false, false, false, false, false, false,
        false,
    );
    let mut seen_attributes = HashSet::new();
    for attr in attrs {
        if !seen_attributes.insert(attr.attribute_type()) {
            return false;
        }
        match attr {
            Attribute::Class(v) => {
                if class_ok {
                    return false;
                }
                class_ok = *v == ObjectClass::SECRET_KEY;
            }
            Attribute::KeyType(v) => {
                if type_ok {
                    return false;
                }
                type_ok = *v == KeyType::AES;
            }
            Attribute::ValueLen(v) => {
                if len_ok {
                    return false;
                }
                len_ok = usize::from(*v) == 32;
            }
            Attribute::Sensitive(v) => {
                if sensitive_ok {
                    return false;
                }
                sensitive_ok = *v;
            }
            Attribute::Extractable(v) => {
                if extractable_ok {
                    return false;
                }
                extractable_ok = !v;
            }
            Attribute::AlwaysSensitive(v) => {
                if always_sensitive_ok {
                    return false;
                }
                always_sensitive_ok = *v;
            }
            Attribute::NeverExtractable(v) => {
                if never_extractable_ok {
                    return false;
                }
                never_extractable_ok = *v;
            }
            Attribute::Encrypt(v) => {
                if encrypt_ok {
                    return false;
                }
                encrypt_ok = *v;
            }
            Attribute::Decrypt(v) => {
                if decrypt_ok {
                    return false;
                }
                decrypt_ok = *v;
            }
            Attribute::Token(v) => {
                if token_object_ok {
                    return false;
                }
                token_object_ok = *v;
            }
            Attribute::Private(v) => {
                if private_ok {
                    return false;
                }
                private_ok = *v;
            }
            Attribute::Modifiable(v) => {
                if modifiable_ok {
                    return false;
                }
                modifiable_ok = !v;
            }
            Attribute::Copyable(v) => {
                if copyable_ok {
                    return false;
                }
                copyable_ok = !v;
            }
            Attribute::AllowedMechanisms(v) => {
                if allowed_mechanisms_ok {
                    return false;
                }
                allowed_mechanisms_ok = !v.is_empty()
                    && v.iter()
                        .all(|mechanism| *mechanism == MechanismType::AES_GCM);
            }
            _ => {}
        }
    }
    class_ok
        && type_ok
        && len_ok
        && sensitive_ok
        && extractable_ok
        && always_sensitive_ok
        && never_extractable_ok
        && encrypt_ok
        && decrypt_ok
        && token_object_ok
        && private_ok
        && modifiable_ok
        && copyable_ok
        && allowed_mechanisms_ok
}

/// Prove that the token can actually perform authenticated AES-GCM operations
/// with this object. Attribute flags alone are not sufficient: some providers
/// expose policy metadata while the configured mechanism is unavailable.
fn verify_aes_gcm_key_operation(
    session: &Session,
    handle: cryptoki::object::ObjectHandle,
) -> Result<(), String> {
    let mut nonce = [0u8; 12];
    session
        .generate_random_slice(&mut nonce)
        .map_err(|_| "CUSTODY_PKCS11_SELF_TEST_RANDOM_FAILED".to_string())?;

    let aad = b"wayones-pkcs11-startup-self-test-v1";
    let plaintext = Zeroizing::new(vec![0x5au8; 32]);
    let ciphertext = {
        let params = GcmParams::new(&mut nonce, aad, 128.into())
            .map_err(|_| "CUSTODY_PKCS11_SELF_TEST_PARAMS_FAILED".to_string())?;
        session
            .encrypt(&Mechanism::AesGcm(params), handle, &plaintext)
            .map_err(|_| "CUSTODY_PKCS11_SELF_TEST_ENCRYPT_FAILED".to_string())?
    };
    if ciphertext.len() != plaintext.len() + 16 {
        return Err("CUSTODY_PKCS11_SELF_TEST_CIPHERTEXT_LENGTH_INVALID".to_string());
    }

    let mut decrypt_nonce = nonce;
    let opened = {
        let params = GcmParams::new(&mut decrypt_nonce, aad, 128.into())
            .map_err(|_| "CUSTODY_PKCS11_SELF_TEST_PARAMS_FAILED".to_string())?;
        session
            .decrypt(&Mechanism::AesGcm(params), handle, &ciphertext)
            .map_err(|_| "CUSTODY_PKCS11_SELF_TEST_DECRYPT_FAILED".to_string())?
    };
    let opened = Zeroizing::new(opened);
    if opened.as_slice() != plaintext.as_slice() {
        return Err("CUSTODY_PKCS11_SELF_TEST_ROUNDTRIP_MISMATCH".to_string());
    }
    Ok(())
}

fn validate_hardware_slot_requirement(
    production_mode: bool,
    hardware_slot: bool,
) -> Result<(), String> {
    if production_mode && !hardware_slot {
        return Err("CUSTODY_PKCS11_PRODUCTION_REQUIRES_HARDWARE_SLOT".to_string());
    }
    Ok(())
}
fn validate_canonical_logical_key_id(key_id: &str) -> Result<(), String> {
    if key_id.is_empty() || key_id.trim() != key_id {
        return Err("CUSTODY_PKCS11_LOGICAL_KEY_ID_NOT_ALLOWLISTED".to_string());
    }
    Ok(())
}

impl Pkcs11ShareProtection {
    /// Required: WAYONES_PKCS11_MODULE, _TOKEN_LABEL, _TOKEN_SERIAL, and
    /// WAYONES_PKCS11_KEY_OBJECTS_JSON; PIN must come from exactly one supported source.
    /// Production peer daemons additionally require the systemd credential file.
    pub fn from_env(allowed_key_ids: &[String]) -> Result<Self, String> {
        fn required(name: &str) -> Result<String, String> {
            std::env::var(name)
                .map_err(|_| format!("CUSTODY_PKCS11_ENV_MISSING:{name}"))
                .and_then(|v| {
                    if v.trim().is_empty() {
                        Err(format!("CUSTODY_PKCS11_ENV_EMPTY:{name}"))
                    } else {
                        Ok(v)
                    }
                })
        }
        let module = required("WAYONES_PKCS11_MODULE")?;
        let production_mode = std::env::var("CUSTODY_ENV").ok().as_deref() == Some("production");
        validate_pkcs11_module_path(&module, production_mode)?;
        let expected_label = required("WAYONES_PKCS11_TOKEN_LABEL")?;
        let expected_serial = required("WAYONES_PKCS11_TOKEN_SERIAL")?;
        let pin = load_pin_from_sources(
            std::env::var("WAYONES_PKCS11_USER_PIN").ok(),
            std::env::var("WAYONES_PKCS11_USER_PIN_FILE").ok(),
        )?;
        let raw_mapping = Zeroizing::new(required("WAYONES_PKCS11_KEY_OBJECTS_JSON")?);
        let mapping = parse_key_object_mapping(allowed_key_ids, &raw_mapping)?;

        let context =
            Pkcs11::new(module).map_err(|e| format!("CUSTODY_PKCS11_MODULE_LOAD_FAILED:{e}"))?;
        context
            .initialize(CInitializeArgs::new(CInitializeFlags::OS_LOCKING_OK))
            .map_err(|e| format!("CUSTODY_PKCS11_INITIALIZE_FAILED:{e}"))?;
        let slots = context
            .get_slots_with_token()
            .map_err(|e| format!("CUSTODY_PKCS11_SLOT_ENUMERATION_FAILED:{e}"))?;
        let mut matches = Vec::new();
        for slot in slots {
            let info = context
                .get_token_info(slot)
                .map_err(|e| format!("CUSTODY_PKCS11_TOKEN_INFO_FAILED:{e}"))?;
            if info.label() == expected_label && info.serial_number() == expected_serial {
                let slot_info = context
                    .get_slot_info(slot)
                    .map_err(|e| format!("CUSTODY_PKCS11_SLOT_INFO_FAILED:{e}"))?;
                validate_hardware_slot_requirement(production_mode, slot_info.hardware_slot())?;
                matches.push(slot);
            }
        }
        if matches.len() != 1 {
            return Err(format!(
                "CUSTODY_PKCS11_TOKEN_MATCH_COUNT_INVALID:{}",
                matches.len()
            ));
        }
        let session = context
            .open_rw_session(matches[0])
            .map_err(|e| format!("CUSTODY_PKCS11_SESSION_OPEN_FAILED:{e}"))?;
        session
            .login(UserType::User, Some(&AuthPin::new(pin.to_string().into())))
            .map_err(|e| format!("CUSTODY_PKCS11_LOGIN_FAILED:{e}"))?;

        let mut key_handles = HashMap::with_capacity(mapping.len());
        for (logical_key_id, object_id) in &mapping {
            let handle = find_verified_aes256_key(&session, object_id)
                .map_err(|e| format!("{e}:logical_key_id={logical_key_id}"))?;
            key_handles.insert(logical_key_id.clone(), handle);
        }
        // Validate real token operations before the peer can bind its listener.
        // This uses only ephemeral probe data and never creates or modifies HSM objects.
        for (logical_key_id, handle) in &key_handles {
            verify_aes_gcm_key_operation(&session, *handle)
                .map_err(|e| format!("{e}:logical_key_id={logical_key_id}"))?;
        }
        Ok(Self {
            _context: context,
            session: Mutex::new(session),
            key_handles,
        })
    }
    fn key_handle(&self, key_id: &str) -> Result<cryptoki::object::ObjectHandle, String> {
        // Logical key IDs are canonical identifiers, not user-facing text.
        // Do not trim or normalize them: whitespace variants must never alias an
        // allowlisted HSM object.
        validate_canonical_logical_key_id(key_id)?;
        self.key_handles
            .get(key_id)
            .copied()
            .ok_or_else(|| "CUSTODY_PKCS11_LOGICAL_KEY_ID_NOT_ALLOWLISTED".to_string())
    }
}
impl ShareProtectionProvider for Pkcs11ShareProtection {
    fn seal(
        &self,
        key_id: &str,
        aad: &[u8],
        plaintext: &[u8],
    ) -> Result<SealedSharePayload, String> {
        let key_handle = self.key_handle(key_id)?;
        let session = self
            .session
            .lock()
            .map_err(|_| "CUSTODY_PKCS11_SESSION_LOCK_POISONED".to_string())?;
        let mut nonce = [0u8; 12];
        session
            .generate_random_slice(&mut nonce)
            .map_err(|e| format!("CUSTODY_PKCS11_RANDOM_FAILED:{e}"))?;
        let ciphertext = {
            let params = GcmParams::new(&mut nonce, aad, 128.into())
                .map_err(|e| format!("CUSTODY_PKCS11_GCM_PARAMS_FAILED:{e}"))?;
            session
                .encrypt(&Mechanism::AesGcm(params), key_handle, plaintext)
                .map_err(|e| format!("CUSTODY_PKCS11_ENCRYPT_FAILED:{e}"))?
        };
        Ok(SealedSharePayload { nonce, ciphertext })
    }
    fn unseal(
        &self,
        key_id: &str,
        aad: &[u8],
        nonce: &[u8],
        ciphertext: &[u8],
    ) -> Result<Zeroizing<Vec<u8>>, String> {
        let key_handle = self.key_handle(key_id)?;
        if nonce.len() != 12 || ciphertext.len() < 16 {
            return Err("CUSTODY_PKCS11_CIPHERTEXT_OR_NONCE_INVALID".to_string());
        }
        let session = self
            .session
            .lock()
            .map_err(|_| "CUSTODY_PKCS11_SESSION_LOCK_POISONED".to_string())?;
        let mut nonce_buf = [0u8; 12];
        nonce_buf.copy_from_slice(nonce);
        let plaintext = {
            let params = GcmParams::new(&mut nonce_buf, aad, 128.into())
                .map_err(|e| format!("CUSTODY_PKCS11_GCM_PARAMS_FAILED:{e}"))?;
            session
                .decrypt(&Mechanism::AesGcm(params), key_handle, ciphertext)
                .map_err(|e| format!("CUSTODY_PKCS11_AUTHENTICATED_DECRYPT_FAILED:{e}"))?
        };
        Ok(Zeroizing::new(plaintext))
    }

    fn health_check(&self) -> Result<(), String> {
        let session = self
            .session
            .lock()
            .map_err(|_| "CUSTODY_PKCS11_SESSION_LOCK_POISONED".to_string())?;
        for (logical_key_id, handle) in &self.key_handles {
            verify_aes_gcm_key_operation(&session, *handle)
                .map_err(|_| format!("CUSTODY_PKCS11_HEALTH_CHECK_FAILED:{logical_key_id}"))?;
        }
        Ok(())
    }
}

impl CloudflareShareUnwrapper for Pkcs11ShareProtection {
    fn unseal_cloudflare_share(
        &self,
        key_id: &str,
        aad: &[u8],
        nonce: &[u8; 12],
        ciphertext: &[u8],
    ) -> Result<Zeroizing<Vec<u8>>, String> {
        // Open the transport envelope inside the PKCS#11 token. The logical
        // key identifier is checked before the token operation; no key export.
        ShareProtectionProvider::unseal(self, key_id, aad, nonce, ciphertext)
    }
}
#[cfg(test)]
mod mapping_tests {
    use super::{
        key_policy_attributes_proven, parse_key_object_mapping, validate_canonical_logical_key_id,
        validate_hardware_slot_requirement, validate_peer_token_binding,
        validate_pkcs11_module_path,
    };
    use cryptoki::mechanism::MechanismType;
    use cryptoki::object::{Attribute, KeyType, ObjectClass};

    fn valid_key_policy_attributes() -> Vec<Attribute> {
        vec![
            Attribute::Class(ObjectClass::SECRET_KEY),
            Attribute::KeyType(KeyType::AES),
            Attribute::ValueLen(32.into()),
            Attribute::Sensitive(true),
            Attribute::Extractable(false),
            Attribute::AlwaysSensitive(true),
            Attribute::NeverExtractable(true),
            Attribute::Encrypt(true),
            Attribute::Decrypt(true),
            Attribute::Token(true),
            Attribute::Private(true),
            Attribute::Modifiable(false),
            Attribute::Copyable(false),
            Attribute::AllowedMechanisms(vec![MechanismType::AES_GCM]),
        ]
    }

    #[cfg(unix)]
    #[test]
    fn production_pkcs11_module_path_rejects_relative_and_symlinked_modules() {
        assert!(validate_pkcs11_module_path("vendor-pkcs11.so", true).is_err());
        assert!(validate_pkcs11_module_path("/tmp/../tmp/vendor-pkcs11.so", true).is_err());
        assert!(validate_pkcs11_module_path("vendor-pkcs11.so", false).is_ok());

        // Use a root-owned private directory so the test exercises the final
        // module component rather than failing on /tmp's writable parent.
        if unsafe { libc::geteuid() } == 0 {
            let dir = tempfile::tempdir_in("/root").expect("root-owned test directory");
            let real = dir.path().join("provider.so");
            std::fs::write(&real, b"test module").expect("write test module");
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&real, std::fs::Permissions::from_mode(0o600))
                .expect("secure module mode");
            assert!(validate_pkcs11_module_path(real.to_str().unwrap(), true).is_ok());
            let link = dir.path().join("provider-link.so");
            std::os::unix::fs::symlink(&real, &link).expect("create symlink");
            assert!(validate_pkcs11_module_path(link.to_str().unwrap(), true).is_err());
        }
    }

    #[test]
    fn production_pkcs11_requires_a_hardware_slot_but_dev_may_use_soft_token() {
        assert!(validate_hardware_slot_requirement(true, true).is_ok());
        assert_eq!(
            validate_hardware_slot_requirement(true, false).unwrap_err(),
            "CUSTODY_PKCS11_PRODUCTION_REQUIRES_HARDWARE_SLOT"
        );
        assert!(validate_hardware_slot_requirement(false, false).is_ok());
        assert!(validate_hardware_slot_requirement(false, true).is_ok());
    }
    #[test]
    fn logical_key_id_lookup_rejects_whitespace_aliases() {
        assert!(validate_canonical_logical_key_id("wallet-main").is_ok());
        for invalid in [
            "",
            " wallet-main",
            "wallet-main ",
            "\twallet-main",
            "wallet-main\n",
        ] {
            assert_eq!(
                validate_canonical_logical_key_id(invalid).unwrap_err(),
                "CUSTODY_PKCS11_LOGICAL_KEY_ID_NOT_ALLOWLISTED"
            );
        }
    }

    #[test]
    fn peer_token_binding_requires_exact_party_and_credential_file_pin() {
        assert!(validate_peer_token_binding(1, Some("1"), false).is_ok());
        assert!(validate_peer_token_binding(3, Some("3"), false).is_ok());
        assert_eq!(
            validate_peer_token_binding(1, Some("2"), false).unwrap_err(),
            "CUSTODY_PKCS11_PEER_INDEX_MISMATCH"
        );
        assert_eq!(
            validate_peer_token_binding(1, None, false).unwrap_err(),
            "CUSTODY_PKCS11_PEER_INDEX_MISSING"
        );
        assert_eq!(
            validate_peer_token_binding(1, Some("1"), true).unwrap_err(),
            "CUSTODY_PKCS11_INLINE_PIN_FORBIDDEN_FOR_PEER"
        );
        assert!(validate_peer_token_binding(4, Some("4"), false).is_err());
    }

    #[test]
    fn key_policy_requires_persistent_private_immutable_noncopyable_aes_gcm_key() {
        let valid = valid_key_policy_attributes();
        assert!(key_policy_attributes_proven(&valid));

        // A duplicate attribute must fail closed even when the first value is forbidden
        // and a later duplicate would otherwise overwrite it with an acceptable value.
        let mut duplicate_sensitive = valid.clone();
        duplicate_sensitive.push(Attribute::Sensitive(false));
        assert!(!key_policy_attributes_proven(&duplicate_sensitive));

        let mut duplicate_extractable = valid.clone();
        duplicate_extractable.push(Attribute::Extractable(true));
        assert!(!key_policy_attributes_proven(&duplicate_extractable));

        for forbidden in [
            Attribute::Token(false),
            Attribute::Private(false),
            Attribute::Modifiable(true),
            Attribute::Copyable(true),
            Attribute::Extractable(true),
            Attribute::Sensitive(false),
            Attribute::AllowedMechanisms(vec![MechanismType::AES_CBC]),
            Attribute::AllowedMechanisms(vec![MechanismType::AES_GCM, MechanismType::AES_CBC]),
            Attribute::AllowedMechanisms(Vec::new()),
        ] {
            let mut attributes = valid.clone();
            let attribute_type = forbidden.attribute_type();
            attributes.retain(|attribute| attribute.attribute_type() != attribute_type);
            attributes.push(forbidden);
            assert!(!key_policy_attributes_proven(&attributes));
        }

        let mut missing = valid;
        missing.retain(|attribute| {
            attribute.attribute_type() != cryptoki::object::AttributeType::AllowedMechanisms
        });
        assert!(!key_policy_attributes_proven(&missing));
    }

    #[test]
    fn maps_multiple_allowed_keys_to_distinct_hsm_objects() {
        let allowed = vec!["wallet-main".to_string(), "wallet-fee".to_string()];
        let mapping = parse_key_object_mapping(
            &allowed,
            r#"[["wallet-main","aabb01"],["wallet-fee","aabb02"]]"#,
        )
        .unwrap();
        assert_eq!(mapping.get("wallet-main").unwrap(), &vec![0xaa, 0xbb, 0x01]);
        assert_eq!(mapping.get("wallet-fee").unwrap(), &vec![0xaa, 0xbb, 0x02]);
        assert_ne!(mapping.get("wallet-main"), mapping.get("wallet-fee"));
    }

    #[test]
    fn rejects_duplicate_logical_ids_and_reused_object_ids() {
        let allowed = vec!["wallet-main".to_string(), "wallet-fee".to_string()];
        assert!(parse_key_object_mapping(
            &allowed,
            r#"[["wallet-main","aabb01"],["wallet-main","aabb02"]]"#,
        )
        .is_err());
        assert!(parse_key_object_mapping(
            &allowed,
            r#"[["wallet-main","aabb01"],["wallet-fee","aabb01"]]"#,
        )
        .is_err());
    }

    #[test]
    fn rejects_missing_extra_unlisted_and_invalid_objects() {
        let allowed = vec!["wallet-main".to_string(), "wallet-fee".to_string()];
        assert!(parse_key_object_mapping(&allowed, r#"[["wallet-main","aabb01"]]"#).is_err());
        assert!(parse_key_object_mapping(
            &allowed,
            r#"[["wallet-main","aabb01"],["wallet-fee","aabb02"],["wallet-other","aabb03"]]"#,
        )
        .is_err());
        assert!(parse_key_object_mapping(
            &allowed,
            r#"[["wallet-main","aabb01"],["wallet-other","aabb02"]]"#,
        )
        .is_err());
        assert!(parse_key_object_mapping(
            &allowed,
            r#"[["wallet-main",""],["wallet-fee","aabb02"]]"#,
        )
        .is_err());
    }

    #[test]
    fn rejects_duplicate_empty_or_unsafe_allowlist_entries() {
        assert!(parse_key_object_mapping(
            &["wallet-main".to_string(), "wallet-main".to_string()],
            r#"[["wallet-main","aabb01"]]"#,
        )
        .is_err());
        for unsafe_id in [
            "",
            "../outside",
            "nested/key",
            "white space",
            "wallet.main",
            &"a".repeat(129),
        ] {
            assert!(parse_key_object_mapping(
                &[unsafe_id.to_string()],
                r#"[["wallet-main","aabb01"]]"#,
            ).is_err(), "unsafe logical key ID accepted: {unsafe_id}");
        }
        assert!(parse_key_object_mapping(
            &[" wallet-main".to_string()],
            r#"[["wallet-main","aabb01"]]"#,
        )
        .is_err());
    }
}

#[cfg(test)]
mod integration_tests {
    use super::*;
    #[test]
    fn pin_loader_accepts_one_nonempty_environment_source() {
        let pin = load_pin_from_sources(Some("  123456  ".to_string()), None).unwrap();
        assert_eq!(&*pin, "123456");
        assert!(load_pin_from_sources(Some("  ".to_string()), None).is_err());
        assert!(load_pin_from_sources(None, None).is_err());
        assert!(load_pin_from_sources(
            Some("123456".to_string()),
            Some("/tmp/ignored-pin-file".to_string())
        )
        .is_err());
    }

    #[test]
    fn pin_loader_reads_bounded_regular_file_and_rejects_empty_or_oversized() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pkcs11-pin");
        std::fs::write(&path, b"  654321\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
        }
        let pin = load_pin_from_sources(None, Some(path.to_string_lossy().to_string())).unwrap();
        assert_eq!(&*pin, "654321");
        std::fs::write(&path, b"  ").unwrap();
        assert!(load_pin_from_sources(None, Some(path.to_string_lossy().to_string())).is_err());
        std::fs::write(&path, vec![b'X'; 4097]).unwrap();
        assert!(load_pin_from_sources(None, Some(path.to_string_lossy().to_string())).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn pin_loader_rejects_symlinks_and_group_or_other_accessible_files() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("target-pin");
        let link = dir.path().join("linked-pin");
        std::fs::write(&target, b"123456").unwrap();
        std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o600)).unwrap();
        symlink(&target, &link).unwrap();
        assert!(load_pin_from_sources(None, Some(link.to_string_lossy().to_string())).is_err());
        std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o640)).unwrap();
        assert!(load_pin_from_sources(None, Some(target.to_string_lossy().to_string())).is_err());
    }

    #[test]
    #[ignore = "requires a disposable configured PKCS#11 token; explicitly run with WAYONES_PKCS11_INTEGRATION=1"]
    fn pkcs11_aes_gcm_roundtrip_and_authentication_fail_closed() {
        if std::env::var("WAYONES_PKCS11_INTEGRATION").as_deref() != Ok("1") {
            panic!("set WAYONES_PKCS11_INTEGRATION=1 when explicitly running this hardware integration test");
        }
        let allowed_key_ids: Vec<String> = std::env::var("CUSTODY_ALLOWED_KEY_IDS")
            .expect("test allowlist must be configured")
            .split(',')
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
            .collect();
        let key_id = std::env::var("WAYONES_PKCS11_TEST_LOGICAL_KEY_ID")
            .expect("primary disposable test key ID must be configured");
        let other_key_id = std::env::var("WAYONES_PKCS11_TEST_OTHER_LOGICAL_KEY_ID")
            .expect("second disposable test key ID must be configured");
        assert!(allowed_key_ids.contains(&key_id));
        assert!(allowed_key_ids.contains(&other_key_id));
        assert_ne!(key_id, other_key_id);
        let provider = Pkcs11ShareProtection::from_env(&allowed_key_ids)
            .expect("configured disposable token and all mapped keys must load");
        let aad = b"wayones-dkls23-share-v1|1|test-key|02aabb";
        let plaintext = b"disposable integration test share; never production material";
        let sealed = provider.seal(&key_id, aad, plaintext).expect("HSM encrypt");
        assert_eq!(sealed.nonce.len(), 12);
        assert_eq!(sealed.ciphertext.len(), plaintext.len() + 16);
        let opened = provider
            .unseal(&key_id, aad, &sealed.nonce, &sealed.ciphertext)
            .expect("HSM decrypt");
        assert_eq!(&opened[..], plaintext);
        // A different logical key is mapped to a distinct HSM object and must not
        // authenticate ciphertext created under the primary object's key.
        assert!(provider
            .unseal(&other_key_id, aad, &sealed.nonce, &sealed.ciphertext)
            .is_err());
        assert!(provider
            .unseal(&key_id, b"altered AAD", &sealed.nonce, &sealed.ciphertext)
            .is_err());
        let mut tampered = sealed.ciphertext.clone();
        tampered[0] ^= 0x80;
        assert!(provider
            .unseal(&key_id, aad, &sealed.nonce, &tampered)
            .is_err());
        assert!(provider
            .unseal("wrong-logical-key", aad, &sealed.nonce, &sealed.ciphertext)
            .is_err());
        assert!(provider
            .unseal(&key_id, aad, &[0u8; 11], &sealed.ciphertext)
            .is_err());
    }
}
