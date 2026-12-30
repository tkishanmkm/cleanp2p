use ed25519_dalek::{Signature, Signer, SigningKey, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// Versioned, operation-bound proof emitted by an individual signing peer after
/// it independently completes MPC round four. This is distinct from DKG relay ACKs.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PeerSigningReceiptPayload {
    pub version: u8,
    pub lease_id: String,
    pub peer_id: u8,
    pub policy_epoch: u64,
    pub session_key: String,
    pub attestation_id: String,
    pub operation_id: String,
    pub key_id: String,
    pub intent_digest: String,
    pub task_index: u16,
    pub result_hash: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PeerSigningReceipt {
    #[serde(flatten)]
    pub payload: PeerSigningReceiptPayload,
    pub peer_signature_hex: String,
}

impl PeerSigningReceiptPayload {
    pub fn validate(&self) -> Result<(), String> {
        if self.version != 1
            || !(1..=3).contains(&self.peer_id)
            || self.policy_epoch == 0
            || self.task_index > 59
            || self.lease_id.is_empty()
            || self.lease_id.len() > 128
            || self.attestation_id.is_empty()
            || self.attestation_id.len() > 256
            || self.operation_id.is_empty()
            || self.operation_id.len() > 256
            || self.key_id.is_empty()
            || self.key_id.len() > 128
            || self.session_key.len() > 256
            || self.session_key_base().is_empty()
            || self.session_key
                != format!(
                    "{}:t{}:p{}",
                    self.session_key_base(),
                    self.task_index,
                    self.peer_id
                )
            || !is_lower_hex_32(&self.intent_digest)
            || !is_lower_hex_32(&self.result_hash)
        {
            return Err("CUSTODY_PEER_SIGNING_RECEIPT_PAYLOAD_INVALID".to_string());
        }
        Ok(())
    }

    fn session_key_base(&self) -> &str {
        let task_suffix = format!(":t{}:p{}", self.task_index, self.peer_id);
        self.session_key.strip_suffix(&task_suffix).unwrap_or("")
    }

    pub fn canonical_bytes(&self) -> Result<Vec<u8>, String> {
        self.validate()?;
        let payload = serde_json::to_vec(self)
            .map_err(|_| "CUSTODY_PEER_SIGNING_RECEIPT_CANONICALIZE_FAILED".to_string())?;
        let mut canonical = b"wayones-custody-peer-signing-receipt-v1\0".to_vec();
        canonical.extend_from_slice(&payload);
        Ok(canonical)
    }
}

impl PeerSigningReceipt {
    pub fn sign(payload: PeerSigningReceiptPayload, key: &SigningKey) -> Result<Self, String> {
        let bytes = payload.canonical_bytes()?;
        Ok(Self {
            payload,
            peer_signature_hex: hex::encode(key.sign(&bytes).to_bytes()),
        })
    }

    pub fn verify(&self, expected_peer_id: u8, key: &VerifyingKey) -> Result<(), String> {
        self.payload.validate()?;
        if self.payload.peer_id != expected_peer_id {
            return Err("CUSTODY_PEER_SIGNING_RECEIPT_PEER_MISMATCH".to_string());
        }
        let raw = hex::decode(&self.peer_signature_hex)
            .map_err(|_| "CUSTODY_PEER_SIGNING_RECEIPT_SIGNATURE_INVALID".to_string())?;
        let signature = Signature::from_slice(&raw)
            .map_err(|_| "CUSTODY_PEER_SIGNING_RECEIPT_SIGNATURE_INVALID".to_string())?;
        key.verify_strict(&self.payload.canonical_bytes()?, &signature)
            .map_err(|_| "CUSTODY_PEER_SIGNING_RECEIPT_SIGNATURE_REJECTED".to_string())
    }
}

pub fn signing_result_hash(r_hex: &str, s_hex: &str, recovery_id: u8) -> Result<String, String> {
    let r = hex::decode(r_hex).map_err(|_| "CUSTODY_SIGNING_RESULT_R_INVALID")?;
    let s = hex::decode(s_hex).map_err(|_| "CUSTODY_SIGNING_RESULT_S_INVALID")?;
    if r.len() != 32 || s.len() != 32 || recovery_id > 3 {
        return Err("CUSTODY_SIGNING_RESULT_INVALID".to_string());
    }
    let mut hash = Sha256::new();
    hash.update(b"wayones-custody-signing-result-v1\0");
    hash.update(r);
    hash.update(s);
    hash.update([recovery_id]);
    Ok(hex::encode(hash.finalize()))
}

fn is_lower_hex_32(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

#[cfg(test)]
mod tests {
    use super::{signing_result_hash, PeerSigningReceipt, PeerSigningReceiptPayload};
    use ed25519_dalek::SigningKey;

    fn payload() -> PeerSigningReceiptPayload {
        PeerSigningReceiptPayload {
            version: 1,
            lease_id: "lease-1".into(),
            peer_id: 2,
            policy_epoch: 7,
            session_key: "base-session:t0:p2".into(),
            attestation_id: "attestation-1".into(),
            operation_id: "operation-1".into(),
            key_id: "key-1".into(),
            intent_digest: "11".repeat(32),
            task_index: 0,
            result_hash: "22".repeat(32),
        }
    }

    #[test]
    fn canonical_receipt_bytes_match_cross_runtime_golden_vector() {
        let value = payload();
        let expected = format!(
            "wayones-custody-peer-signing-receipt-v1\0{{\"version\":1,\"leaseId\":\"lease-1\",\"peerId\":2,\"policyEpoch\":7,\"sessionKey\":\"base-session:t0:p2\",\"attestationId\":\"attestation-1\",\"operationId\":\"operation-1\",\"keyId\":\"key-1\",\"intentDigest\":\"{}\",\"taskIndex\":0,\"resultHash\":\"{}\"}}",
            "11".repeat(32),
            "22".repeat(32)
        );
        assert_eq!(value.canonical_bytes().unwrap(), expected.as_bytes());
    }

    #[test]
    fn peer_receipt_signs_and_verifies_exact_operation_bound_payload() {
        let key = SigningKey::from_bytes(&[0x31; 32]);
        let receipt = PeerSigningReceipt::sign(payload(), &key).unwrap();
        receipt.verify(2, &key.verifying_key()).unwrap();
        assert!(receipt
            .payload
            .canonical_bytes()
            .unwrap()
            .starts_with(b"wayones-custody-peer-signing-receipt-v1\0"));
        assert!(receipt.verify(1, &key.verifying_key()).is_err());
        let mut changed = receipt.clone();
        changed.payload.lease_id = "different-lease".into();
        assert!(changed.verify(2, &key.verifying_key()).is_err());
    }

    #[test]
    fn peer_receipt_rejects_malformed_binding_and_digest() {
        let key = SigningKey::from_bytes(&[0x32; 32]);
        let mut bad = payload();
        bad.session_key = "base-session:t1:p2".into();
        assert!(PeerSigningReceipt::sign(bad, &key).is_err());
        let mut bad = payload();
        bad.session_key = format!(":t{}:p{}", bad.task_index, bad.peer_id);
        assert!(PeerSigningReceipt::sign(bad, &key).is_err());
        let mut bad = payload();
        bad.intent_digest = "AA".repeat(32);
        assert!(PeerSigningReceipt::sign(bad, &key).is_err());
    }

    #[test]
    fn signing_result_hash_binds_r_s_and_recovery_id() {
        let r = "11".repeat(32);
        let s = "22".repeat(32);
        let first = signing_result_hash(&r, &s, 1).unwrap();
        assert_eq!(first.len(), 64);
        assert_ne!(first, signing_result_hash(&r, &s, 2).unwrap());
        assert!(signing_result_hash("11", &s, 1).is_err());
    }
}
