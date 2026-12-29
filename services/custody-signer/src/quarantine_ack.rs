//! Versioned, peer-authenticated quarantine acknowledgement primitives.
//! The caller must still enforce nonce uniqueness/replay persistence and compare
//! the verifying key with its immutable per-peer outbox identity snapshot.
use ed25519_dalek::{Signature, Signer, SigningKey, VerifyingKey};
use serde::{Deserialize, Serialize};

const DOMAIN: &[u8] = b"WAYONES-PEER-QUARANTINE-ACK-V1";
const MAX_FIELD_BYTES: usize = 4096;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PeerQuarantineAckPayload {
    pub protocol: String,
    pub incident_id: String,
    pub key_id: String,
    pub incident_digest: String,
    pub party_index: u8,
    pub locked: bool,
    pub request_nonce: String,
    pub session_key: String,
    pub issued_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SignedPeerQuarantineAck {
    pub payload: PeerQuarantineAckPayload,
    /// Lowercase hexadecimal Ed25519 signature over the canonical payload.
    pub signature_hex: String,
}

impl PeerQuarantineAckPayload {
    /// Domain-separated, unambiguous length-prefixed encoding. Do not replace
    /// with generic JSON serialization; this byte sequence is protocol ABI.
    pub fn canonical_bytes(&self) -> Result<Vec<u8>, String> {
        if self.protocol != "wayones-peer-quarantine-ack-v1"
            || self.incident_id.trim().is_empty()
            || self.key_id.trim().is_empty()
            || self.incident_digest.len() != 64
            || !self.incident_digest.bytes().all(|b| b.is_ascii_hexdigit())
            || self.party_index == 0
            || !self.locked
            || self.request_nonce.trim().is_empty()
            || self.session_key.trim().is_empty()
            || self.issued_at <= 0
        {
            return Err("PEER_QUARANTINE_ACK_PAYLOAD_INVALID".to_string());
        }
        let digest = self.incident_digest.to_ascii_lowercase();
        let party_index = [self.party_index];
        let locked = [u8::from(self.locked)];
        let issued_at = self.issued_at.to_be_bytes();
        let fields: [&[u8]; 9] = [
            self.protocol.as_bytes(),
            self.incident_id.as_bytes(),
            self.key_id.as_bytes(),
            digest.as_bytes(),
            &party_index,
            &locked,
            self.request_nonce.as_bytes(),
            self.session_key.as_bytes(),
            &issued_at,
        ];
        let mut out = Vec::with_capacity(256);
        out.extend_from_slice(DOMAIN);
        for field in fields {
            if field.len() > MAX_FIELD_BYTES || field.len() > u32::MAX as usize {
                return Err("PEER_QUARANTINE_ACK_FIELD_TOO_LARGE".to_string());
            }
            out.extend_from_slice(&(field.len() as u32).to_be_bytes());
            out.extend_from_slice(field);
        }
        Ok(out)
    }
}

pub fn sign_peer_quarantine_ack(
    payload: PeerQuarantineAckPayload,
    signing_key: &SigningKey,
) -> Result<SignedPeerQuarantineAck, String> {
    let signature = signing_key.sign(&payload.canonical_bytes()?);
    Ok(SignedPeerQuarantineAck {
        payload,
        signature_hex: hex::encode(signature.to_bytes()),
    })
}

pub fn verify_peer_quarantine_ack(
    ack: &SignedPeerQuarantineAck,
    expected_key: &VerifyingKey,
) -> Result<(), String> {
    let bytes = hex::decode(&ack.signature_hex)
        .map_err(|_| "PEER_QUARANTINE_ACK_SIGNATURE_ENCODING_INVALID".to_string())?;
    let signature = Signature::from_slice(&bytes)
        .map_err(|_| "PEER_QUARANTINE_ACK_SIGNATURE_LENGTH_INVALID".to_string())?;
    expected_key
        .verify_strict(&ack.payload.canonical_bytes()?, &signature)
        .map_err(|_| "PEER_QUARANTINE_ACK_SIGNATURE_INVALID".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn payload() -> PeerQuarantineAckPayload {
        PeerQuarantineAckPayload {
            protocol: "wayones-peer-quarantine-ack-v1".into(),
            incident_id: "incident-1".into(),
            key_id: "key-1".into(),
            incident_digest: "ab".repeat(32),
            party_index: 2,
            locked: true,
            request_nonce: "nonce-unique-1".into(),
            session_key: "session-1".into(),
            issued_at: 1_800_000_000,
        }
    }

    #[test]
    fn signed_ack_verifies_only_for_expected_peer_key() {
        let signer = SigningKey::from_bytes(&[7u8; 32]);
        let other = SigningKey::from_bytes(&[8u8; 32]);
        let ack = sign_peer_quarantine_ack(payload(), &signer).unwrap();
        verify_peer_quarantine_ack(&ack, &signer.verifying_key()).unwrap();
        assert!(verify_peer_quarantine_ack(&ack, &other.verifying_key()).is_err());
    }

    #[test]
    fn signed_ack_rejects_tampered_payload() {
        let signer = SigningKey::from_bytes(&[9u8; 32]);
        let mut ack = sign_peer_quarantine_ack(payload(), &signer).unwrap();
        ack.payload.incident_id = "different-incident".into();
        assert!(verify_peer_quarantine_ack(&ack, &signer.verifying_key()).is_err());
    }

    #[test]
    fn ack_payload_rejects_unlocked_or_missing_nonce() {
        let mut p = payload();
        p.locked = false;
        assert!(p.canonical_bytes().is_err());
        let mut p = payload();
        p.request_nonce.clear();
        assert!(p.canonical_bytes().is_err());
    }
}
