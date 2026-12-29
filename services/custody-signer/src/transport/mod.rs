use std::collections::BTreeMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use aes_gcm::aead::{Aead, KeyInit as AeadKeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use dkls23_core::protocols::dkg::{
    BroadcastDerivationPhase2to4, BroadcastDerivationPhase3to4, ProofCommitment,
};
use dkls23_core::protocols::signing::{Broadcast3to4, TransmitPhase1to2, TransmitPhase2to3};
use dkls23_core::protocols::Abort;
use ed25519_dalek::{Signature as Ed25519Sig, Signer as _, SigningKey, VerifyingKey};
use hmac::{Hmac, KeyInit as HmacKeyInit, Mac};
use k256::{AffinePoint, Secp256k1};
use rand::RngExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use x509_parser::extensions::GeneralName;
use x509_parser::prelude::*;
use zeroize::{Zeroize, Zeroizing};

use crate::config::PeerEndpointConfig;
use crate::policy::{SignedPolicyAuthorization, SigningIntentContract};

type HmacSha256 = Hmac<Sha256>;

/// Strict upper bound on peer RPC JSON payloads (4 MiB accommodates DKLs23 DKG OT/ZK JSON envelopes while bounding DoS memory).
pub const MAX_PEER_MESSAGE_BYTES: usize = 4 * 1024 * 1024;

/// X.509 mTLS identity extracted from verified peer leaf certificate in TLS handshake.
#[derive(Debug, Clone)]
pub struct VerifiedClientCert {
    pub dns_sans: Vec<String>,
    pub ip_sans: Vec<String>,
}

fn normalize_dns_identity(value: &str) -> String {
    value.trim().trim_end_matches('.').to_ascii_lowercase()
}

impl VerifiedClientCert {
    /// Match only DNS/IP Subject Alternative Names. Common Name is never an identity source.
    pub fn matches_san(&self, expected: &str) -> bool {
        let expected = expected.trim();
        if expected.is_empty() {
            return false;
        }
        if let Ok(expected_ip) = expected.parse::<std::net::IpAddr>() {
            return self
                .ip_sans
                .iter()
                .any(|candidate| candidate.parse::<std::net::IpAddr>().ok() == Some(expected_ip));
        }
        let target = normalize_dns_identity(expected);
        !target.is_empty()
            && self
                .dns_sans
                .iter()
                .any(|dns| normalize_dns_identity(dns) == target)
    }
}

pub fn extract_verified_cert_sans(der_bytes: &[u8]) -> Result<VerifiedClientCert, String> {
    let (_, cert) = X509Certificate::from_der(der_bytes)
        .map_err(|_| "MTLS_LEAF_CERT_PARSE_FAILED".to_string())?;
    let mut dns_sans = Vec::new();
    let mut ip_sans = Vec::new();

    let san_ext = cert
        .subject_alternative_name()
        .map_err(|_| "MTLS_SAN_EXTENSION_MALFORMED".to_string())?
        .ok_or_else(|| "MTLS_SAN_EXTENSION_MISSING".to_string())?;

    for name in &san_ext.value.general_names {
        match name {
            GeneralName::DNSName(d) => dns_sans.push((*d).to_string()),
            GeneralName::IPAddress(ip) => {
                let parsed = match ip.len() {
                    4 => std::net::IpAddr::V4(std::net::Ipv4Addr::new(ip[0], ip[1], ip[2], ip[3])),
                    16 => {
                        let mut octets = [0u8; 16];
                        octets.copy_from_slice(ip);
                        std::net::IpAddr::V6(std::net::Ipv6Addr::from(octets))
                    }
                    _ => return Err("MTLS_SAN_IP_ADDRESS_INVALID".to_string()),
                };
                ip_sans.push(parsed.to_string());
            }
            _ => {}
        }
    }

    if dns_sans.is_empty() && ip_sans.is_empty() {
        return Err("MTLS_SAN_IDENTITY_MISSING".to_string());
    }

    Ok(VerifiedClientCert { dns_sans, ip_sans })
}

pub fn parse_ed25519_signing_key(seed_hex: &str) -> Result<SigningKey, String> {
    let clean = seed_hex
        .trim()
        .trim_start_matches("0x")
        .trim_start_matches("0X");
    let raw = Zeroizing::new(hex::decode(clean).map_err(|_| "ED25519_SEED_HEX_INVALID")?);
    if raw.len() != 32 {
        return Err("ED25519_SEED_LEN_INVALID".to_string());
    }
    let mut seed = [0u8; 32];
    seed.copy_from_slice(&raw);
    let sk = SigningKey::from_bytes(&seed);
    seed.zeroize();
    Ok(sk)
}

pub fn parse_ed25519_verifying_key(pub_hex: &str) -> Result<VerifyingKey, String> {
    let clean = pub_hex
        .trim()
        .trim_start_matches("0x")
        .trim_start_matches("0X");
    let raw = hex::decode(clean).map_err(|_| "ED25519_PUBKEY_HEX_INVALID")?;
    if raw.len() != 32 {
        return Err("ED25519_PUBKEY_LEN_INVALID".to_string());
    }
    let mut arr = [0u8; 32];
    arr.copy_from_slice(&raw);
    VerifyingKey::from_bytes(&arr).map_err(|_| "ED25519_PUBKEY_DECODE_FAILED".to_string())
}

pub fn sign_caller_rpc_ed25519(
    signing_key: &SigningKey,
    caller_role: &str,
    target_party: u8,
    ts_sec: i64,
    nonce: &str,
    session_key: &str,
    raw_body: &str,
) -> String {
    let body_hash = hex::encode(Sha256::digest(raw_body.as_bytes()));
    let msg = format!(
        "wayones-peer-rpc-v2|{}|{}|{}|{}|{}|{}",
        caller_role, target_party, ts_sec, nonce, session_key, body_hash
    );
    let sig = signing_key.sign(msg.as_bytes());
    hex::encode(sig.to_bytes())
}

#[allow(clippy::too_many_arguments)] // These independently signed fields form the peer-RPC authentication domain.
pub fn verify_caller_rpc_ed25519(
    trusted_pubkey: &VerifyingKey,
    caller_role: &str,
    target_party: u8,
    ts_sec: i64,
    nonce: &str,
    session_key: &str,
    raw_body: &str,
    provided_sig_hex: &str,
    now_sec: i64,
) -> bool {
    if (now_sec - ts_sec).abs() > 30 {
        return false;
    }
    let Ok(sig_bytes) = hex::decode(provided_sig_hex.trim()) else {
        return false;
    };
    let Ok(sig) = Ed25519Sig::from_slice(&sig_bytes) else {
        return false;
    };
    let body_hash = hex::encode(Sha256::digest(raw_body.as_bytes()));
    let msg = format!(
        "wayones-peer-rpc-v2|{}|{}|{}|{}|{}|{}",
        caller_role, target_party, ts_sec, nonce, session_key, body_hash
    );
    trusted_pubkey.verify_strict(msg.as_bytes(), &sig).is_ok()
}

/// Authenticated & E2E encrypted peer-to-peer message envelope.
/// Even when transported via a coordinator relay, neither the coordinator nor non-recipient peers
/// can decrypt point-to-point secret fragments, ZeroShare seeds, OT seeds, or Repair terms.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SealedPeerMessage {
    pub protocol: String,
    pub session_id: String,
    pub round: String,
    pub sender_party: u8,
    pub receiver_party: u8,
    pub ephemeral_pk_hex: String,
    pub nonce_hex: String,
    pub ciphertext_hex: String,
    pub sender_ed25519_sig_hex: String,
}

fn derive_box_key(shared_x: &[u8], aad: &[u8]) -> Result<Zeroizing<[u8; 32]>, String> {
    let mut ex = <HmacSha256 as HmacKeyInit>::new_from_slice(b"wayones-p2p-ecdh-salt-v1")
        .map_err(|_| "P2P_HKDF_INIT_FAILED".to_string())?;
    ex.update(shared_x);
    let prk = Zeroizing::new(ex.finalize().into_bytes());
    let mut exp = <HmacSha256 as HmacKeyInit>::new_from_slice(&prk)
        .map_err(|_| "P2P_HKDF_EXPAND_FAILED".to_string())?;
    exp.update(aad);
    exp.update(&[0x01u8]);
    let okm = Zeroizing::new(exp.finalize().into_bytes());
    let mut out = Zeroizing::new([0u8; 32]);
    out.copy_from_slice(&okm[..32]);
    Ok(out)
}

#[allow(clippy::too_many_arguments)]
pub fn seal_p2p_payload(
    protocol: &str,
    session_id: &str,
    round: &str,
    sender_party: u8,
    receiver_party: u8,
    sender_ed25519_key: &SigningKey,
    receiver_box_pubkey_hex: &str,
    plaintext: &[u8],
) -> Result<SealedPeerMessage, String> {
    let pk_bytes = hex::decode(receiver_box_pubkey_hex.trim())
        .map_err(|_| "P2P_RECEIVER_BOX_PK_INVALID".to_string())?;
    let recv_pk = k256::PublicKey::from_sec1_bytes(&pk_bytes)
        .map_err(|_| "P2P_RECEIVER_BOX_PK_DECODE_FAILED".to_string())?;

    let mut eph_bytes = Zeroizing::new([0u8; 32]);
    rand::rng().fill(&mut *eph_bytes);
    let eph_sk = k256::SecretKey::from_slice(&*eph_bytes)
        .map_err(|_| "P2P_EPHEMERAL_KEY_INVALID".to_string())?;
    let eph_pk_hex = hex::encode(eph_sk.public_key().to_sec1_bytes());
    let shared = k256::ecdh::diffie_hellman(eph_sk.to_nonzero_scalar(), recv_pk.as_affine());

    let aad = format!("p2p-v1|{protocol}|{session_id}|{round}|{sender_party}|{receiver_party}");
    let key = derive_box_key(shared.raw_secret_bytes().as_slice(), aad.as_bytes())?;

    let mut nonce_bytes = [0u8; 12];
    rand::rng().fill(&mut nonce_bytes);
    let cipher = Aes256Gcm::new_from_slice(&*key).map_err(|_| "P2P_AEAD_INIT_FAILED")?;
    let ct = cipher
        .encrypt(
            Nonce::from_slice(&nonce_bytes),
            Payload {
                msg: plaintext,
                aad: aad.as_bytes(),
            },
        )
        .map_err(|_| "P2P_AEAD_ENCRYPT_FAILED")?;

    let nonce_hex = hex::encode(nonce_bytes);
    let ciphertext_hex = hex::encode(&ct);
    let sign_msg = format!("{}|{}|{}|{}", aad, eph_pk_hex, nonce_hex, ciphertext_hex);
    let sig = sender_ed25519_key.sign(sign_msg.as_bytes());

    Ok(SealedPeerMessage {
        protocol: protocol.to_string(),
        session_id: session_id.to_string(),
        round: round.to_string(),
        sender_party,
        receiver_party,
        ephemeral_pk_hex: eph_pk_hex,
        nonce_hex,
        ciphertext_hex,
        sender_ed25519_sig_hex: hex::encode(sig.to_bytes()),
    })
}

pub fn open_p2p_payload(
    msg: &SealedPeerMessage,
    expected_protocol: &str,
    expected_session_id: &str,
    expected_round: &str,
    expected_receiver: u8,
    receiver_box_privkey_hex: &str,
    trusted_sender_ed25519_pubkey_hex: &str,
) -> Result<Zeroizing<Vec<u8>>, String> {
    if msg.protocol != expected_protocol
        || msg.session_id != expected_session_id
        || msg.round != expected_round
        || msg.receiver_party != expected_receiver
    {
        return Err("P2P_ENVELOPE_BINDING_MISMATCH".to_string());
    }

    let sender_vk = parse_ed25519_verifying_key(trusted_sender_ed25519_pubkey_hex)?;
    let sig_bytes = hex::decode(msg.sender_ed25519_sig_hex.trim())
        .map_err(|_| "P2P_SIG_HEX_INVALID".to_string())?;
    let sig = Ed25519Sig::from_slice(&sig_bytes).map_err(|_| "P2P_SIG_INVALID".to_string())?;

    let aad = format!(
        "p2p-v1|{}|{}|{}|{}|{}",
        msg.protocol, msg.session_id, msg.round, msg.sender_party, msg.receiver_party
    );
    let sign_msg = format!(
        "{}|{}|{}|{}",
        aad, msg.ephemeral_pk_hex, msg.nonce_hex, msg.ciphertext_hex
    );
    sender_vk
        .verify_strict(sign_msg.as_bytes(), &sig)
        .map_err(|_| "P2P_SENDER_SIGNATURE_INVALID".to_string())?;

    let priv_bytes = Zeroizing::new(
        hex::decode(receiver_box_privkey_hex.trim())
            .map_err(|_| "P2P_PRIV_HEX_INVALID".to_string())?,
    );
    let recv_sk = k256::SecretKey::from_slice(&priv_bytes)
        .map_err(|_| "P2P_PRIV_DECODE_FAILED".to_string())?;
    let eph_bytes =
        hex::decode(msg.ephemeral_pk_hex.trim()).map_err(|_| "P2P_EPH_HEX_INVALID".to_string())?;
    let eph_pk = k256::PublicKey::from_sec1_bytes(&eph_bytes)
        .map_err(|_| "P2P_EPH_DECODE_FAILED".to_string())?;

    let shared = k256::ecdh::diffie_hellman(recv_sk.to_nonzero_scalar(), eph_pk.as_affine());
    let key = derive_box_key(shared.raw_secret_bytes().as_slice(), aad.as_bytes())?;

    let nonce_bytes = hex::decode(msg.nonce_hex.trim()).map_err(|_| "P2P_NONCE_INVALID")?;
    if nonce_bytes.len() != 12 {
        return Err("P2P_NONCE_LEN_INVALID".to_string());
    }
    let ct = hex::decode(msg.ciphertext_hex.trim()).map_err(|_| "P2P_CT_INVALID")?;
    let cipher = Aes256Gcm::new_from_slice(&*key).map_err(|_| "P2P_AEAD_INIT_FAILED")?;
    let pt = Zeroizing::new(
        cipher
            .decrypt(
                Nonce::from_slice(&nonce_bytes),
                Payload {
                    msg: &ct,
                    aad: aad.as_bytes(),
                },
            )
            .map_err(|_| "P2P_AEAD_DECRYPT_FAILED".to_string())?,
    );
    Ok(pt)
}

// ============================================================
// Signing Protocol RPC Messages
// ============================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerRound1Request {
    pub session_key: String,
    pub sign_id_hex: String,
    pub key_id: String,
    pub intent_digest: String,
    pub intent: SigningIntentContract,
    pub policy_authorization: SignedPolicyAuthorization,
    pub counterparties: Vec<u8>,
    pub task_index: usize,
    pub total_tasks: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerRound1Response {
    pub party_index: u8,
    pub derived_pk_hex: String,
    pub transmit_1to2: Vec<TransmitPhase1to2>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerRound2Request {
    pub session_key: String,
    pub received_1to2: Vec<TransmitPhase1to2>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerRound2Response {
    pub party_index: u8,
    pub transmit_2to3: Vec<TransmitPhase2to3<Secp256k1>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerRound3Request {
    pub session_key: String,
    pub received_2to3: Vec<TransmitPhase2to3<Secp256k1>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerRound3Response {
    pub party_index: u8,
    pub x_coord_hex: String,
    pub broadcast_3to4: Broadcast3to4<Secp256k1>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerRound4Request {
    pub session_key: String,
    pub broadcasts: Vec<Broadcast3to4<Secp256k1>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerRound4Response {
    pub party_index: u8,
    pub r_hex: String,
    pub s_hex: String,
    pub recovery_id: u8,
}

// ============================================================
// Distributed DKG, RefreshComplete & Repair RPC Messages
// ============================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DkgPhase1Request {
    pub ceremony_id: String,
    pub key_id: String,
    pub session_id_hex: String,
    pub threshold: u8,
    pub share_count: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DkgPhase1Response {
    pub party_index: u8,
    pub sealed_fragments: Vec<SealedPeerMessage>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DkgPhase2Request {
    pub ceremony_id: String,
    pub session_id_hex: String,
    pub sealed_fragments: Vec<SealedPeerMessage>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DkgPhase2Response {
    pub party_index: u8,
    pub proof_commitment: ProofCommitment<Secp256k1>,
    pub sealed_zero_2to4: Vec<SealedPeerMessage>,
    pub bip_broadcast_2to4: BroadcastDerivationPhase2to4,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DkgPhase3Request {
    pub ceremony_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DkgPhase3Response {
    pub party_index: u8,
    pub sealed_zero_3to4: Vec<SealedPeerMessage>,
    pub sealed_mul_3to4: Vec<SealedPeerMessage>,
    pub bip_broadcast_3to4: BroadcastDerivationPhase3to4,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DkgPhase4Request {
    pub ceremony_id: String,
    pub proofs_commitments: Vec<ProofCommitment<Secp256k1>>,
    pub sealed_zero_2to4: Vec<SealedPeerMessage>,
    pub sealed_zero_3to4: Vec<SealedPeerMessage>,
    pub sealed_mul_3to4: Vec<SealedPeerMessage>,
    pub bip_2to4: BTreeMap<u8, BroadcastDerivationPhase2to4>,
    pub bip_3to4: BTreeMap<u8, BroadcastDerivationPhase3to4>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DistributedCeremonyPublicResult {
    pub party_index: u8,
    pub key_id: String,
    pub pk_hex: String,
    pub chain_code_hex: String,
    pub account_xpub: String,
    pub account_zpub: String,
    pub root_eth_address: String,
    pub root_tron_address: String,
    pub root_btc_address: String,
    pub public_package: dkls23_secp256k1::PublicKeyPackage,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefreshPhase1Request {
    pub ceremony_id: String,
    pub key_id: String,
    pub refresh_sid_hex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefreshPhase2Request {
    pub ceremony_id: String,
    pub refresh_sid_hex: String,
    pub sealed_fragments: Vec<SealedPeerMessage>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefreshPhase2Response {
    pub party_index: u8,
    pub proof_commitment: ProofCommitment<Secp256k1>,
    pub sealed_zero_2to4: Vec<SealedPeerMessage>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefreshPhase3Request {
    pub ceremony_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefreshPhase3Response {
    pub party_index: u8,
    pub sealed_zero_3to4: Vec<SealedPeerMessage>,
    pub sealed_mul_3to4: Vec<SealedPeerMessage>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefreshPhase4Request {
    pub ceremony_id: String,
    pub proofs_commitments: Vec<ProofCommitment<Secp256k1>>,
    pub sealed_zero_2to4: Vec<SealedPeerMessage>,
    pub sealed_zero_3to4: Vec<SealedPeerMessage>,
    pub sealed_mul_3to4: Vec<SealedPeerMessage>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepairTermRequest {
    pub ceremony_id: String,
    pub key_id: String,
    pub repair_id_hex: String,
    pub helpers: Vec<u8>,
    pub target_party: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepairTermResponse {
    pub party_index: u8,
    pub sealed_term: SealedPeerMessage,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepairAssembleRequest {
    pub ceremony_id: String,
    pub key_id: String,
    pub repair_id_hex: String,
    pub public_package: dkls23_secp256k1::PublicKeyPackage,
    pub sealed_terms: Vec<SealedPeerMessage>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepairAssembleResponse {
    pub party_index: u8,
    pub pk_hex: String,
    pub assembled_hollow_share: bool,
}

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PeerQuarantineRequest {
    pub incident_id: String,
    pub key_id: String,
    pub phase: String,
    pub session_key: String,
    pub incident_digest: String,
    pub abort: Abort,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PeerQuarantineAckEnvelope {
    pub payload: PeerQuarantineAckPayload,
    pub signature: String,
}

/// Versioned binary ABI: each of the nine fields is u32-BE length-prefixed.
pub fn peer_quarantine_ack_signing_bytes(
    payload: &PeerQuarantineAckPayload,
) -> Result<Vec<u8>, String> {
    const DOMAIN: &[u8] = b"WAYONES-PEER-QUARANTINE-ACK-V1";
    if payload.protocol != "wayones-peer-quarantine-ack-v1"
        || payload.party_index == 0
        || !payload.locked
        || payload.request_nonce.trim().is_empty()
        || payload.session_key.trim().is_empty()
        || payload.incident_id.trim().is_empty()
        || payload.key_id.trim().is_empty()
        || payload.incident_digest.len() != 64
        || !payload
            .incident_digest
            .bytes()
            .all(|b| b.is_ascii_hexdigit())
    {
        return Err("PEER_QUARANTINE_ACK_PAYLOAD_INVALID".to_string());
    }
    let digest = payload.incident_digest.to_ascii_lowercase();
    let party = [payload.party_index];
    let locked = [u8::from(payload.locked)];
    let issued_at = payload.issued_at.to_be_bytes();
    let fields: [&[u8]; 9] = [
        payload.protocol.as_bytes(),
        payload.incident_id.as_bytes(),
        payload.key_id.as_bytes(),
        digest.as_bytes(),
        &party,
        &locked,
        payload.request_nonce.as_bytes(),
        payload.session_key.as_bytes(),
        &issued_at,
    ];
    let mut out = Vec::with_capacity(DOMAIN.len() + 9 * 4 + 512);
    out.extend_from_slice(DOMAIN);
    for field in fields {
        if field.len() > 4096 {
            return Err("PEER_QUARANTINE_ACK_FIELD_TOO_LARGE".to_string());
        }
        let len = u32::try_from(field.len())
            .map_err(|_| "PEER_QUARANTINE_ACK_FIELD_TOO_LARGE".to_string())?;
        out.extend_from_slice(&len.to_be_bytes());
        out.extend_from_slice(field);
    }
    Ok(out)
}

pub fn sign_peer_quarantine_ack(
    signing_key: &SigningKey,
    payload: PeerQuarantineAckPayload,
) -> Result<PeerQuarantineAckEnvelope, String> {
    let bytes = peer_quarantine_ack_signing_bytes(&payload)?;
    let signature = signing_key.sign(&bytes);
    Ok(PeerQuarantineAckEnvelope {
        payload,
        signature: hex::encode(signature.to_bytes()),
    })
}

pub fn verify_peer_quarantine_ack(
    trusted_pubkey: &VerifyingKey,
    envelope: &PeerQuarantineAckEnvelope,
) -> bool {
    let Ok(bytes) = peer_quarantine_ack_signing_bytes(&envelope.payload) else {
        return false;
    };
    let Ok(raw) = hex::decode(envelope.signature.trim()) else {
        return false;
    };
    let Ok(signature) = Ed25519Sig::from_slice(&raw) else {
        return false;
    };
    trusted_pubkey.verify_strict(&bytes, &signature).is_ok()
}

/// Verify the ACK signature, request bindings and bounded timestamp freshness.
/// The expected payload is the gateway's per-attempt request binding; issuedAt
/// is supplied by the peer and checked against now_sec.
pub fn verify_peer_quarantine_ack_bound(
    trusted_pubkey: &VerifyingKey,
    envelope: &PeerQuarantineAckEnvelope,
    expected: &PeerQuarantineAckPayload,
    now_sec: i64,
    max_drift_secs: i64,
) -> bool {
    if max_drift_secs < 0 {
        return false;
    }
    let actual = &envelope.payload;
    let fresh = now_sec
        .checked_sub(actual.issued_at)
        .and_then(i64::checked_abs)
        .is_some_and(|drift| drift <= max_drift_secs);
    fresh
        && actual.protocol == expected.protocol
        && actual.incident_id == expected.incident_id
        && actual.key_id == expected.key_id
        && actual
            .incident_digest
            .eq_ignore_ascii_case(&expected.incident_digest)
        && actual.party_index == expected.party_index
        && actual.locked
        && expected.locked
        && actual.request_nonce == expected.request_nonce
        && actual.session_key == expected.session_key
        && verify_peer_quarantine_ack(trusted_pubkey, envelope)
}

pub type PeerQuarantineResponse = PeerQuarantineAckEnvelope;

pub fn peer_quarantine_digest(req: &PeerQuarantineRequest) -> Result<String, String> {
    let abort_json = serde_json::to_string(&req.abort)
        .map_err(|e| format!("PEER_QUARANTINE_ABORT_SERIALIZE_FAILED:{e}"))?;
    let input = format!(
        "wayones-dkls23-quarantine-v1|{}|{}|{}|{}|{}",
        req.incident_id.trim(),
        req.key_id.trim(),
        req.phase.trim(),
        req.session_key.trim(),
        abort_json
    );
    Ok(hex::encode(Sha256::digest(input.as_bytes())))
}

pub trait PeerTransport: Send + Sync {
    fn quarantine<'a>(
        &'a self,
        _party_index: u8,
        _req: PeerQuarantineRequest,
    ) -> BoxFuture<'a, Result<PeerQuarantineResponse, String>> {
        Box::pin(async { Err("PEER_QUARANTINE_TRANSPORT_UNSUPPORTED".to_string()) })
    }
    fn round1<'a>(
        &'a self,
        party_index: u8,
        req: PeerRound1Request,
    ) -> BoxFuture<'a, Result<PeerRound1Response, String>>;

    fn round2<'a>(
        &'a self,
        party_index: u8,
        req: PeerRound2Request,
    ) -> BoxFuture<'a, Result<PeerRound2Response, String>>;

    fn round3<'a>(
        &'a self,
        party_index: u8,
        req: PeerRound3Request,
    ) -> BoxFuture<'a, Result<PeerRound3Response, String>>;

    fn round4<'a>(
        &'a self,
        party_index: u8,
        req: PeerRound4Request,
    ) -> BoxFuture<'a, Result<PeerRound4Response, String>>;

    fn dkg_phase1<'a>(
        &'a self,
        party_index: u8,
        req: DkgPhase1Request,
    ) -> BoxFuture<'a, Result<DkgPhase1Response, String>>;

    fn dkg_phase2<'a>(
        &'a self,
        party_index: u8,
        req: DkgPhase2Request,
    ) -> BoxFuture<'a, Result<DkgPhase2Response, String>>;

    fn dkg_phase3<'a>(
        &'a self,
        party_index: u8,
        req: DkgPhase3Request,
    ) -> BoxFuture<'a, Result<DkgPhase3Response, String>>;

    fn dkg_phase4<'a>(
        &'a self,
        party_index: u8,
        req: DkgPhase4Request,
    ) -> BoxFuture<'a, Result<DistributedCeremonyPublicResult, String>>;

    fn refresh_phase1<'a>(
        &'a self,
        party_index: u8,
        req: RefreshPhase1Request,
    ) -> BoxFuture<'a, Result<DkgPhase1Response, String>>;

    fn refresh_phase2<'a>(
        &'a self,
        party_index: u8,
        req: RefreshPhase2Request,
    ) -> BoxFuture<'a, Result<RefreshPhase2Response, String>>;

    fn refresh_phase3<'a>(
        &'a self,
        party_index: u8,
        req: RefreshPhase3Request,
    ) -> BoxFuture<'a, Result<RefreshPhase3Response, String>>;

    fn refresh_phase4<'a>(
        &'a self,
        party_index: u8,
        req: RefreshPhase4Request,
    ) -> BoxFuture<'a, Result<DistributedCeremonyPublicResult, String>>;

    fn repair_term<'a>(
        &'a self,
        party_index: u8,
        req: RepairTermRequest,
    ) -> BoxFuture<'a, Result<RepairTermResponse, String>>;

    fn repair_assemble<'a>(
        &'a self,
        party_index: u8,
        req: RepairAssembleRequest,
    ) -> BoxFuture<'a, Result<RepairAssembleResponse, String>>;
}

#[derive(Debug)]
struct SanPinningServerCertVerifier {
    inner: Arc<rustls::client::WebPkiServerVerifier>,
    expected_san: Option<String>,
}

impl rustls::client::danger::ServerCertVerifier for SanPinningServerCertVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &rustls::pki_types::CertificateDer<'_>,
        intermediates: &[rustls::pki_types::CertificateDer<'_>],
        server_name: &rustls::pki_types::ServerName<'_>,
        ocsp_response: &[u8],
        now: rustls::pki_types::UnixTime,
    ) -> Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        let verified = self.inner.verify_server_cert(
            end_entity,
            intermediates,
            server_name,
            ocsp_response,
            now,
        )?;
        if let Some(ref expected) = self.expected_san {
            let parsed = extract_verified_cert_sans(end_entity.as_ref()).map_err(|_| {
                rustls::Error::InvalidCertificate(rustls::CertificateError::BadEncoding)
            })?;
            if !parsed.matches_san(expected) {
                return Err(rustls::Error::InvalidCertificate(
                    rustls::CertificateError::ApplicationVerificationFailure,
                ));
            }
        }
        Ok(verified)
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        self.inner.verify_tls12_signature(message, cert, dss)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        self.inner.verify_tls13_signature(message, cert, dss)
    }

    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        self.inner.supported_verify_schemes()
    }
}

pub struct HttpPeerTransport {
    clients: BTreeMap<u8, (reqwest::Client, String)>,
    peer_verify_keys: BTreeMap<u8, VerifyingKey>,
    gateway_signing_key: SigningKey,
}

impl HttpPeerTransport {
    #[allow(deprecated)] // The crate enables rustls-ring only; no alternative provider is configured.
    pub fn new(
        peer_configs: &[PeerEndpointConfig],
        gateway_ed25519_seed_hex: &str,
        ca_cert_pem: Option<&[u8]>,
        client_identity_pem: Option<&[u8]>,
    ) -> Result<Self, String> {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let gateway_signing_key = parse_ed25519_signing_key(gateway_ed25519_seed_hex)?;

        let mut clients = BTreeMap::new();
        let mut peer_verify_keys = BTreeMap::new();
        for p in peer_configs {
            let peer_verify_key = parse_ed25519_verifying_key(&p.ed25519_pubkey_hex)?;
            if peer_verify_keys
                .insert(p.party_index, peer_verify_key)
                .is_some()
            {
                return Err("PEER_TRANSPORT_DUPLICATE_PARTY_INDEX".to_string());
            }
            let norm_url = p.base_url.trim().trim_end_matches('/').to_string();
            let is_https = norm_url.to_lowercase().starts_with("https://");
            let expected_san = p
                .expected_tls_san
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);

            if is_https && expected_san.is_some() && ca_cert_pem.is_none() {
                return Err("PEER_TRANSPORT_CA_REQUIRED_FOR_SAN_PINNING".to_string());
            }

            let mut builder = reqwest::Client::builder()
                .timeout(Duration::from_secs(15))
                .redirect(reqwest::redirect::Policy::none());

            if is_https {
                if let Some(ca_pem) = ca_cert_pem {
                    let mut ca_reader = std::io::BufReader::new(ca_pem);
                    let mut root_store = rustls::RootCertStore::empty();
                    for cert_res in rustls_pemfile::certs(&mut ca_reader) {
                        let der = cert_res.map_err(|e| format!("PEER_TRANSPORT_CA_INVALID:{e}"))?;
                        root_store
                            .add(der)
                            .map_err(|e| format!("PEER_TRANSPORT_CA_ADD_FAILED:{e}"))?;
                    }
                    let webpki_verifier =
                        rustls::client::WebPkiServerVerifier::builder_with_provider(
                            Arc::new(root_store),
                            provider.clone(),
                        )
                        .build()
                        .map_err(|e| format!("PEER_TRANSPORT_VERIFIER_BUILD_FAILED:{e}"))?;

                    let custom_verifier = Arc::new(SanPinningServerCertVerifier {
                        inner: webpki_verifier,
                        expected_san: expected_san.clone(),
                    });

                    let cfg_builder = rustls::ClientConfig::builder_with_provider(provider.clone())
                        .with_safe_default_protocol_versions()
                        .map_err(|e| format!("PEER_TRANSPORT_TLS_PROTO_FAILED:{e}"))?
                        .dangerous()
                        .with_custom_certificate_verifier(custom_verifier);

                    let tls_cfg = if let Some(id_pem) = client_identity_pem {
                        let mut cert_reader = std::io::BufReader::new(id_pem);
                        let certs: Vec<rustls::pki_types::CertificateDer<'static>> =
                            rustls_pemfile::certs(&mut cert_reader)
                                .collect::<Result<Vec<_>, _>>()
                                .map_err(|e| format!("PEER_TRANSPORT_IDENTITY_CERT_INVALID:{e}"))?;
                        let mut key_reader = std::io::BufReader::new(id_pem);
                        let key = rustls_pemfile::private_key(&mut key_reader)
                            .map_err(|e| format!("PEER_TRANSPORT_IDENTITY_KEY_INVALID:{e}"))?
                            .ok_or_else(|| "PEER_TRANSPORT_IDENTITY_KEY_MISSING".to_string())?;
                        cfg_builder
                            .with_client_auth_cert(certs, key)
                            .map_err(|e| format!("PEER_TRANSPORT_IDENTITY_BIND_FAILED:{e}"))?
                    } else {
                        cfg_builder.with_no_client_auth()
                    };

                    builder = builder.use_preconfigured_tls(tls_cfg);
                } else if let Some(id_pem) = client_identity_pem {
                    let identity = reqwest::Identity::from_pem(id_pem)
                        .map_err(|e| format!("PEER_TRANSPORT_IDENTITY_INVALID:{e}"))?;
                    builder = builder.identity(identity);
                }
            }

            let client = builder
                .build()
                .map_err(|e| format!("PEER_TRANSPORT_HTTP_BUILD_FAILED:{e}"))?;

            clients.insert(p.party_index, (client, norm_url));
        }

        Ok(Self {
            clients,
            peer_verify_keys,
            gateway_signing_key,
        })
    }

    async fn post_json<Req: Serialize, Resp: for<'de> Deserialize<'de>>(
        &self,
        party_index: u8,
        path: &str,
        session_key: &str,
        req: &Req,
    ) -> Result<Resp, String> {
        self.post_json_with_nonce(party_index, path, session_key, req)
            .await
            .map(|(response, _nonce)| response)
    }

    async fn post_json_with_nonce<Req: Serialize, Resp: for<'de> Deserialize<'de>>(
        &self,
        party_index: u8,
        path: &str,
        session_key: &str,
        req: &Req,
    ) -> Result<(Resp, String), String> {
        let (client, base) = self
            .clients
            .get(&party_index)
            .ok_or_else(|| format!("PEER_{party_index}_NOT_CONFIGURED"))?;
        let url = format!("{base}{path}");
        let body =
            serde_json::to_string(req).map_err(|e| format!("PEER_RPC_SERIALIZE_FAILED:{e}"))?;
        if body.len() > MAX_PEER_MESSAGE_BYTES {
            return Err("PEER_RPC_PAYLOAD_TOO_LARGE".to_string());
        }
        let ts = chrono::Utc::now().timestamp();
        let nonce = uuid::Uuid::new_v4().to_string();
        let sig = sign_caller_rpc_ed25519(
            &self.gateway_signing_key,
            "gateway",
            party_index,
            ts,
            &nonce,
            session_key,
            &body,
        );

        let resp = client
            .post(&url)
            .header("Content-Type", "application/json")
            .header("X-Wayones-Caller-Role", "gateway")
            .header("X-Wayones-Caller-Timestamp", ts.to_string())
            .header("X-Wayones-Caller-Nonce", &nonce)
            .header("X-Wayones-Peer-Session", session_key)
            .header("X-Wayones-Caller-Ed25519-Sig", sig)
            .body(body)
            .send()
            .await
            .map_err(|e| {
                let kind = if e.is_timeout() {
                    "TIMEOUT"
                } else if e.is_connect() {
                    "CONNECT"
                } else if e.is_request() {
                    "REQUEST"
                } else {
                    "TRANSPORT"
                };
                format!("PEER_{party_index}_HTTP_UNAVAILABLE:{kind}")
            })?;

        let status = resp.status();
        let raw_resp = resp
            .bytes()
            .await
            .map_err(|e| format!("PEER_{party_index}_BODY_READ_FAILED:{e}"))?;
        if raw_resp.len() > MAX_PEER_MESSAGE_BYTES {
            return Err("PEER_RPC_RESPONSE_TOO_LARGE".to_string());
        }
        if !status.is_success() {
            if let Ok(error_body) = serde_json::from_slice::<serde_json::Value>(&raw_resp) {
                if error_body.get("error").and_then(serde_json::Value::as_str)
                    == Some("DKLS23_ABORT")
                {
                    if let Some(details) = error_body.get("details") {
                        return Err(format!("PEER_{party_index}_DKLS23_ABORT:{details}"));
                    }
                    return Err(format!("PEER_{party_index}_DKLS23_ABORT:INVALID_DETAILS"));
                }
            }
            let err_txt = String::from_utf8_lossy(&raw_resp);
            return Err(format!(
                "PEER_{party_index}_REJECTED_HTTP_{}:{}",
                status.as_u16(),
                err_txt.chars().take(160).collect::<String>()
            ));
        }
        let parsed = serde_json::from_slice(&raw_resp)
            .map_err(|e| format!("PEER_{party_index}_RESPONSE_INVALID:{e}"))?;
        Ok((parsed, nonce))
    }
}

impl PeerTransport for HttpPeerTransport {
    fn quarantine<'a>(
        &'a self,
        party_index: u8,
        req: PeerQuarantineRequest,
    ) -> BoxFuture<'a, Result<PeerQuarantineResponse, String>> {
        Box::pin(async move {
            let session = req.session_key.clone();
            let (ack, request_nonce): (PeerQuarantineResponse, String) = self
                .post_json_with_nonce(party_index, "/peer/quarantine", &session, &req)
                .await?;
            let trusted_key = self
                .peer_verify_keys
                .get(&party_index)
                .ok_or_else(|| format!("PEER_{party_index}_VERIFY_KEY_NOT_CONFIGURED"))?;
            let expected = PeerQuarantineAckPayload {
                protocol: "wayones-peer-quarantine-ack-v1".to_string(),
                incident_id: req.incident_id.clone(),
                key_id: req.key_id.clone(),
                incident_digest: req.incident_digest.clone(),
                party_index,
                locked: true,
                request_nonce,
                session_key: req.session_key.clone(),
                issued_at: 0,
            };
            if !verify_peer_quarantine_ack_bound(
                trusted_key,
                &ack,
                &expected,
                chrono::Utc::now().timestamp(),
                30,
            ) {
                return Err(format!("PEER_{party_index}_QUARANTINE_ACK_BINDING_INVALID"));
            }
            Ok(ack)
        })
    }

    fn round1<'a>(
        &'a self,
        party_index: u8,
        req: PeerRound1Request,
    ) -> BoxFuture<'a, Result<PeerRound1Response, String>> {
        Box::pin(async move {
            let sk = req.session_key.clone();
            self.post_json(party_index, "/peer/sign/round1", &sk, &req)
                .await
        })
    }

    fn round2<'a>(
        &'a self,
        party_index: u8,
        req: PeerRound2Request,
    ) -> BoxFuture<'a, Result<PeerRound2Response, String>> {
        Box::pin(async move {
            let sk = req.session_key.clone();
            self.post_json(party_index, "/peer/sign/round2", &sk, &req)
                .await
        })
    }

    fn round3<'a>(
        &'a self,
        party_index: u8,
        req: PeerRound3Request,
    ) -> BoxFuture<'a, Result<PeerRound3Response, String>> {
        Box::pin(async move {
            let sk = req.session_key.clone();
            self.post_json(party_index, "/peer/sign/round3", &sk, &req)
                .await
        })
    }

    fn round4<'a>(
        &'a self,
        party_index: u8,
        req: PeerRound4Request,
    ) -> BoxFuture<'a, Result<PeerRound4Response, String>> {
        Box::pin(async move {
            let sk = req.session_key.clone();
            self.post_json(party_index, "/peer/sign/round4", &sk, &req)
                .await
        })
    }

    fn dkg_phase1<'a>(
        &'a self,
        party_index: u8,
        req: DkgPhase1Request,
    ) -> BoxFuture<'a, Result<DkgPhase1Response, String>> {
        Box::pin(async move {
            let sk = req.ceremony_id.clone();
            self.post_json(party_index, "/peer/dkg/phase1", &sk, &req)
                .await
        })
    }

    fn dkg_phase2<'a>(
        &'a self,
        party_index: u8,
        req: DkgPhase2Request,
    ) -> BoxFuture<'a, Result<DkgPhase2Response, String>> {
        Box::pin(async move {
            let sk = req.ceremony_id.clone();
            self.post_json(party_index, "/peer/dkg/phase2", &sk, &req)
                .await
        })
    }

    fn dkg_phase3<'a>(
        &'a self,
        party_index: u8,
        req: DkgPhase3Request,
    ) -> BoxFuture<'a, Result<DkgPhase3Response, String>> {
        Box::pin(async move {
            let sk = req.ceremony_id.clone();
            self.post_json(party_index, "/peer/dkg/phase3", &sk, &req)
                .await
        })
    }

    fn dkg_phase4<'a>(
        &'a self,
        party_index: u8,
        req: DkgPhase4Request,
    ) -> BoxFuture<'a, Result<DistributedCeremonyPublicResult, String>> {
        Box::pin(async move {
            let sk = req.ceremony_id.clone();
            self.post_json(party_index, "/peer/dkg/phase4", &sk, &req)
                .await
        })
    }

    fn refresh_phase1<'a>(
        &'a self,
        party_index: u8,
        req: RefreshPhase1Request,
    ) -> BoxFuture<'a, Result<DkgPhase1Response, String>> {
        Box::pin(async move {
            let sk = req.ceremony_id.clone();
            self.post_json(party_index, "/peer/refresh/phase1", &sk, &req)
                .await
        })
    }

    fn refresh_phase2<'a>(
        &'a self,
        party_index: u8,
        req: RefreshPhase2Request,
    ) -> BoxFuture<'a, Result<RefreshPhase2Response, String>> {
        Box::pin(async move {
            let sk = req.ceremony_id.clone();
            self.post_json(party_index, "/peer/refresh/phase2", &sk, &req)
                .await
        })
    }

    fn refresh_phase3<'a>(
        &'a self,
        party_index: u8,
        req: RefreshPhase3Request,
    ) -> BoxFuture<'a, Result<RefreshPhase3Response, String>> {
        Box::pin(async move {
            let sk = req.ceremony_id.clone();
            self.post_json(party_index, "/peer/refresh/phase3", &sk, &req)
                .await
        })
    }

    fn refresh_phase4<'a>(
        &'a self,
        party_index: u8,
        req: RefreshPhase4Request,
    ) -> BoxFuture<'a, Result<DistributedCeremonyPublicResult, String>> {
        Box::pin(async move {
            let sk = req.ceremony_id.clone();
            self.post_json(party_index, "/peer/refresh/phase4", &sk, &req)
                .await
        })
    }

    fn repair_term<'a>(
        &'a self,
        party_index: u8,
        req: RepairTermRequest,
    ) -> BoxFuture<'a, Result<RepairTermResponse, String>> {
        Box::pin(async move {
            let sk = req.ceremony_id.clone();
            self.post_json(party_index, "/peer/repair/term", &sk, &req)
                .await
        })
    }

    fn repair_assemble<'a>(
        &'a self,
        party_index: u8,
        req: RepairAssembleRequest,
    ) -> BoxFuture<'a, Result<RepairAssembleResponse, String>> {
        Box::pin(async move {
            let sk = req.ceremony_id.clone();
            self.post_json(party_index, "/peer/repair/assemble", &sk, &req)
                .await
        })
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn coordinate_distributed_signature(
    transport: &Arc<dyn PeerTransport>,
    quorum_peers: &[u8],
    key_id: &str,
    intent_digest: &str,
    intent: &SigningIntentContract,
    policy_authorization: &SignedPolicyAuthorization,
    task_index: usize,
    total_tasks: usize,
    base_session_id: &str,
) -> Result<(AffinePoint, ([u8; 32], [u8; 32], u8)), String> {
    if quorum_peers.len() < 2 {
        return Err("COORDINATOR_QUORUM_BELOW_THRESHOLD".to_string());
    }

    let mut sign_id_bytes = [0u8; 32];
    rand::rng().fill(&mut sign_id_bytes);
    let sign_id_hex = hex::encode(sign_id_bytes);

    let mut round1_outputs = BTreeMap::new();
    let mut expected_pk_hex: Option<String> = None;

    for &party_idx in quorum_peers {
        let counterparties: Vec<u8> = quorum_peers
            .iter()
            .copied()
            .filter(|&p| p != party_idx)
            .collect();
        let session_key = format!("{base_session_id}:t{task_index}:p{party_idx}");
        let resp = transport
            .round1(
                party_idx,
                PeerRound1Request {
                    session_key,
                    sign_id_hex: sign_id_hex.clone(),
                    key_id: key_id.to_string(),
                    intent_digest: intent_digest.to_string(),
                    intent: intent.clone(),
                    policy_authorization: policy_authorization.clone(),
                    counterparties,
                    task_index,
                    total_tasks,
                },
            )
            .await?;

        if resp.party_index != party_idx {
            return Err("COORDINATOR_PEER_INDEX_MISMATCH".to_string());
        }
        if let Some(ref existing_pk) = expected_pk_hex {
            if existing_pk != &resp.derived_pk_hex {
                return Err("COORDINATOR_PEER_PUBKEY_DISAGREEMENT".to_string());
            }
        } else {
            expected_pk_hex = Some(resp.derived_pk_hex.clone());
        }
        round1_outputs.insert(party_idx, resp.transmit_1to2);
    }

    let pk_hex = expected_pk_hex.ok_or_else(|| "COORDINATOR_NO_PUBKEY".to_string())?;
    let pk_bytes = hex::decode(&pk_hex).map_err(|_| "COORDINATOR_PK_HEX_INVALID")?;
    let derived_pk = *k256::PublicKey::from_sec1_bytes(&pk_bytes)
        .map_err(|_| "COORDINATOR_PK_DECODE_FAILED")?
        .as_affine();

    let all_tx1: Vec<TransmitPhase1to2> = round1_outputs.into_values().flatten().collect();
    let mut all_tx2: Vec<TransmitPhase2to3<Secp256k1>> = Vec::new();

    for &party_idx in quorum_peers {
        let dest_msgs: Vec<TransmitPhase1to2> = all_tx1
            .iter()
            .filter(|m| m.parties.receiver.as_u8() == party_idx)
            .cloned()
            .collect();
        let session_key = format!("{base_session_id}:t{task_index}:p{party_idx}");
        let resp2 = transport
            .round2(
                party_idx,
                PeerRound2Request {
                    session_key,
                    received_1to2: dest_msgs,
                },
            )
            .await?;
        all_tx2.extend(resp2.transmit_2to3);
    }

    let mut broadcasts: Vec<Broadcast3to4<Secp256k1>> = Vec::with_capacity(quorum_peers.len());
    for &party_idx in quorum_peers {
        let dest_msgs: Vec<TransmitPhase2to3<Secp256k1>> = all_tx2
            .iter()
            .filter(|m| m.parties.receiver.as_u8() == party_idx)
            .cloned()
            .collect();
        let session_key = format!("{base_session_id}:t{task_index}:p{party_idx}");
        let resp3 = transport
            .round3(
                party_idx,
                PeerRound3Request {
                    session_key,
                    received_2to3: dest_msgs,
                },
            )
            .await?;
        broadcasts.push(resp3.broadcast_3to4);
    }

    let leader = quorum_peers[0];
    let leader_session = format!("{base_session_id}:t{task_index}:p{leader}");
    let resp4 = transport
        .round4(
            leader,
            PeerRound4Request {
                session_key: leader_session,
                broadcasts,
            },
        )
        .await?;

    let r_vec = hex::decode(&resp4.r_hex).map_err(|_| "COORDINATOR_R_HEX_INVALID")?;
    let s_vec = hex::decode(&resp4.s_hex).map_err(|_| "COORDINATOR_S_HEX_INVALID")?;
    if r_vec.len() != 32 || s_vec.len() != 32 {
        return Err("COORDINATOR_SIG_LEN_INVALID".to_string());
    }
    let mut r = [0u8; 32];
    let mut s = [0u8; 32];
    r.copy_from_slice(&r_vec);
    s.copy_from_slice(&s_vec);

    Ok((derived_pk, (r, s, resp4.recovery_id)))
}

/// Orchestrates GENUINE distributed 2-of-3 DKG across `share_count` live independent peers.
/// Coordinator NEVER receives any secret key share, fragment, OT seed, ZeroShare seed, or KEK!
pub async fn coordinate_distributed_dkg(
    transport: &Arc<dyn PeerTransport>,
    party_indices: &[u8],
    threshold: u8,
    key_id: &str,
) -> Result<DistributedCeremonyPublicResult, String> {
    let share_count = party_indices.len() as u8;
    if threshold < 2 || share_count < threshold {
        return Err("DKG_INVALID_PARAMS".to_string());
    }
    let ceremony_id = format!("dkg-{}", uuid::Uuid::new_v4());
    let mut sid_bytes = [0u8; 32];
    rand::rng().fill(&mut sid_bytes);
    let session_id_hex = hex::encode(sid_bytes);

    let mut all_p1_sealed: Vec<SealedPeerMessage> = Vec::new();
    for &idx in party_indices {
        let r = transport
            .dkg_phase1(
                idx,
                DkgPhase1Request {
                    ceremony_id: ceremony_id.clone(),
                    key_id: key_id.to_string(),
                    session_id_hex: session_id_hex.clone(),
                    threshold,
                    share_count,
                },
            )
            .await?;
        all_p1_sealed.extend(r.sealed_fragments);
    }

    let mut proofs = Vec::with_capacity(party_indices.len());
    let mut all_zero_2to4: Vec<SealedPeerMessage> = Vec::new();
    let mut bip_2to4: BTreeMap<u8, BroadcastDerivationPhase2to4> = BTreeMap::new();
    for &idx in party_indices {
        let dest_frags: Vec<SealedPeerMessage> = all_p1_sealed
            .iter()
            .filter(|m| m.receiver_party == idx)
            .cloned()
            .collect();
        let r = transport
            .dkg_phase2(
                idx,
                DkgPhase2Request {
                    ceremony_id: ceremony_id.clone(),
                    session_id_hex: session_id_hex.clone(),
                    sealed_fragments: dest_frags,
                },
            )
            .await?;
        proofs.push(r.proof_commitment);
        all_zero_2to4.extend(r.sealed_zero_2to4);
        bip_2to4.insert(idx, r.bip_broadcast_2to4);
    }

    let mut all_zero_3to4: Vec<SealedPeerMessage> = Vec::new();
    let mut all_mul_3to4: Vec<SealedPeerMessage> = Vec::new();
    let mut bip_3to4: BTreeMap<u8, BroadcastDerivationPhase3to4> = BTreeMap::new();
    for &idx in party_indices {
        let r = transport
            .dkg_phase3(
                idx,
                DkgPhase3Request {
                    ceremony_id: ceremony_id.clone(),
                },
            )
            .await?;
        all_zero_3to4.extend(r.sealed_zero_3to4);
        all_mul_3to4.extend(r.sealed_mul_3to4);
        bip_3to4.insert(idx, r.bip_broadcast_3to4);
    }

    let mut canonical_pub: Option<DistributedCeremonyPublicResult> = None;
    for &idx in party_indices {
        let res = transport
            .dkg_phase4(
                idx,
                DkgPhase4Request {
                    ceremony_id: ceremony_id.clone(),
                    proofs_commitments: proofs.clone(),
                    sealed_zero_2to4: all_zero_2to4
                        .iter()
                        .filter(|m| m.receiver_party == idx)
                        .cloned()
                        .collect(),
                    sealed_zero_3to4: all_zero_3to4
                        .iter()
                        .filter(|m| m.receiver_party == idx)
                        .cloned()
                        .collect(),
                    sealed_mul_3to4: all_mul_3to4
                        .iter()
                        .filter(|m| m.receiver_party == idx)
                        .cloned()
                        .collect(),
                    bip_2to4: bip_2to4.clone(),
                    bip_3to4: bip_3to4.clone(),
                },
            )
            .await?;
        if let Some(ref existing) = canonical_pub {
            if existing.pk_hex != res.pk_hex || existing.chain_code_hex != res.chain_code_hex {
                return Err("DKG_PEER_PUBLIC_KEY_DISAGREEMENT".to_string());
            }
        } else {
            canonical_pub = Some(res);
        }
    }

    canonical_pub.ok_or_else(|| "DKG_NO_RESULT".to_string())
}

/// Orchestrates GENUINE distributed `RefreshComplete` across all `party_indices`.
pub async fn coordinate_distributed_refresh(
    transport: &Arc<dyn PeerTransport>,
    party_indices: &[u8],
    key_id: &str,
) -> Result<DistributedCeremonyPublicResult, String> {
    let ceremony_id = format!("ref-{}", uuid::Uuid::new_v4());
    let mut sid_bytes = [0u8; 32];
    rand::rng().fill(&mut sid_bytes);
    let refresh_sid_hex = hex::encode(sid_bytes);

    let mut all_p1_sealed: Vec<SealedPeerMessage> = Vec::new();
    for &idx in party_indices {
        let r = transport
            .refresh_phase1(
                idx,
                RefreshPhase1Request {
                    ceremony_id: ceremony_id.clone(),
                    key_id: key_id.to_string(),
                    refresh_sid_hex: refresh_sid_hex.clone(),
                },
            )
            .await?;
        all_p1_sealed.extend(r.sealed_fragments);
    }

    let mut proofs = Vec::with_capacity(party_indices.len());
    let mut all_zero_2to4: Vec<SealedPeerMessage> = Vec::new();
    for &idx in party_indices {
        let r = transport
            .refresh_phase2(
                idx,
                RefreshPhase2Request {
                    ceremony_id: ceremony_id.clone(),
                    refresh_sid_hex: refresh_sid_hex.clone(),
                    sealed_fragments: all_p1_sealed
                        .iter()
                        .filter(|m| m.receiver_party == idx)
                        .cloned()
                        .collect(),
                },
            )
            .await?;
        proofs.push(r.proof_commitment);
        all_zero_2to4.extend(r.sealed_zero_2to4);
    }

    let mut all_zero_3to4: Vec<SealedPeerMessage> = Vec::new();
    let mut all_mul_3to4: Vec<SealedPeerMessage> = Vec::new();
    for &idx in party_indices {
        let r = transport
            .refresh_phase3(
                idx,
                RefreshPhase3Request {
                    ceremony_id: ceremony_id.clone(),
                },
            )
            .await?;
        all_zero_3to4.extend(r.sealed_zero_3to4);
        all_mul_3to4.extend(r.sealed_mul_3to4);
    }

    let mut canonical_pub: Option<DistributedCeremonyPublicResult> = None;
    let mut merged_shares = BTreeMap::new();
    for &idx in party_indices {
        let res = transport
            .refresh_phase4(
                idx,
                RefreshPhase4Request {
                    ceremony_id: ceremony_id.clone(),
                    proofs_commitments: proofs.clone(),
                    sealed_zero_2to4: all_zero_2to4
                        .iter()
                        .filter(|m| m.receiver_party == idx)
                        .cloned()
                        .collect(),
                    sealed_zero_3to4: all_zero_3to4
                        .iter()
                        .filter(|m| m.receiver_party == idx)
                        .cloned()
                        .collect(),
                    sealed_mul_3to4: all_mul_3to4
                        .iter()
                        .filter(|m| m.receiver_party == idx)
                        .cloned()
                        .collect(),
                },
            )
            .await?;
        let pi =
            dkls23_core::protocols::PartyIndex::new(res.party_index).map_err(|e| e.to_string())?;
        if let Some(vs) = res.public_package.verifying_share(pi) {
            merged_shares.insert(pi, *vs);
        }
        if let Some(ref existing) = canonical_pub {
            if existing.pk_hex != res.pk_hex {
                return Err("REFRESH_PEER_PUBLIC_KEY_DISAGREEMENT".to_string());
            }
        } else {
            canonical_pub = Some(res);
        }
    }

    let mut out = canonical_pub.ok_or_else(|| "REFRESH_NO_RESULT".to_string())?;
    let merged_params = dkls23_core::protocols::Parameters::new(
        out.public_package.threshold(),
        out.public_package.share_count(),
    )
    .map_err(|e| format!("REFRESH_PKG_PARAMS_INVALID:{e}"))?;
    out.public_package = dkls23_secp256k1::PublicKeyPackage::new(
        *out.public_package.verifying_key(),
        merged_shares,
        merged_params,
    );
    Ok(out)
}

/// Orchestrates GENUINE distributed lost-peer Repair (sealed E2E terms -> replacement target -> RefreshComplete).
pub async fn coordinate_distributed_repair(
    transport: &Arc<dyn PeerTransport>,
    all_party_indices: &[u8],
    helpers: &[u8],
    target_party: u8,
    key_id: &str,
    public_package: &dkls23_secp256k1::PublicKeyPackage,
) -> Result<DistributedCeremonyPublicResult, String> {
    if helpers.len() < usize::from(public_package.threshold()) || helpers.contains(&target_party) {
        return Err("REPAIR_INVALID_HELPERS".to_string());
    }
    let ceremony_id = format!("rep-{}", uuid::Uuid::new_v4());
    let mut rid = [0u8; 32];
    rand::rng().fill(&mut rid);
    let repair_id_hex = hex::encode(rid);

    let mut sealed_terms = Vec::with_capacity(helpers.len());
    for &h in helpers {
        let resp = transport
            .repair_term(
                h,
                RepairTermRequest {
                    ceremony_id: ceremony_id.clone(),
                    key_id: key_id.to_string(),
                    repair_id_hex: repair_id_hex.clone(),
                    helpers: helpers.to_vec(),
                    target_party,
                },
            )
            .await?;
        sealed_terms.push(resp.sealed_term);
    }

    let assembled = transport
        .repair_assemble(
            target_party,
            RepairAssembleRequest {
                ceremony_id: ceremony_id.clone(),
                key_id: key_id.to_string(),
                repair_id_hex,
                public_package: public_package.clone(),
                sealed_terms,
            },
        )
        .await?;

    if !assembled.assembled_hollow_share || assembled.party_index != target_party {
        return Err("REPAIR_ASSEMBLE_DID_NOT_COMPLETE".to_string());
    }

    coordinate_distributed_refresh(transport, all_party_indices, key_id).await
}

#[cfg(test)]
mod strict_mtls_identity_tests {
    use super::VerifiedClientCert;

    #[test]
    fn matching_dns_san_is_case_insensitive_and_normalizes_trailing_dot() {
        let cert = VerifiedClientCert {
            dns_sans: vec!["Gateway.Example.COM.".to_string()],
            ip_sans: vec![],
        };
        assert!(cert.matches_san("gateway.example.com"));
    }

    #[test]
    fn matching_ipv4_and_ipv6_sans_uses_ip_normalization() {
        let cert = VerifiedClientCert {
            dns_sans: vec![],
            ip_sans: vec!["192.0.2.10".to_string(), "2001:db8::1".to_string()],
        };
        assert!(cert.matches_san("192.0.2.10"));
        assert!(cert.matches_san("2001:0db8:0:0:0:0:0:1"));
    }

    #[test]
    fn common_name_only_identity_is_rejected() {
        let cert = VerifiedClientCert {
            dns_sans: vec![],
            ip_sans: vec![],
        };
        assert!(!cert.matches_san("gateway.example.com"));
    }

    #[test]
    fn mismatched_san_cannot_be_overridden_by_common_name() {
        let cert = VerifiedClientCert {
            dns_sans: vec!["other.example.com".to_string()],
            ip_sans: vec![],
        };
        assert!(!cert.matches_san("gateway.example.com"));
    }

    #[test]
    fn empty_expected_identity_is_rejected() {
        let cert = VerifiedClientCert {
            dns_sans: vec!["gateway.example.com".to_string()],
            ip_sans: vec![],
        };
        assert!(!cert.matches_san("  "));
    }
}

#[cfg(test)]
mod quarantine_ack_signature_tests {
    use super::{
        peer_quarantine_ack_signing_bytes, sign_peer_quarantine_ack, verify_peer_quarantine_ack,
        verify_peer_quarantine_ack_bound, PeerQuarantineAckPayload,
    };
    use ed25519_dalek::SigningKey;

    fn payload() -> PeerQuarantineAckPayload {
        PeerQuarantineAckPayload {
            protocol: "wayones-peer-quarantine-ack-v1".to_string(),
            incident_id: "incident-123".to_string(),
            key_id: "custody-key-1".to_string(),
            incident_digest: "ab".repeat(32),
            party_index: 2,
            locked: true,
            request_nonce: "nonce-from-request".to_string(),
            session_key: "incident-123".to_string(),
            issued_at: 1_798_500_000,
        }
    }

    #[test]
    fn signed_ack_round_trips_and_rejects_tampering() {
        let signer = SigningKey::from_bytes(&[7u8; 32]);
        let envelope = sign_peer_quarantine_ack(&signer, payload()).unwrap();
        assert!(verify_peer_quarantine_ack(
            &signer.verifying_key(),
            &envelope
        ));

        let mut tampered = envelope;
        tampered.payload.party_index = 3;
        assert!(!verify_peer_quarantine_ack(
            &signer.verifying_key(),
            &tampered
        ));
    }

    #[test]
    fn signing_bytes_are_deterministic_and_bind_nonce_and_timestamp() {
        let original = payload();
        let bytes = peer_quarantine_ack_signing_bytes(&original).unwrap();
        assert_eq!(bytes, peer_quarantine_ack_signing_bytes(&original).unwrap());

        let mut changed_nonce = original.clone();
        changed_nonce.request_nonce.push('x');
        assert_ne!(
            bytes,
            peer_quarantine_ack_signing_bytes(&changed_nonce).unwrap()
        );

        let mut changed_time = original;
        changed_time.issued_at += 1;
        assert_ne!(
            bytes,
            peer_quarantine_ack_signing_bytes(&changed_time).unwrap()
        );
    }

    #[test]
    fn bound_verification_rejects_stale_or_wrong_attempt_ack() {
        let signer = SigningKey::from_bytes(&[9u8; 32]);
        let expected = payload();
        let envelope = sign_peer_quarantine_ack(&signer, expected.clone()).unwrap();
        assert!(verify_peer_quarantine_ack_bound(
            &signer.verifying_key(),
            &envelope,
            &expected,
            1_798_500_010,
            30
        ));
        assert!(!verify_peer_quarantine_ack_bound(
            &signer.verifying_key(),
            &envelope,
            &expected,
            1_798_500_031,
            30
        ));

        let mut wrong_attempt = expected;
        wrong_attempt.request_nonce = "different-nonce".to_string();
        assert!(!verify_peer_quarantine_ack_bound(
            &signer.verifying_key(),
            &envelope,
            &wrong_attempt,
            1_798_500_010,
            30
        ));
    }

    #[test]
    fn unlocked_or_unknown_protocol_ack_is_rejected() {
        let mut invalid = payload();
        invalid.locked = false;
        assert!(peer_quarantine_ack_signing_bytes(&invalid).is_err());

        let mut invalid = payload();
        invalid.protocol = "wayones-peer-quarantine-ack-v2".to_string();
        assert!(peer_quarantine_ack_signing_bytes(&invalid).is_err());
    }

    #[test]
    fn ack_from_unpinned_peer_key_is_rejected() {
        let peer_signer = SigningKey::from_bytes(&[11u8; 32]);
        let different_peer = SigningKey::from_bytes(&[12u8; 32]);
        let envelope = sign_peer_quarantine_ack(&peer_signer, payload()).unwrap();
        assert!(!verify_peer_quarantine_ack(
            &different_peer.verifying_key(),
            &envelope
        ));
        assert!(verify_peer_quarantine_ack(
            &peer_signer.verifying_key(),
            &envelope
        ));
    }

    #[test]
    fn bound_verification_rejects_each_cross_incident_binding_mismatch() {
        let signer = SigningKey::from_bytes(&[13u8; 32]);
        let actual = payload();
        let envelope = sign_peer_quarantine_ack(&signer, actual.clone()).unwrap();

        let mut wrong_incident = actual.clone();
        wrong_incident.incident_id.push_str("-other");
        let mut wrong_key = actual.clone();
        wrong_key.key_id.push_str("-other");
        let mut wrong_digest = actual.clone();
        wrong_digest.incident_digest = "cd".repeat(32);
        let mut wrong_party = actual.clone();
        wrong_party.party_index = 3;
        let mut wrong_session = actual.clone();
        wrong_session.session_key.push_str("-other");
        let mut wrong_protocol = actual.clone();
        wrong_protocol.protocol = "wayones-peer-quarantine-ack-v2".to_string();
        let mut unlocked = actual.clone();
        unlocked.locked = false;

        for wrong in [
            wrong_incident,
            wrong_key,
            wrong_digest,
            wrong_party,
            wrong_session,
            wrong_protocol,
            unlocked,
        ] {
            assert!(
                !verify_peer_quarantine_ack_bound(
                    &signer.verifying_key(),
                    &envelope,
                    &wrong,
                    1_798_500_010,
                    30
                ),
                "mismatched ACK binding must be rejected"
            );
        }
    }

    #[test]
    fn published_node_interop_vector_matches_rust_encoding_and_signature() {
        let vector: serde_json::Value =
            serde_json::from_str(include_str!("../../tests/quarantine_ack_v1_vector.json"))
                .unwrap();
        let payload: PeerQuarantineAckPayload =
            serde_json::from_value(vector["payload"].clone()).unwrap();
        let expected_bytes = hex::decode(vector["canonicalBytesHex"].as_str().unwrap()).unwrap();
        let actual_bytes = peer_quarantine_ack_signing_bytes(&payload).unwrap();
        assert_eq!(actual_bytes, expected_bytes);
        assert_eq!(
            actual_bytes.len(),
            vector["byteLength"].as_u64().unwrap() as usize
        );

        let seed_bytes = hex::decode(vector["testOnlyPrivateSeedHex"].as_str().unwrap()).unwrap();
        let seed: [u8; 32] = seed_bytes.try_into().unwrap();
        let signer = SigningKey::from_bytes(&seed);
        assert_eq!(
            hex::encode(signer.verifying_key().to_bytes()),
            vector["publicKeyHex"].as_str().unwrap()
        );
        let envelope = sign_peer_quarantine_ack(&signer, payload).unwrap();
        assert_eq!(envelope.signature, vector["signatureHex"].as_str().unwrap());
    }
}
