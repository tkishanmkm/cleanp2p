use super::{SealedSharePayload, ShareProtectionProvider};
use cryptoki::context::{CInitializeArgs, CInitializeFlags, Pkcs11};
use cryptoki::mechanism::aead::GcmParams;
use cryptoki::mechanism::Mechanism;
use cryptoki::object::{Attribute, AttributeType, KeyType, ObjectClass};
use cryptoki::session::{Session, UserType};
use cryptoki::types::AuthPin;
use std::sync::Mutex;
use zeroize::Zeroizing;

/// Uses only an existing non-exportable AES-256 key object; never creates or exports key material.
pub struct Pkcs11ShareProtection {
    _context: Pkcs11,
    session: Mutex<Session>,
    key_handle: cryptoki::object::ObjectHandle,
    logical_key_id: String,
}
impl std::fmt::Debug for Pkcs11ShareProtection {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Pkcs11ShareProtection")
            .field("logical_key_id", &self.logical_key_id)
            .field("key_handle", &"[REDACTED]")
            .finish()
    }
}
impl Pkcs11ShareProtection {
    /// Required: WAYONES_PKCS11_MODULE, _TOKEN_LABEL, _TOKEN_SERIAL, _USER_PIN,
    /// _LOGICAL_KEY_ID, and _OBJECT_ID_HEX.
    pub fn from_env() -> Result<Self, String> {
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
        let expected_label = required("WAYONES_PKCS11_TOKEN_LABEL")?;
        let expected_serial = required("WAYONES_PKCS11_TOKEN_SERIAL")?;
        let pin = Zeroizing::new(required("WAYONES_PKCS11_USER_PIN")?);
        let logical_key_id = required("WAYONES_PKCS11_LOGICAL_KEY_ID")?;
        let object_id_hex = required("WAYONES_PKCS11_OBJECT_ID_HEX")?;
        let object_id = Zeroizing::new(
            hex::decode(object_id_hex.trim())
                .map_err(|_| "CUSTODY_PKCS11_OBJECT_ID_INVALID_HEX".to_string())?,
        );
        if object_id.is_empty() {
            return Err("CUSTODY_PKCS11_OBJECT_ID_EMPTY".to_string());
        }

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
        let key_handle = objects[0];
        let attrs = session
            .get_attributes(
                key_handle,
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
                ],
            )
            .map_err(|e| format!("CUSTODY_PKCS11_KEY_POLICY_READ_FAILED:{e}"))?;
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
        ) = (
            false, false, false, false, false, false, false, false, false,
        );
        for attr in attrs {
            match attr {
                Attribute::Class(v) => class_ok = v == ObjectClass::SECRET_KEY,
                Attribute::KeyType(v) => type_ok = v == KeyType::AES,
                Attribute::ValueLen(v) => len_ok = usize::from(v) == 32,
                Attribute::Sensitive(v) => sensitive_ok = v,
                Attribute::Extractable(v) => extractable_ok = !v,
                Attribute::AlwaysSensitive(v) => always_sensitive_ok = v,
                Attribute::NeverExtractable(v) => never_extractable_ok = v,
                Attribute::Encrypt(v) => encrypt_ok = v,
                Attribute::Decrypt(v) => decrypt_ok = v,
                _ => {}
            }
        }
        if !(class_ok
            && type_ok
            && len_ok
            && sensitive_ok
            && extractable_ok
            && always_sensitive_ok
            && never_extractable_ok
            && encrypt_ok
            && decrypt_ok)
        {
            return Err("CUSTODY_PKCS11_KEY_POLICY_NOT_PROVEN".to_string());
        }
        Ok(Self {
            _context: context,
            session: Mutex::new(session),
            key_handle,
            logical_key_id,
        })
    }
    fn check_key_id(&self, key_id: &str) -> Result<(), String> {
        if key_id.trim() != self.logical_key_id {
            return Err("CUSTODY_PKCS11_LOGICAL_KEY_ID_MISMATCH".to_string());
        }
        Ok(())
    }
}
impl ShareProtectionProvider for Pkcs11ShareProtection {
    fn seal(
        &self,
        key_id: &str,
        aad: &[u8],
        plaintext: &[u8],
    ) -> Result<SealedSharePayload, String> {
        self.check_key_id(key_id)?;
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
                .encrypt(&Mechanism::AesGcm(params), self.key_handle, plaintext)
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
        self.check_key_id(key_id)?;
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
                .decrypt(&Mechanism::AesGcm(params), self.key_handle, ciphertext)
                .map_err(|e| format!("CUSTODY_PKCS11_AUTHENTICATED_DECRYPT_FAILED:{e}"))?
        };
        Ok(Zeroizing::new(plaintext))
    }
}

#[cfg(test)]
mod integration_tests {
    use super::*;
    #[test]
    fn pkcs11_aes_gcm_roundtrip_and_authentication_fail_closed() {
        if std::env::var("WAYONES_PKCS11_INTEGRATION").as_deref() != Ok("1") {
            eprintln!("SKIPPED: configure a disposable PKCS#11 token and set WAYONES_PKCS11_INTEGRATION=1");
            return;
        }
        let provider =
            Pkcs11ShareProtection::from_env().expect("configured test token/key must load");
        let key_id = std::env::var("WAYONES_PKCS11_LOGICAL_KEY_ID").unwrap();
        let aad = b"wayones-dkls23-share-v1|1|test-key|02aabb";
        let plaintext = b"disposable integration test share; never production material";
        let sealed = provider.seal(&key_id, aad, plaintext).expect("HSM encrypt");
        assert_eq!(sealed.nonce.len(), 12);
        assert_eq!(sealed.ciphertext.len(), plaintext.len() + 16);
        let opened = provider
            .unseal(&key_id, aad, &sealed.nonce, &sealed.ciphertext)
            .expect("HSM decrypt");
        assert_eq!(&opened[..], plaintext);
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
