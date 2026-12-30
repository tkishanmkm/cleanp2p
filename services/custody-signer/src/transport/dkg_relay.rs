use ed25519_dalek::{Signature, VerifyingKey};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;

pub const MAX_OUTBOX_RESPONSE_BYTES: usize = 256 * 1024;
pub const MAX_OUTBOUND_BODY_BYTES: usize = 1_048_576;
const MAX_NONCE_LEN: usize = 128;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Phase2OutboxResponse {
    pub session_id: String,
    pub party_index: u8,
    pub outbound: Vec<SignedDkgOutbound>,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SignedDkgOutbound {
    pub kind: String,
    pub target_party: Option<u8>,
    pub body_json: String,
    pub peer_timestamp_sec: i64,
    pub peer_nonce: String,
    pub peer_signature_hex: String,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BroadcastBody {
    session_key: String,
    session_id: String,
    phase: u8,
    frames_hex: String,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PrivateBody {
    session_key: String,
    envelope: PrivateEnvelope,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PrivateEnvelope {
    version: u8,
    session_id: String,
    source_party: u8,
    target_party: u8,
    phase: u8,
    message_type: u8,
    message_id: String,
    nonce: Vec<u8>,
    ciphertext: Vec<u8>,
}

/// A validated dispatch instruction. The exact signed body is retained unchanged.
#[derive(Debug, Clone, Eq, PartialEq)]
pub struct RelayDispatch {
    pub recipient_party: u8,
    pub path: &'static str,
    pub body_json: String,
    pub peer_timestamp_sec: i64,
    pub peer_nonce: String,
    pub peer_signature_hex: String,
}

pub fn validate_phase2_outbox(
    raw_response: &[u8],
    expected_session: &str,
    expected_source_party: u8,
    source_peer_key: &VerifyingKey,
    now_sec: i64,
) -> Result<Vec<RelayDispatch>, &'static str> {
    validate_phase_outbox(
        raw_response,
        expected_session,
        2,
        expected_source_party,
        source_peer_key,
        now_sec,
    )
}

pub fn validate_phase3_outbox(
    raw_response: &[u8],
    expected_session: &str,
    expected_source_party: u8,
    source_peer_key: &VerifyingKey,
    now_sec: i64,
) -> Result<Vec<RelayDispatch>, &'static str> {
    validate_phase_outbox(
        raw_response,
        expected_session,
        3,
        expected_source_party,
        source_peer_key,
        now_sec,
    )
}
fn validate_phase_outbox(
    raw_response: &[u8],
    expected_session: &str,
    expected_phase: u8,
    expected_source_party: u8,
    source_peer_key: &VerifyingKey,
    now_sec: i64,
) -> Result<Vec<RelayDispatch>, &'static str> {
    if raw_response.is_empty() || raw_response.len() > MAX_OUTBOX_RESPONSE_BYTES {
        return Err("DKG_OUTBOX_RESPONSE_SIZE_INVALID");
    }
    if !(1..=3).contains(&expected_source_party) || !valid_session(expected_session) {
        return Err("DKG_OUTBOX_EXPECTED_IDENTITY_INVALID");
    }
    let response: Phase2OutboxResponse =
        serde_json::from_slice(raw_response).map_err(|_| "DKG_OUTBOX_RESPONSE_JSON_INVALID")?;
    if response.session_id != expected_session
        || response.party_index != expected_source_party
        || response.outbound.len() != 3
    {
        return Err("DKG_OUTBOX_RESPONSE_IDENTITY_OR_CARDINALITY_INVALID");
    }
    let mut dispatches = Vec::with_capacity(4);
    let mut private_targets = BTreeSet::new();
    let mut saw_broadcast = false;
    for outbound in response.outbound {
        validate_nonce(&outbound.peer_nonce)?;
        if outbound.body_json.is_empty() || outbound.body_json.len() > MAX_OUTBOUND_BODY_BYTES {
            return Err("DKG_OUTBOUND_BODY_SIZE_INVALID");
        }
        if now_sec.abs_diff(outbound.peer_timestamp_sec) > 30 {
            return Err("DKG_OUTBOUND_SIGNATURE_EXPIRED");
        }
        match outbound.kind.as_str() {
            "broadcast" => {
                if saw_broadcast || outbound.target_party.is_some() {
                    return Err("DKG_OUTBOUND_BROADCAST_ROUTING_INVALID");
                }
                let body: BroadcastBody = serde_json::from_str(&outbound.body_json)
                    .map_err(|_| "DKG_OUTBOUND_BROADCAST_BODY_INVALID")?;
                if body.session_key != expected_session
                    || body.session_id != expected_session
                    || body.phase != expected_phase
                {
                    return Err("DKG_OUTBOUND_BROADCAST_BINDING_INVALID");
                }
                let frames = hex::decode(&body.frames_hex)
                    .map_err(|_| "DKG_OUTBOUND_BROADCAST_FRAMES_INVALID")?;
                if frames.is_empty() || frames.len() > MAX_OUTBOUND_BODY_BYTES {
                    return Err("DKG_OUTBOUND_BROADCAST_FRAMES_SIZE_INVALID");
                }
                verify_broadcast_signature(
                    source_peer_key,
                    expected_source_party,
                    expected_phase,
                    outbound.peer_timestamp_sec,
                    &outbound.peer_nonce,
                    expected_session,
                    &frames,
                    &outbound.peer_signature_hex,
                )?;
                for recipient in 1..=3 {
                    if recipient != expected_source_party {
                        dispatches.push(RelayDispatch {
                            recipient_party: recipient,
                            path: "/rpc/dkg/broadcast",
                            body_json: outbound.body_json.clone(),
                            peer_timestamp_sec: outbound.peer_timestamp_sec,
                            peer_nonce: outbound.peer_nonce.clone(),
                            peer_signature_hex: outbound.peer_signature_hex.clone(),
                        });
                    }
                }
                saw_broadcast = true;
            }
            "private" => {
                let target = outbound
                    .target_party
                    .ok_or("DKG_OUTBOUND_PRIVATE_TARGET_MISSING")?;
                if !(1..=3).contains(&target)
                    || target == expected_source_party
                    || !private_targets.insert(target)
                {
                    return Err("DKG_OUTBOUND_PRIVATE_TARGET_INVALID_OR_DUPLICATE");
                }
                let body: PrivateBody = serde_json::from_str(&outbound.body_json)
                    .map_err(|_| "DKG_OUTBOUND_PRIVATE_BODY_INVALID")?;
                let envelope = body.envelope;
                if body.session_key != expected_session
                    || envelope.version != 1
                    || envelope.session_id != expected_session
                    || envelope.source_party != expected_source_party
                    || envelope.target_party != target
                    || envelope.phase != expected_phase
                    || envelope.message_type != expected_phase
                    || envelope.message_id.is_empty()
                    || envelope.message_id.len() > 128
                    || envelope.nonce.len() != 12
                    || envelope.ciphertext.len() < 16
                    || envelope.ciphertext.len() > MAX_OUTBOUND_BODY_BYTES
                {
                    return Err("DKG_OUTBOUND_PRIVATE_BODY_INVALID");
                }
                verify_private_signature(
                    source_peer_key,
                    expected_source_party,
                    target,
                    outbound.peer_timestamp_sec,
                    &outbound.peer_nonce,
                    expected_session,
                    outbound.body_json.as_bytes(),
                    &outbound.peer_signature_hex,
                )?;
                dispatches.push(RelayDispatch {
                    recipient_party: target,
                    path: "/rpc/dkg/private",
                    body_json: outbound.body_json,
                    peer_timestamp_sec: outbound.peer_timestamp_sec,
                    peer_nonce: outbound.peer_nonce,
                    peer_signature_hex: outbound.peer_signature_hex,
                });
            }
            _ => return Err("DKG_OUTBOUND_KIND_UNSUPPORTED"),
        }
    }
    if !saw_broadcast || private_targets.len() != 2 {
        return Err("DKG_OUTBOX_PHASE_ROSTER_INCOMPLETE");
    }
    dispatches.sort_by_key(|item| (item.recipient_party, item.path));
    Ok(dispatches)
}

fn valid_session(value: &str) -> bool {
    (32..=128).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}
fn validate_nonce(value: &str) -> Result<(), &'static str> {
    if value.len() < 8
        || value.len() > MAX_NONCE_LEN
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("DKG_OUTBOUND_NONCE_INVALID");
    }
    Ok(())
}
#[allow(clippy::too_many_arguments)]
fn verify_private_signature(
    key: &VerifyingKey,
    source: u8,
    target: u8,
    timestamp: i64,
    nonce: &str,
    session: &str,
    body: &[u8],
    signature_hex: &str,
) -> Result<(), &'static str> {
    let digest = hex::encode(Sha256::digest(body));
    let message = format!(
        "wayones-dkg-peer-origin-v1|{source}|{target}|{timestamp}|{nonce}|{session}|{digest}"
    );
    verify_signature(key, &message, signature_hex)
}
#[allow(clippy::too_many_arguments)]
fn verify_broadcast_signature(
    key: &VerifyingKey,
    source: u8,
    phase: u8,
    timestamp: i64,
    nonce: &str,
    session: &str,
    frames: &[u8],
    signature_hex: &str,
) -> Result<(), &'static str> {
    let digest = hex::encode(Sha256::digest(frames));
    let message = format!(
        "wayones-dkg-peer-broadcast-v1|{source}|{phase}|{timestamp}|{nonce}|{session}|{digest}"
    );
    verify_signature(key, &message, signature_hex)
}
fn verify_signature(
    key: &VerifyingKey,
    message: &str,
    signature_hex: &str,
) -> Result<(), &'static str> {
    let bytes =
        hex::decode(signature_hex).map_err(|_| "DKG_OUTBOUND_SIGNATURE_ENCODING_INVALID")?;
    let signature =
        Signature::from_slice(&bytes).map_err(|_| "DKG_OUTBOUND_SIGNATURE_ENCODING_INVALID")?;
    key.verify_strict(message.as_bytes(), &signature)
        .map_err(|_| "DKG_OUTBOUND_PEER_SIGNATURE_INVALID")
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    fn fixture(phase: u8) -> (Vec<u8>, SigningKey) {
        let key = SigningKey::from_bytes(&[7u8; 32]);
        let session = "session_0123456789abcdef0123456789";
        let timestamp = 1_800_000_000i64;
        let frames = vec![0x21, 0x22, 0x23];
        let nonce = "broadcastnonce01";
        let digest = hex::encode(Sha256::digest(&frames));
        let msg = format!(
            "wayones-dkg-peer-broadcast-v1|1|{phase}|{timestamp}|{nonce}|{session}|{digest}"
        );
        let mut outbound = vec![serde_json::json!({
            "kind":"broadcast","targetParty":null,
            "bodyJson":serde_json::json!({"sessionKey":session,"sessionId":session,"phase":phase,"framesHex":hex::encode(&frames)}).to_string(),
            "peerTimestampSec":timestamp,"peerNonce":nonce,
            "peerSignatureHex":hex::encode(key.sign(msg.as_bytes()).to_bytes())
        })];
        for target in [2u8, 3u8] {
            let body = serde_json::json!({"sessionKey":session,"envelope":{
                "version":1,"sessionId":session,"sourceParty":1,"targetParty":target,
                "phase":phase,"messageType":phase,"messageId":format!("message-{target}"),
                "nonce":vec![1u8;12],"ciphertext":vec![2u8;32]
            }})
            .to_string();
            let nonce = format!("private_nonce_{target}");
            let digest = hex::encode(Sha256::digest(body.as_bytes()));
            let msg = format!(
                "wayones-dkg-peer-origin-v1|1|{target}|{timestamp}|{nonce}|{session}|{digest}"
            );
            outbound.push(serde_json::json!({
                "kind":"private","targetParty":target,"bodyJson":body,
                "peerTimestampSec":timestamp,"peerNonce":nonce,
                "peerSignatureHex":hex::encode(key.sign(msg.as_bytes()).to_bytes())
            }));
        }
        (
            serde_json::json!({"sessionId":session,"partyIndex":1,"outbound":outbound})
                .to_string()
                .into_bytes(),
            key,
        )
    }

    #[test]
    fn validates_signatures_and_routes_broadcast_fanout_and_private_unicast() {
        let (raw, key) = fixture(2);
        let result = validate_phase2_outbox(
            &raw,
            "session_0123456789abcdef0123456789",
            1,
            &key.verifying_key(),
            1_800_000_000,
        )
        .unwrap();
        assert_eq!(result.len(), 4);
        assert_eq!(
            result
                .iter()
                .filter(|x| x.path == "/rpc/dkg/broadcast")
                .count(),
            2
        );
        assert_eq!(
            result
                .iter()
                .filter(|x| x.path == "/rpc/dkg/private")
                .count(),
            2
        );
        assert!(result
            .iter()
            .any(|x| x.recipient_party == 2 && x.path == "/rpc/dkg/broadcast"));
        assert!(result
            .iter()
            .any(|x| x.recipient_party == 3 && x.path == "/rpc/dkg/broadcast"));
        assert!(result
            .iter()
            .any(|x| x.recipient_party == 2 && x.path == "/rpc/dkg/private"));
        assert!(result
            .iter()
            .any(|x| x.recipient_party == 3 && x.path == "/rpc/dkg/private"));
    }

    #[test]
    fn phase3_outbox_is_phase_bound_and_signature_verified() {
        let (raw, key) = fixture(3);
        let result = validate_phase3_outbox(
            &raw,
            "session_0123456789abcdef0123456789",
            1,
            &key.verifying_key(),
            1_800_000_000,
        )
        .unwrap();
        assert_eq!(result.len(), 4);
        assert!(validate_phase2_outbox(
            &raw,
            "session_0123456789abcdef0123456789",
            1,
            &key.verifying_key(),
            1_800_000_000,
        )
        .is_err());
    }
    #[test]
    fn rejects_tampered_body_and_wrong_identity() {
        let (raw, key) = fixture(2);
        let mut value: serde_json::Value = serde_json::from_slice(&raw).unwrap();
        value["outbound"][1]["bodyJson"] = serde_json::json!("{\"tampered\":true}");
        let tampered = serde_json::to_vec(&value).unwrap();
        assert_eq!(
            validate_phase2_outbox(
                &tampered,
                "session_0123456789abcdef0123456789",
                1,
                &key.verifying_key(),
                1_800_000_000
            ),
            Err("DKG_OUTBOUND_PRIVATE_BODY_INVALID")
        );
        assert_eq!(
            validate_phase2_outbox(
                &raw,
                "session_0123456789abcdef0123456789",
                2,
                &key.verifying_key(),
                1_800_000_000
            ),
            Err("DKG_OUTBOX_RESPONSE_IDENTITY_OR_CARDINALITY_INVALID")
        );
    }

    #[test]
    fn rejects_stale_signatures_and_duplicate_targets() {
        let (raw, key) = fixture(2);
        assert_eq!(
            validate_phase2_outbox(
                &raw,
                "session_0123456789abcdef0123456789",
                1,
                &key.verifying_key(),
                1_800_000_031
            ),
            Err("DKG_OUTBOUND_SIGNATURE_EXPIRED")
        );
        let mut value: serde_json::Value = serde_json::from_slice(&raw).unwrap();
        value["outbound"][2]["targetParty"] = serde_json::json!(2);
        let duplicate = serde_json::to_vec(&value).unwrap();
        assert_eq!(
            validate_phase2_outbox(
                &duplicate,
                "session_0123456789abcdef0123456789",
                1,
                &key.verifying_key(),
                1_800_000_000
            ),
            Err("DKG_OUTBOUND_PRIVATE_TARGET_INVALID_OR_DUPLICATE")
        );
    }
}

/// Recipient-signed proof that a specific immutable phase-2 relay body was accepted.
#[derive(Debug, Clone, Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DkgRelayReceipt {
    pub session_id: String,
    pub source_party: u8,
    pub recipient_party: u8,
    pub path: String,
    pub peer_timestamp_sec: i64,
    pub peer_nonce: String,
    pub body_sha256: String,
    pub accepted_at_sec: i64,
    pub receipt_signature_hex: String,
}

/// Verify a Worker receipt against the exact dispatch that was sent. The recipient
/// public key must come from the independently provisioned peer identity directory.
pub fn verify_dkg_relay_receipt(
    receipt: &DkgRelayReceipt,
    dispatch: &RelayDispatch,
    session_id: &str,
    source_party: u8,
    recipient_key: &VerifyingKey,
    now_sec: i64,
) -> Result<String, &'static str> {
    if !valid_session(session_id)
        || !(1..=3).contains(&source_party)
        || !(1..=3).contains(&dispatch.recipient_party)
        || source_party == dispatch.recipient_party
        || receipt.session_id != session_id
        || receipt.source_party != source_party
        || receipt.recipient_party != dispatch.recipient_party
        || receipt.path != dispatch.path
        || receipt.peer_timestamp_sec != dispatch.peer_timestamp_sec
        || receipt.peer_nonce != dispatch.peer_nonce
        || receipt.body_sha256 != hex::encode(Sha256::digest(dispatch.body_json.as_bytes()))
        || now_sec.abs_diff(receipt.accepted_at_sec) > 60
        || now_sec.abs_diff(receipt.peer_timestamp_sec) > 30
    {
        return Err("DKG_RELAY_RECEIPT_BINDING_INVALID");
    }
    validate_nonce(&receipt.peer_nonce)?;
    let message = format!(
        "wayones-dkg-relay-receipt-v1|{}|{}|{}|{}|{}|{}|{}|{}",
        receipt.session_id,
        receipt.source_party,
        receipt.recipient_party,
        receipt.path,
        receipt.peer_timestamp_sec,
        receipt.peer_nonce,
        receipt.body_sha256,
        receipt.accepted_at_sec
    );
    verify_signature(recipient_key, &message, &receipt.receipt_signature_hex)?;
    Ok(receipt.body_sha256.clone())
}

#[cfg(test)]
mod receipt_tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    #[test]
    fn recipient_receipt_is_bound_to_exact_dispatch_and_identity() {
        let recipient = SigningKey::from_bytes(&[41u8; 32]);
        let body = r#"{"sessionKey":"session_0123456789abcdef0123456789","sessionId":"session_0123456789abcdef0123456789","phase":phase,"framesHex":"010203"}"#;
        let dispatch = RelayDispatch {
            recipient_party: 2,
            path: "/rpc/dkg/broadcast",
            body_json: body.to_owned(),
            peer_timestamp_sec: 1_800_000_000,
            peer_nonce: "broadcastnonce01".to_owned(),
            peer_signature_hex: "ab".repeat(64),
        };
        let hash = hex::encode(Sha256::digest(body.as_bytes()));
        let accepted_at = 1_800_000_010i64;
        let message = format!(
            "wayones-dkg-relay-receipt-v1|session_0123456789abcdef0123456789|1|2|/rpc/dkg/broadcast|1800000000|broadcastnonce01|{hash}|{accepted_at}"
        );
        let receipt = DkgRelayReceipt {
            session_id: "session_0123456789abcdef0123456789".to_owned(),
            source_party: 1,
            recipient_party: 2,
            path: "/rpc/dkg/broadcast".to_owned(),
            peer_timestamp_sec: 1_800_000_000,
            peer_nonce: "broadcastnonce01".to_owned(),
            body_sha256: hash.clone(),
            accepted_at_sec: accepted_at,
            receipt_signature_hex: hex::encode(recipient.sign(message.as_bytes()).to_bytes()),
        };
        assert_eq!(
            verify_dkg_relay_receipt(
                &receipt,
                &dispatch,
                "session_0123456789abcdef0123456789",
                1,
                &recipient.verifying_key(),
                accepted_at
            )
            .unwrap(),
            hash
        );
        let mut wrong_recipient = receipt.clone();
        wrong_recipient.recipient_party = 3;
        assert!(verify_dkg_relay_receipt(
            &wrong_recipient,
            &dispatch,
            "session_0123456789abcdef0123456789",
            1,
            &recipient.verifying_key(),
            accepted_at
        )
        .is_err());
        let mut wrong_body = dispatch.clone();
        wrong_body.body_json.push(' ');
        assert!(verify_dkg_relay_receipt(
            &receipt,
            &wrong_body,
            "session_0123456789abcdef0123456789",
            1,
            &recipient.verifying_key(),
            accepted_at
        )
        .is_err());
        assert!(verify_dkg_relay_receipt(
            &receipt,
            &dispatch,
            "session_0123456789abcdef0123456789",
            1,
            &SigningKey::from_bytes(&[42u8; 32]).verifying_key(),
            accepted_at
        )
        .is_err());
    }
}
