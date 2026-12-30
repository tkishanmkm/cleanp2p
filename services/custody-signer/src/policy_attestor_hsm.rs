#![cfg(feature = "pkcs11-hsm")]
//! Dedicated PKCS#11 Ed25519 signer for Policy Attestor signatures.
//! Separate from AES-GCM DKLS share protection. Loads pre-provisioned keys only.

use cryptoki::{
    context::{CInitializeArgs, CInitializeFlags, Pkcs11},
    mechanism::{
        eddsa::{EddsaParams, EddsaSignatureScheme},
        Mechanism, MechanismType,
    },
    object::{Attribute, AttributeType, KeyType, ObjectClass},
    session::{Session, UserType},
    types::AuthPin,
};
use ed25519_dalek::{Signature, VerifyingKey};
use std::{collections::HashSet, path::Path, sync::Mutex};
use zeroize::Zeroizing;

const ED25519_OID_DER: &[u8] = &[0x06, 0x03, 0x2b, 0x65, 0x70];
const MAX_SIGN_MESSAGE_BYTES: usize = 64 * 1024;

pub struct Pkcs11Ed25519PolicySigner {
    _context: Pkcs11,
    session: Mutex<Session>,
    private_key: cryptoki::object::ObjectHandle,
    verifying_key: VerifyingKey,
    key_id: Vec<u8>,
}

impl std::fmt::Debug for Pkcs11Ed25519PolicySigner {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Pkcs11Ed25519PolicySigner")
            .field("key_id", &hex::encode(&self.key_id))
            .field("public_key", &hex::encode(self.verifying_key.as_bytes()))
            .field("private_key", &"[NON-EXPORTABLE HANDLE REDACTED]")
            .finish()
    }
}

fn validate_policy_attestor_hardware_slot(hardware_slot: bool) -> Result<(), String> {
    if !hardware_slot {
        return Err("POLICY_HSM_REQUIRES_HARDWARE_SLOT".to_string());
    }
    Ok(())
}
fn required_env(name: &str) -> Result<String, String> {
    let value = std::env::var(name).map_err(|_| format!("POLICY_HSM_ENV_MISSING:{name}"))?;
    if value.trim().is_empty() {
        return Err(format!("POLICY_HSM_ENV_EMPTY:{name}"));
    }
    Ok(value.trim().to_string())
}

fn read_pin_file(path: &str) -> Result<Zeroizing<String>, String> {
    let p = Path::new(path);
    let metadata = std::fs::symlink_metadata(p)
        .map_err(|_| "POLICY_HSM_PIN_FILE_METADATA_FAILED".to_string())?;
    if !metadata.file_type().is_file() || metadata.len() == 0 || metadata.len() > 4096 {
        return Err("POLICY_HSM_PIN_FILE_TYPE_OR_SIZE_INVALID".to_string());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
        if metadata.uid() != unsafe { libc::geteuid() } || metadata.mode() & 0o077 != 0 {
            return Err("POLICY_HSM_PIN_FILE_PERMISSIONS_INVALID".to_string());
        }
        let file = std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(p)
            .map_err(|_| "POLICY_HSM_PIN_FILE_OPEN_FAILED".to_string())?;
        let opened = file
            .metadata()
            .map_err(|_| "POLICY_HSM_PIN_FILE_METADATA_FAILED".to_string())?;
        if !opened.is_file()
            || opened.len() != metadata.len()
            || opened.uid() != unsafe { libc::geteuid() }
            || opened.mode() & 0o077 != 0
        {
            return Err("POLICY_HSM_PIN_FILE_CHANGED_OR_PERMISSIONS_INVALID".to_string());
        }
        use std::io::Read;
        let mut text = Zeroizing::new(String::with_capacity(opened.len() as usize));
        file.take(4097)
            .read_to_string(&mut text)
            .map_err(|_| "POLICY_HSM_PIN_FILE_ENCODING_OR_READ_FAILED".to_string())?;
        if text.is_empty() || text.len() > 4096 {
            return Err("POLICY_HSM_PIN_FILE_SIZE_INVALID".to_string());
        }
        let trim_start = text.len() - text.trim_start().len();
        let trim_end = text.trim_end().len();
        if trim_start >= trim_end {
            return Err("POLICY_HSM_PIN_EMPTY".to_string());
        }
        text.truncate(trim_end);
        text.drain(..trim_start);
        Ok(text)
    }
    #[cfg(not(unix))]
    {
        use std::io::Read;
        let file =
            std::fs::File::open(p).map_err(|_| "POLICY_HSM_PIN_FILE_OPEN_FAILED".to_string())?;
        let mut text = Zeroizing::new(String::new());
        file.take(4097)
            .read_to_string(&mut text)
            .map_err(|_| "POLICY_HSM_PIN_FILE_ENCODING_OR_READ_FAILED".to_string())?;
        if text.is_empty() || text.len() > 4096 {
            return Err("POLICY_HSM_PIN_FILE_SIZE_INVALID".to_string());
        }
        let trim_start = text.len() - text.trim_start().len();
        let trim_end = text.trim_end().len();
        if trim_start >= trim_end {
            return Err("POLICY_HSM_PIN_EMPTY".to_string());
        }
        text.truncate(trim_end);
        text.drain(..trim_start);
        Ok(text)
    }
}

fn one_object(
    session: &Session,
    class: ObjectClass,
    key_id: &[u8],
) -> Result<cryptoki::object::ObjectHandle, String> {
    let template = [
        Attribute::Class(class),
        Attribute::KeyType(KeyType::EC_EDWARDS),
        Attribute::Id(key_id.to_vec()),
    ];
    let found = session
        .find_objects(&template)
        .map_err(|_| "POLICY_HSM_KEY_LOOKUP_FAILED".to_string())?;
    if found.len() != 1 {
        return Err(format!(
            "POLICY_HSM_KEY_MATCH_COUNT_INVALID:{}",
            found.len()
        ));
    }
    Ok(found[0])
}

fn private_key_policy_proven(attrs: &[Attribute]) -> bool {
    let (
        mut class,
        mut key_type,
        mut id,
        mut sign,
        mut sensitive,
        mut extractable,
        mut always_sensitive,
        mut never_extractable,
        mut token,
        mut private,
        mut modifiable,
        mut copyable,
        mut allowed,
    ) = (
        false, false, false, false, false, false, false, false, false, false, false, false, false,
    );
    let mut seen = HashSet::new();
    for a in attrs {
        if !seen.insert(a.attribute_type()) {
            return false;
        }
        match a {
            Attribute::Class(v) => class = *v == ObjectClass::PRIVATE_KEY,
            Attribute::KeyType(v) => key_type = *v == KeyType::EC_EDWARDS,
            Attribute::Id(v) => id = !v.is_empty(),
            Attribute::Sign(v) => sign = *v,
            Attribute::Sensitive(v) => sensitive = *v,
            Attribute::Extractable(v) => extractable = !v,
            Attribute::AlwaysSensitive(v) => always_sensitive = *v,
            Attribute::NeverExtractable(v) => never_extractable = *v,
            Attribute::Token(v) => token = *v,
            Attribute::Private(v) => private = *v,
            Attribute::Modifiable(v) => modifiable = !v,
            Attribute::Copyable(v) => copyable = !v,
            Attribute::AllowedMechanisms(v) => {
                allowed = !v.is_empty() && v.iter().all(|m| *m == MechanismType::EDDSA);
            }
            _ => {}
        }
    }
    class
        && key_type
        && id
        && sign
        && sensitive
        && extractable
        && always_sensitive
        && never_extractable
        && token
        && private
        && modifiable
        && copyable
        && allowed
}

fn parse_ed25519_ec_point_der(der: &[u8]) -> Result<[u8; 32], String> {
    if der.len() != 34 || der[0] != 0x04 || der[1] != 0x20 {
        return Err("POLICY_HSM_ED25519_EC_POINT_DER_INVALID".to_string());
    }
    let mut out = [0u8; 32];
    out.copy_from_slice(&der[2..]);
    Ok(out)
}

fn public_key_attributes_proven(
    attrs: &[Attribute],
    expected_key_id: &[u8],
    expected_public_key: &[u8; 32],
) -> bool {
    let (mut class_ok, mut key_type_ok, mut id_ok, mut curve_ok, mut point_ok) =
        (false, false, false, false, false);
    let mut seen = HashSet::new();
    for attr in attrs {
        if !seen.insert(attr.attribute_type()) {
            return false;
        }
        match attr {
            Attribute::Class(v) => class_ok = *v == ObjectClass::PUBLIC_KEY,
            Attribute::KeyType(v) => key_type_ok = *v == KeyType::EC_EDWARDS,
            Attribute::Id(v) => id_ok = v == expected_key_id,
            Attribute::EcParams(v) => curve_ok = v == ED25519_OID_DER,
            Attribute::EcPoint(v) => {
                point_ok = parse_ed25519_ec_point_der(v)
                    .map(|point| &point == expected_public_key)
                    .unwrap_or(false);
            }
            _ => {}
        }
    }
    class_ok && key_type_ok && id_ok && curve_ok && point_ok
}
impl Pkcs11Ed25519PolicySigner {
    /// Loads a pre-provisioned key only. It never creates or mutates HSM objects.
    /// Requires WAYONES_POLICY_HSM_MODULE, _TOKEN_LABEL, _TOKEN_SERIAL, _KEY_ID_HEX,
    /// _PUBLIC_KEY_HEX and _PIN_FILE. Inline PINs are forbidden.
    pub fn from_env() -> Result<Self, String> {
        let module = required_env("WAYONES_POLICY_HSM_MODULE")?;
        crate::share_store::pkcs11::validate_pkcs11_module_path(&module, true)?;
        let expected_label = required_env("WAYONES_POLICY_HSM_TOKEN_LABEL")?;
        let expected_serial = required_env("WAYONES_POLICY_HSM_TOKEN_SERIAL")?;
        let key_id = hex::decode(required_env("WAYONES_POLICY_HSM_KEY_ID_HEX")?)
            .map_err(|_| "POLICY_HSM_KEY_ID_HEX_INVALID".to_string())?;
        let expected_pub = hex::decode(required_env("WAYONES_POLICY_HSM_PUBLIC_KEY_HEX")?)
            .map_err(|_| "POLICY_HSM_PUBLIC_KEY_HEX_INVALID".to_string())?;
        if key_id.is_empty() || key_id.len() > 64 || expected_pub.len() != 32 {
            return Err("POLICY_HSM_KEY_ID_OR_PUBLIC_KEY_LENGTH_INVALID".to_string());
        }
        let expected_pub: [u8; 32] = expected_pub
            .try_into()
            .map_err(|_| "POLICY_HSM_PUBLIC_KEY_LENGTH_INVALID".to_string())?;
        if std::env::var_os("WAYONES_POLICY_HSM_PIN").is_some() {
            return Err("POLICY_HSM_INLINE_PIN_FORBIDDEN".to_string());
        }
        let pin = read_pin_file(&required_env("WAYONES_POLICY_HSM_PIN_FILE")?)?;

        let context =
            Pkcs11::new(module).map_err(|_| "POLICY_HSM_MODULE_LOAD_FAILED".to_string())?;
        context
            .initialize(CInitializeArgs::new(CInitializeFlags::OS_LOCKING_OK))
            .map_err(|_| "POLICY_HSM_INITIALIZE_FAILED".to_string())?;
        let slots = context
            .get_slots_with_token()
            .map_err(|_| "POLICY_HSM_SLOT_ENUMERATION_FAILED".to_string())?;
        let mut matching = Vec::new();
        for slot in slots {
            let info = context
                .get_token_info(slot)
                .map_err(|_| "POLICY_HSM_TOKEN_INFO_FAILED".to_string())?;
            if info.label() == expected_label && info.serial_number() == expected_serial {
                let slot_info = context
                    .get_slot_info(slot)
                    .map_err(|_| "POLICY_HSM_SLOT_INFO_FAILED".to_string())?;
                validate_policy_attestor_hardware_slot(slot_info.hardware_slot())?;
                matching.push(slot);
            }
        }
        if matching.len() != 1 {
            return Err(format!(
                "POLICY_HSM_TOKEN_MATCH_COUNT_INVALID:{}",
                matching.len()
            ));
        }
        let session = context
            .open_ro_session(matching[0])
            .map_err(|_| "POLICY_HSM_SESSION_OPEN_FAILED".to_string())?;
        session
            .login(UserType::User, Some(&AuthPin::new(pin.to_string().into())))
            .map_err(|_| "POLICY_HSM_LOGIN_FAILED".to_string())?;

        let mechanism_info = context
            .get_mechanism_info(matching[0], MechanismType::EDDSA)
            .map_err(|_| "POLICY_HSM_EDDSA_MECHANISM_UNAVAILABLE".to_string())?;
        if !mechanism_info.sign() || !mechanism_info.hardware() {
            return Err("POLICY_HSM_EDDSA_NOT_HARDWARE_SIGNING".to_string());
        }

        let private_key = one_object(&session, ObjectClass::PRIVATE_KEY, &key_id)?;
        let attrs = session
            .get_attributes(
                private_key,
                &[
                    AttributeType::Class,
                    AttributeType::KeyType,
                    AttributeType::Id,
                    AttributeType::Sign,
                    AttributeType::Sensitive,
                    AttributeType::Extractable,
                    AttributeType::AlwaysSensitive,
                    AttributeType::NeverExtractable,
                    AttributeType::Token,
                    AttributeType::Private,
                    AttributeType::Modifiable,
                    AttributeType::Copyable,
                    AttributeType::AllowedMechanisms,
                ],
            )
            .map_err(|_| "POLICY_HSM_PRIVATE_KEY_ATTRIBUTES_UNAVAILABLE".to_string())?;
        if !private_key_policy_proven(&attrs) {
            return Err("POLICY_HSM_PRIVATE_KEY_POLICY_NOT_PROVEN".to_string());
        }
        if !attrs
            .iter()
            .any(|a| matches!(a, Attribute::Id(v) if v == &key_id))
        {
            return Err("POLICY_HSM_PRIVATE_KEY_ID_MISMATCH".to_string());
        }

        let public_key = one_object(&session, ObjectClass::PUBLIC_KEY, &key_id)?;
        let public_attrs = session
            .get_attributes(
                public_key,
                &[
                    AttributeType::Class,
                    AttributeType::KeyType,
                    AttributeType::Id,
                    AttributeType::EcParams,
                    AttributeType::EcPoint,
                ],
            )
            .map_err(|_| "POLICY_HSM_PUBLIC_KEY_ATTRIBUTES_UNAVAILABLE".to_string())?;
        if !public_key_attributes_proven(&public_attrs, &key_id, &expected_pub) {
            return Err("POLICY_HSM_PUBLIC_KEY_ATTRIBUTES_OR_PIN_INVALID".to_string());
        }
        let verifying_key = VerifyingKey::from_bytes(&expected_pub)
            .map_err(|_| "POLICY_HSM_PUBLIC_KEY_INVALID".to_string())?;
        let signer = Self {
            _context: context,
            session: Mutex::new(session),
            private_key,
            verifying_key,
            key_id,
        };
        let mut challenge = b"WAYONES_POLICY_ATTESTOR_HSM_POSSESSION_V1|".to_vec();
        challenge.extend_from_slice(&signer.key_id);
        let signature = signer.sign(&challenge)?;
        if signature.len() != 64 {
            return Err("POLICY_HSM_POSSESSION_SIGNATURE_LENGTH_INVALID".to_string());
        }
        Ok(signer)
    }

    pub fn public_key_bytes(&self) -> [u8; 32] {
        *self.verifying_key.as_bytes()
    }
    pub fn key_id_hex(&self) -> String {
        hex::encode(&self.key_id)
    }

    pub fn sign(&self, message: &[u8]) -> Result<Vec<u8>, String> {
        if message.is_empty() || message.len() > MAX_SIGN_MESSAGE_BYTES {
            return Err("POLICY_HSM_SIGN_MESSAGE_SIZE_INVALID".to_string());
        }
        let session = self
            .session
            .lock()
            .map_err(|_| "POLICY_HSM_SESSION_LOCK_POISONED".to_string())?;
        let params = EddsaParams::new(EddsaSignatureScheme::Ed25519);
        let signature = session
            .sign(&Mechanism::Eddsa(params), self.private_key, message)
            .map_err(|_| "POLICY_HSM_ED25519_SIGN_FAILED".to_string())?;
        if signature.len() != 64 {
            return Err("POLICY_HSM_SIGNATURE_LENGTH_INVALID".to_string());
        }
        let sig = Signature::from_slice(&signature)
            .map_err(|_| "POLICY_HSM_SIGNATURE_ENCODING_INVALID".to_string())?;
        self.verifying_key
            .verify_strict(message, &sig)
            .map_err(|_| "POLICY_HSM_SIGNATURE_SELF_VERIFICATION_FAILED".to_string())?;
        Ok(signature)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn policy_attestor_rejects_pkcs11_software_slots() {
        assert!(validate_policy_attestor_hardware_slot(true).is_ok());
        assert_eq!(
            validate_policy_attestor_hardware_slot(false).unwrap_err(),
            "POLICY_HSM_REQUIRES_HARDWARE_SLOT"
        );
    }
    fn valid_attrs() -> Vec<Attribute> {
        vec![
            Attribute::Class(ObjectClass::PRIVATE_KEY),
            Attribute::KeyType(KeyType::EC_EDWARDS),
            Attribute::Id(vec![1, 2, 3]),
            Attribute::Sign(true),
            Attribute::Sensitive(true),
            Attribute::Extractable(false),
            Attribute::AlwaysSensitive(true),
            Attribute::NeverExtractable(true),
            Attribute::Token(true),
            Attribute::Private(true),
            Attribute::Modifiable(false),
            Attribute::Copyable(false),
            Attribute::AllowedMechanisms(vec![MechanismType::EDDSA]),
        ]
    }

    #[test]
    fn strict_der_ed25519_point_parser_accepts_only_exact_octet_string() {
        let mut der = vec![0x04, 0x20];
        der.extend_from_slice(&[0x42; 32]);
        assert_eq!(parse_ed25519_ec_point_der(&der).unwrap(), [0x42; 32]);
        assert!(parse_ed25519_ec_point_der(
            &[0x04, 0x21]
                .into_iter()
                .chain([0x42; 33])
                .collect::<Vec<_>>()
        )
        .is_err());
        assert!(parse_ed25519_ec_point_der(&[0x04, 0x20, 0x42]).is_err());
        assert!(parse_ed25519_ec_point_der(
            &[0x04, 0x20]
                .into_iter()
                .chain([0x42; 32])
                .chain([0])
                .collect::<Vec<_>>()
        )
        .is_err());
    }

    #[test]
    fn public_key_policy_requires_class_type_id_curve_and_pinned_point() {
        let key_id = vec![1, 2, 3];
        let public_key = [0x42; 32];
        let mut point = vec![0x04, 0x20];
        point.extend_from_slice(&public_key);
        let valid = vec![
            Attribute::Class(ObjectClass::PUBLIC_KEY),
            Attribute::KeyType(KeyType::EC_EDWARDS),
            Attribute::Id(key_id.clone()),
            Attribute::EcParams(ED25519_OID_DER.to_vec()),
            Attribute::EcPoint(point),
        ];
        assert!(public_key_attributes_proven(&valid, &key_id, &public_key));
        assert!(!public_key_attributes_proven(
            &valid[..4],
            &key_id,
            &public_key
        ));
        assert!(!public_key_attributes_proven(
            &valid,
            &[9, 9, 9],
            &public_key
        ));
        assert!(!public_key_attributes_proven(&valid, &key_id, &[0x24; 32]));
        let mut duplicate = valid.clone();
        duplicate.push(Attribute::Class(ObjectClass::PUBLIC_KEY));
        assert!(!public_key_attributes_proven(
            &duplicate,
            &key_id,
            &public_key
        ));
        let mut duplicate = valid.clone();
        duplicate.push(Attribute::Class(ObjectClass::PUBLIC_KEY));
        assert!(!public_key_attributes_proven(
            &duplicate,
            &key_id,
            &public_key
        ));
        let mut wrong_curve = valid.clone();
        wrong_curve[3] = Attribute::EcParams(vec![0x06, 0x03, 0x2b, 0x65, 0x71]);
        assert!(!public_key_attributes_proven(
            &wrong_curve,
            &key_id,
            &public_key
        ));
        let mut wrong_class = valid.clone();
        wrong_class[0] = Attribute::Class(ObjectClass::PRIVATE_KEY);
        assert!(!public_key_attributes_proven(
            &wrong_class,
            &key_id,
            &public_key
        ));
    }
    #[test]
    fn private_key_policy_requires_non_exportable_immutable_ed25519_signing_key() {
        let valid = valid_attrs();
        assert!(private_key_policy_proven(&valid));
        for forbidden in [
            Attribute::Class(ObjectClass::SECRET_KEY),
            Attribute::KeyType(KeyType::AES),
            Attribute::Sign(false),
            Attribute::Sensitive(false),
            Attribute::Extractable(true),
            Attribute::AlwaysSensitive(false),
            Attribute::NeverExtractable(false),
            Attribute::Token(false),
            Attribute::Private(false),
            Attribute::Modifiable(true),
            Attribute::Copyable(true),
            Attribute::AllowedMechanisms(vec![MechanismType::AES_GCM]),
            Attribute::AllowedMechanisms(vec![MechanismType::EDDSA, MechanismType::AES_GCM]),
        ] {
            let mut attrs = valid.clone();
            let kind = forbidden.attribute_type();
            attrs.retain(|a| a.attribute_type() != kind);
            attrs.push(forbidden);
            assert!(!private_key_policy_proven(&attrs));
        }
        let mut missing = valid;
        missing.retain(|a| a.attribute_type() != AttributeType::NeverExtractable);
        assert!(!private_key_policy_proven(&missing));
        let mut duplicate = valid_attrs();
        duplicate.push(Attribute::Sign(true));
        assert!(!private_key_policy_proven(&duplicate));
        let mut duplicate = valid_attrs();
        duplicate.push(Attribute::Sign(true));
        assert!(!private_key_policy_proven(&duplicate));
    }
}
