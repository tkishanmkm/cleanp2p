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
use ed25519_dalek::{Signature as Ed25519Sig, Signer as _, SigningKey, VerifyingKey};
use hmac::{Hmac, KeyInit as HmacKeyInit, Mac};
use k256::{AffinePoint, Secp256k1};
use rand::RngExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use x509_parser::extensions::GeneralName;
use x509_parser::prelude::*;
use zeroize::{Zeroize, Zeroizing};

use self::peer_signing_receipt::{signing_result_hash, PeerSigningReceipt};
use crate::config::PeerEndpointConfig;
use crate::policy::{SignedPolicyAuthorization, SigningIntentContract};
use crate::share_store::{
    build_authenticated_public_package, AuthenticatedPublicPackage, PeerPackageAttestation,
};
use crate::signing_plan::SigningPlan;

type HmacSha256 = Hmac<Sha256>;

/// Strict upper bound on peer RPC JSON payloads (4 MiB accommodates DKLs23 DKG OT/ZK JSON envelopes while bounding DoS memory).
pub const MAX_PEER_MESSAGE_BYTES: usize = 4 * 1024 * 1024;

/// X.509 mTLS identity extracted from verified peer leaf certificate in TLS handshake.
#[derive(Debug, Clone)]
pub struct VerifiedClientCert {
    pub dns_sans: Vec<String>,
    pub ip_sans: Vec<String>,
    pub common_names: Vec<String>,
}

impl VerifiedClientCert {
    pub fn matches_san(&self, expected: &str) -> bool {
        let target = expected.trim().to_lowercase();
        // Authorization is SAN-only. The subject Common Name is deliberately
        // not a fallback: legacy CN matching can authorize certificates that
        // do not carry the configured DNS/IP identity in subjectAltName.
        self.dns_sans.iter().any(|d| d.to_lowercase() == target)
            || self.ip_sans.iter().any(|ip| ip.to_lowercase() == target)
    }
}

pub fn extract_verified_cert_sans(der_bytes: &[u8]) -> Result<VerifiedClientCert, String> {
    let (_, cert) = X509Certificate::from_der(der_bytes)
        .map_err(|_| "MTLS_LEAF_CERT_PARSE_FAILED".to_string())?;
    let mut dns_sans = Vec::new();
    let mut ip_sans = Vec::new();
    let mut common_names = Vec::new();

    for cn in cert.subject().iter_common_name() {
        if let Ok(s) = cn.as_str() {
            common_names.push(s.to_string());
        }
    }
    if let Ok(Some(san_ext)) = cert.subject_alternative_name() {
        for name in &san_ext.value.general_names {
            match name {
                GeneralName::DNSName(d) => dns_sans.push((*d).to_string()),
                GeneralName::IPAddress(ip) if ip.len() == 4 => {
                    ip_sans.push(format!("{}.{}.{}.{}", ip[0], ip[1], ip[2], ip[3]));
                }
                _ => {}
            }
        }
    }

    Ok(VerifiedClientCert {
        dns_sans,
        ip_sans,
        common_names,
    })
}

#[cfg(test)]
mod verified_client_cert_identity_tests {
    use super::VerifiedClientCert;

    #[test]
    fn certificate_authorization_requires_exact_san_and_never_falls_back_to_common_name() {
        let cn_only = VerifiedClientCert {
            dns_sans: vec![],
            ip_sans: vec![],
            common_names: vec!["gateway.custody.internal".into()],
        };
        assert!(!cn_only.matches_san("gateway.custody.internal"));
        let wrong_san_matching_cn = VerifiedClientCert {
            dns_sans: vec!["attacker.invalid".into()],
            ip_sans: vec![],
            common_names: vec!["gateway.custody.internal".into()],
        };
        assert!(!wrong_san_matching_cn.matches_san("gateway.custody.internal"));
        let exact_san = VerifiedClientCert {
            dns_sans: vec!["GATEWAY.CUSTODY.INTERNAL".into()],
            ip_sans: vec![],
            common_names: vec!["unrelated.invalid".into()],
        };
        assert!(exact_san.matches_san("gateway.custody.internal"));
    }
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

fn timestamp_within_peer_rpc_window(now_sec: i64, supplied_sec: i64) -> bool {
    now_sec.abs_diff(supplied_sec) <= 30
}

/// The timestamped, nonce-bound RPC authentication envelope.
///
/// Keeping the authenticated fields together prevents a caller from mixing a role, target,
/// nonce, or body belonging to a different signed request at the verification boundary.
pub struct PeerRpcAuthEnvelope<'a> {
    pub caller_role: &'a str,
    pub target_party: u8,
    pub ts_sec: i64,
    pub nonce: &'a str,
    pub session_key: &'a str,
    pub raw_body: &'a str,
    pub provided_sig_hex: &'a str,
    pub now_sec: i64,
}

pub fn verify_caller_rpc_ed25519(
    trusted_pubkey: &VerifyingKey,
    request: PeerRpcAuthEnvelope<'_>,
) -> bool {
    let PeerRpcAuthEnvelope {
        caller_role,
        target_party,
        ts_sec,
        nonce,
        session_key,
        raw_body,
        provided_sig_hex,
        now_sec,
    } = request;
    if !timestamp_within_peer_rpc_window(now_sec, ts_sec) {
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
pub struct PeerPreflightRequest {
    pub session_key: String,
    pub key_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerPreflightResponse {
    pub party_index: u8,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PeerSigningLeaseAuthorization {
    pub operation_row_id: String,
    pub operation_id: String,
    pub signing_session_id: String,
    pub lease_id: String,
    pub peer_id: u8,
    pub task_index: usize,
    pub policy_epoch: u64,
    pub intent_digest: String,
    pub expires_at: String,
}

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
    pub lease_authorization: Option<PeerSigningLeaseAuthorization>,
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
    pub lease_authorization: Option<PeerSigningLeaseAuthorization>,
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
    pub lease_authorization: Option<PeerSigningLeaseAuthorization>,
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
    pub lease_authorization: Option<PeerSigningLeaseAuthorization>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerRound4Response {
    pub party_index: u8,
    pub r_hex: String,
    pub s_hex: String,
    pub recovery_id: u8,
    #[serde(default)]
    pub peer_signing_receipt: Option<PeerSigningReceipt>,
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
    pub protocol: String,
    pub ceremony_id: String,
    pub session_id_hex: String,
    pub epoch: u64,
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
pub struct AttestPublicPackageRequest {
    pub ceremony_id: String,
    pub package: AuthenticatedPublicPackage,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttestPublicPackageResponse {
    pub party_index: u8,
    pub attestation: PeerPackageAttestation,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallPublicPackageRequest {
    pub ceremony_id: String,
    pub package: AuthenticatedPublicPackage,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallPublicPackageResponse {
    pub party_index: u8,
    pub key_id: String,
    pub epoch: u64,
    pub package_sha256: String,
    pub file_sha256: String,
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
    pub authenticated_public_package: AuthenticatedPublicPackage,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepairAssembleRequest {
    pub ceremony_id: String,
    pub key_id: String,
    pub repair_id_hex: String,
    pub public_package: dkls23_secp256k1::PublicKeyPackage,
    pub authenticated_public_package: AuthenticatedPublicPackage,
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

pub trait PeerTransport: Send + Sync {
    fn preflight<'a>(
        &'a self,
        party_index: u8,
        probe_id: String,
        key_id: String,
    ) -> BoxFuture<'a, Result<u8, String>>;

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

    fn attest_public_package<'a>(
        &'a self,
        party_index: u8,
        req: AttestPublicPackageRequest,
    ) -> BoxFuture<'a, Result<AttestPublicPackageResponse, String>>;

    fn install_public_package<'a>(
        &'a self,
        party_index: u8,
        req: InstallPublicPackageRequest,
    ) -> BoxFuture<'a, Result<InstallPublicPackageResponse, String>>;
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
    peer_verifying_keys: BTreeMap<u8, VerifyingKey>,
    gateway_signing_key: SigningKey,
    receipt_verifier: Option<receipt_verifier_client::ReceiptVerifierClient>,
}

impl HttpPeerTransport {
    pub fn new(
        peer_configs: &[PeerEndpointConfig],
        gateway_ed25519_seed_hex: &str,
        ca_cert_pem: Option<&[u8]>,
        client_identity_pem: Option<&[u8]>,
    ) -> Result<Self, String> {
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
        let gateway_signing_key = parse_ed25519_signing_key(gateway_ed25519_seed_hex)?;
        let receipt_verifier = receipt_verifier_client::ReceiptVerifierClient::from_env()?;

        let mut clients = BTreeMap::new();
        let mut peer_verifying_keys = BTreeMap::new();
        for p in peer_configs {
            let peer_vk = parse_ed25519_verifying_key(&p.ed25519_pubkey_hex)?;
            if peer_verifying_keys.insert(p.party_index, peer_vk).is_some() {
                return Err("CUSTODY_DUPLICATE_PEER_PARTY_INDEX".to_string());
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
            peer_verifying_keys,
            gateway_signing_key,
            receipt_verifier,
        })
    }

    async fn post_json<Req: Serialize, Resp: for<'de> Deserialize<'de>>(
        &self,
        party_index: u8,
        path: &str,
        session_key: &str,
        req: &Req,
    ) -> Result<Resp, String> {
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
            .map_err(|e| format!("PEER_{party_index}_HTTP_UNAVAILABLE:{e}"))?;

        let status = resp.status();
        let raw_resp = resp
            .bytes()
            .await
            .map_err(|e| format!("PEER_{party_index}_BODY_READ_FAILED:{e}"))?;
        if raw_resp.len() > MAX_PEER_MESSAGE_BYTES {
            return Err("PEER_RPC_RESPONSE_TOO_LARGE".to_string());
        }
        if !status.is_success() {
            let err_txt = String::from_utf8_lossy(&raw_resp);
            return Err(format!(
                "PEER_{party_index}_REJECTED_HTTP_{}:{}",
                status.as_u16(),
                err_txt.chars().take(160).collect::<String>()
            ));
        }
        serde_json::from_slice(&raw_resp)
            .map_err(|e| format!("PEER_{party_index}_RESPONSE_INVALID:{e}"))
    }
}

impl PeerTransport for HttpPeerTransport {
    fn preflight<'a>(
        &'a self,
        party_index: u8,
        probe_id: String,
        key_id: String,
    ) -> BoxFuture<'a, Result<u8, String>> {
        Box::pin(async move {
            let response: PeerPreflightResponse = self
                .post_json(
                    party_index,
                    "/peer/preflight",
                    &probe_id,
                    &PeerPreflightRequest {
                        session_key: probe_id.clone(),
                        key_id,
                    },
                )
                .await?;
            if response.party_index != party_index || response.status != "ready" {
                return Err(format!(
                    "PEER_{party_index}_PREFLIGHT_IDENTITY_OR_STATUS_INVALID"
                ));
            }
            Ok(response.party_index)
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
            let session_key = req.session_key.clone();
            let response: PeerRound4Response = self
                .post_json(party_index, "/peer/sign/round4", &session_key, &req)
                .await?;
            if response.party_index != party_index {
                return Err("CUSTODY_PEER_SIGNING_RECEIPT_PEER_MISMATCH".to_string());
            }
            if let Some(lease) = req.lease_authorization.as_ref() {
                let receipt = response
                    .peer_signing_receipt
                    .as_ref()
                    .ok_or_else(|| "CUSTODY_PEER_SIGNING_RECEIPT_MISSING".to_string())?;
                let trusted_key = self.peer_verifying_keys.get(&party_index).ok_or_else(|| {
                    "CUSTODY_PEER_SIGNING_RECEIPT_TRUSTED_KEY_MISSING".to_string()
                })?;
                receipt.verify(party_index, trusted_key)?;
                let expected_hash =
                    signing_result_hash(&response.r_hex, &response.s_hex, response.recovery_id)?;
                let payload = &receipt.payload;
                if payload.lease_id != lease.lease_id
                    || payload.peer_id != lease.peer_id
                    || payload.policy_epoch != lease.policy_epoch
                    || payload.session_key != session_key
                    || payload.operation_id != lease.operation_id
                    || payload.intent_digest != lease.intent_digest
                    || usize::from(payload.task_index) != lease.task_index
                    || payload.result_hash != expected_hash
                {
                    return Err("CUSTODY_PEER_SIGNING_RECEIPT_BINDING_MISMATCH".to_string());
                }
                let verifier = self
                    .receipt_verifier
                    .as_ref()
                    .ok_or_else(|| "CUSTODY_RECEIPT_VERIFIER_NOT_CONFIGURED".to_string())?;
                verifier
                    .persist(
                        receipt,
                        &response.r_hex,
                        &response.s_hex,
                        response.recovery_id,
                        &lease.lease_id,
                        party_index,
                    )
                    .await?;
            } else if response.peer_signing_receipt.is_some() {
                return Err("CUSTODY_PEER_SIGNING_RECEIPT_UNEXPECTED_WITHOUT_LEASE".to_string());
            }
            Ok(response)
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

    fn attest_public_package<'a>(
        &'a self,
        party_index: u8,
        req: AttestPublicPackageRequest,
    ) -> BoxFuture<'a, Result<AttestPublicPackageResponse, String>> {
        Box::pin(async move {
            let sk = req.ceremony_id.clone();
            self.post_json(party_index, "/peer/public-package/attest", &sk, &req)
                .await
        })
    }

    fn install_public_package<'a>(
        &'a self,
        party_index: u8,
        req: InstallPublicPackageRequest,
    ) -> BoxFuture<'a, Result<InstallPublicPackageResponse, String>> {
        Box::pin(async move {
            let sk = req.ceremony_id.clone();
            self.post_json(party_index, "/peer/public-package/install", &sk, &req)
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
    coordinate_distributed_signature_inner(
        transport,
        quorum_peers,
        key_id,
        intent_digest,
        intent,
        policy_authorization,
        task_index,
        total_tasks,
        base_session_id,
        None,
    )
    .await
}

/// Production coordinator path: every selected peer receives its exact DB-issued
/// lease in all four MPC rounds. The legacy wrapper above is retained for isolated
/// protocol tests and must not be used by the production signing route.
#[allow(clippy::too_many_arguments)]
pub async fn coordinate_distributed_signature_with_plan(
    transport: &Arc<dyn PeerTransport>,
    quorum_peers: &[u8],
    key_id: &str,
    intent_digest: &str,
    intent: &SigningIntentContract,
    policy_authorization: &SignedPolicyAuthorization,
    task_index: usize,
    total_tasks: usize,
    base_session_id: &str,
    signing_plan: &SigningPlan,
) -> Result<(AffinePoint, ([u8; 32], [u8; 32], u8)), String> {
    coordinate_distributed_signature_inner(
        transport,
        quorum_peers,
        key_id,
        intent_digest,
        intent,
        policy_authorization,
        task_index,
        total_tasks,
        base_session_id,
        Some(signing_plan),
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn coordinate_distributed_signature_inner(
    transport: &Arc<dyn PeerTransport>,
    quorum_peers: &[u8],
    key_id: &str,
    intent_digest: &str,
    intent: &SigningIntentContract,
    policy_authorization: &SignedPolicyAuthorization,
    task_index: usize,
    total_tasks: usize,
    base_session_id: &str,
    signing_plan: Option<&SigningPlan>,
) -> Result<(AffinePoint, ([u8; 32], [u8; 32], u8)), String> {
    if quorum_peers.len() < 2 {
        return Err("COORDINATOR_QUORUM_BELOW_THRESHOLD".to_string());
    }

    let mut candidates = Vec::with_capacity(quorum_peers.len());
    for &party_index in quorum_peers {
        if party_index == 0 || candidates.contains(&party_index) {
            return Err("COORDINATOR_INVALID_OR_DUPLICATE_PEER_INDEX".to_string());
        }
        candidates.push(party_index);
    }

    if let Some(plan) = signing_plan {
        if plan.peer_ids != quorum_peers
            || usize::from(plan.expected_task_count) != total_tasks
            || task_index >= total_tasks
            || !plan.intent_digest.eq_ignore_ascii_case(intent_digest)
            || plan.key_id != key_id
            || plan.signing_session_id.to_string() != base_session_id
        {
            return Err("COORDINATOR_SIGNING_PLAN_BINDING_MISMATCH".to_string());
        }
    }

    // Preflight every candidate before any peer can reserve an attestation task or
    // generate an MPC nonce. Only a quorum that answered with its own identity is used.
    let mut selected_peers = Vec::with_capacity(2);
    for party_index in candidates {
        let probe_id = format!("preflight-{}-{}", uuid::Uuid::new_v4(), party_index);
        if let Ok(responding_party) = transport
            .preflight(party_index, probe_id, key_id.to_string())
            .await
        {
            if responding_party != party_index {
                return Err("COORDINATOR_PREFLIGHT_PEER_INDEX_MISMATCH".to_string());
            }
            selected_peers.push(party_index);
            if selected_peers.len() == 2 {
                break;
            }
        }
    }
    if selected_peers.len() < 2 {
        return Err("COORDINATOR_NO_AVAILABLE_SIGNING_QUORUM".to_string());
    }
    if signing_plan.is_some() && selected_peers.as_slice() != quorum_peers {
        return Err("COORDINATOR_SIGNING_PLAN_QUORUM_UNAVAILABLE".to_string());
    }

    // Resolve every lease before the first signing round. The map is immutable
    // for this task, so round retries cannot silently change peer/task authority.
    let mut lease_authorizations = BTreeMap::new();
    if let Some(plan) = signing_plan {
        for &party_idx in &selected_peers {
            let authorization = plan.peer_authorization(party_idx, task_index)?;
            if authorization.peer_id != party_idx || authorization.task_index != task_index {
                return Err("COORDINATOR_SIGNING_PLAN_ASSIGNMENT_MISMATCH".to_string());
            }
            lease_authorizations.insert(party_idx, authorization);
        }
    }

    let mut sign_id_bytes = [0u8; 32];
    rand::rng().fill(&mut sign_id_bytes);
    let sign_id_hex = hex::encode(sign_id_bytes);

    let mut round1_outputs = BTreeMap::new();
    let mut expected_pk_hex: Option<String> = None;

    for &party_idx in &selected_peers {
        let counterparties: Vec<u8> = selected_peers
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
                    lease_authorization: lease_authorizations.get(&party_idx).cloned(),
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

    for &party_idx in &selected_peers {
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
                    lease_authorization: lease_authorizations.get(&party_idx).cloned(),
                },
            )
            .await?;
        all_tx2.extend(resp2.transmit_2to3);
    }

    let mut broadcasts: Vec<Broadcast3to4<Secp256k1>> = Vec::with_capacity(quorum_peers.len());
    for &party_idx in &selected_peers {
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
                    lease_authorization: lease_authorizations.get(&party_idx).cloned(),
                },
            )
            .await?;
        broadcasts.push(resp3.broadcast_3to4);
    }

    // Every selected signer must independently complete phase 4. A single leader
    // response proves only one peer reached the final signing phase and cannot
    // support a 2-of-3 receipt quorum. Both peers receive the same broadcasts and
    // must independently derive the exact same final ECDSA signature.
    let mut final_signature: Option<(String, String, u8)> = None;
    for &party_idx in &selected_peers {
        let session_key = format!("{base_session_id}:t{task_index}:p{party_idx}");
        let resp4 = transport
            .round4(
                party_idx,
                PeerRound4Request {
                    session_key,
                    broadcasts: broadcasts.clone(),
                    lease_authorization: lease_authorizations.get(&party_idx).cloned(),
                },
            )
            .await?;
        accumulate_round4_signature(&mut final_signature, party_idx, resp4)?;
    }

    let (r_hex, s_hex, recovery_id) =
        final_signature.ok_or_else(|| "COORDINATOR_FINAL_SIGNATURE_MISSING".to_string())?;
    let r_vec = hex::decode(r_hex).map_err(|_| "COORDINATOR_R_HEX_INVALID")?;
    let s_vec = hex::decode(s_hex).map_err(|_| "COORDINATOR_S_HEX_INVALID")?;
    let mut r = [0u8; 32];
    let mut s = [0u8; 32];
    r.copy_from_slice(&r_vec);
    s.copy_from_slice(&s_vec);

    Ok((derived_pk, (r, s, recovery_id)))
}

fn accumulate_round4_signature(
    final_signature: &mut Option<(String, String, u8)>,
    expected_party_index: u8,
    response: PeerRound4Response,
) -> Result<(), String> {
    if response.party_index != expected_party_index {
        return Err("COORDINATOR_ROUND4_PEER_INDEX_MISMATCH".to_string());
    }
    let r_vec = hex::decode(&response.r_hex).map_err(|_| "COORDINATOR_R_HEX_INVALID")?;
    let s_vec = hex::decode(&response.s_hex).map_err(|_| "COORDINATOR_S_HEX_INVALID")?;
    if r_vec.len() != 32 || s_vec.len() != 32 {
        return Err("COORDINATOR_SIG_LEN_INVALID".to_string());
    }
    let candidate = (hex::encode(r_vec), hex::encode(s_vec), response.recovery_id);
    if let Some(expected) = final_signature.as_ref() {
        if expected != &candidate {
            return Err("COORDINATOR_PEER_FINAL_SIGNATURE_DISAGREEMENT".to_string());
        }
    } else {
        *final_signature = Some(candidate);
    }
    Ok(())
}

async fn attest_and_install_public_package(
    transport: &Arc<dyn PeerTransport>,
    party_indices: &[u8],
    ceremony_id: &str,
    mut auth_pkg: AuthenticatedPublicPackage,
) -> Result<AuthenticatedPublicPackage, String> {
    let mut attestations = Vec::with_capacity(party_indices.len());
    for &idx in party_indices {
        let resp = transport
            .attest_public_package(
                idx,
                AttestPublicPackageRequest {
                    ceremony_id: format!("{ceremony_id}:attest:{idx}"),
                    package: auth_pkg.clone(),
                },
            )
            .await?;
        if resp.party_index != idx || resp.attestation.party_index != idx {
            return Err("PUBLIC_PACKAGE_ATTEST_PARTY_MISMATCH".to_string());
        }
        attestations.push(resp.attestation);
    }
    auth_pkg.peer_attestations = attestations;
    for &idx in party_indices {
        let resp = transport
            .install_public_package(
                idx,
                InstallPublicPackageRequest {
                    ceremony_id: format!("{ceremony_id}:install:{idx}"),
                    package: auth_pkg.clone(),
                },
            )
            .await?;
        if resp.party_index != idx || resp.package_sha256 != auth_pkg.package_sha256 {
            return Err("PUBLIC_PACKAGE_INSTALL_RECEIPT_MISMATCH".to_string());
        }
    }
    Ok(auth_pkg)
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
    let mut canonical_pkg_bytes: Option<Vec<u8>> = None;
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
        let pkg_bytes = postcard::to_allocvec(&res.public_package)
            .map_err(|e| format!("DKG_PKG_ENCODE_FAILED:{e}"))?;
        if let Some(ref existing) = canonical_pub {
            if existing.pk_hex != res.pk_hex
                || existing.chain_code_hex != res.chain_code_hex
                || existing.session_id_hex != res.session_id_hex
                || canonical_pkg_bytes.as_ref() != Some(&pkg_bytes)
            {
                return Err("DKG_PEER_PUBLIC_KEY_DISAGREEMENT".to_string());
            }
        } else {
            canonical_pkg_bytes = Some(pkg_bytes);
            canonical_pub = Some(res);
        }
    }

    let out = canonical_pub.ok_or_else(|| "DKG_NO_RESULT".to_string())?;
    let auth_pkg = build_authenticated_public_package(
        "dkg",
        &ceremony_id,
        &out.session_id_hex,
        key_id,
        0,
        &out.pk_hex,
        &out.chain_code_hex,
        &out.account_xpub,
        &out.account_zpub,
        &out.root_eth_address,
        &out.root_tron_address,
        &out.root_btc_address,
        out.public_package.clone(),
    )?;
    attest_and_install_public_package(transport, party_indices, &ceremony_id, auth_pkg).await?;
    Ok(out)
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
    let mut max_epoch = 1u64;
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
        max_epoch = max_epoch.max(res.epoch);
        if let Some(ref existing) = canonical_pub {
            if existing.pk_hex != res.pk_hex
                || existing.chain_code_hex != res.chain_code_hex
                || existing.session_id_hex != res.session_id_hex
            {
                return Err("REFRESH_PEER_PUBLIC_KEY_DISAGREEMENT".to_string());
            }
        } else {
            canonical_pub = Some(res);
        }
    }

    let mut out = canonical_pub.ok_or_else(|| "REFRESH_NO_RESULT".to_string())?;
    out.epoch = max_epoch;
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
    let auth_pkg = build_authenticated_public_package(
        "refresh",
        &ceremony_id,
        &out.session_id_hex,
        key_id,
        out.epoch,
        &out.pk_hex,
        &out.chain_code_hex,
        &out.account_xpub,
        &out.account_zpub,
        &out.root_eth_address,
        &out.root_tron_address,
        &out.root_btc_address,
        out.public_package.clone(),
    )?;
    attest_and_install_public_package(transport, party_indices, &ceremony_id, auth_pkg).await?;
    Ok(out)
}

/// Validate the complete participant set before contacting any peer. A duplicated helper
/// would otherwise count the same share multiple times toward the repair threshold.
fn validate_repair_participants(
    all_party_indices: &[u8],
    helpers: &[u8],
    target_party: u8,
    threshold: u8,
    share_count: u8,
) -> Result<(), String> {
    if all_party_indices.len() != usize::from(share_count) || helpers.len() < usize::from(threshold)
    {
        return Err("REPAIR_INVALID_PARTICIPANT_COUNT".to_string());
    }
    let mut all = BTreeMap::new();
    for &party in all_party_indices {
        let index = dkls23_core::protocols::PartyIndex::new(party)
            .map_err(|_| "REPAIR_INVALID_PARTY_INDEX".to_string())?;
        if all.insert(index.as_u8(), ()).is_some() {
            return Err("REPAIR_DUPLICATE_PARTY_INDEX".to_string());
        }
    }
    if !all.contains_key(&target_party) {
        return Err("REPAIR_TARGET_NOT_IN_PARTY_SET".to_string());
    }
    let mut seen_helpers = BTreeMap::new();
    for &helper in helpers {
        dkls23_core::protocols::PartyIndex::new(helper)
            .map_err(|_| "REPAIR_INVALID_HELPER_INDEX".to_string())?;
        if helper == target_party || !all.contains_key(&helper) {
            return Err("REPAIR_HELPER_NOT_ELIGIBLE".to_string());
        }
        if seen_helpers.insert(helper, ()).is_some() {
            return Err("REPAIR_DUPLICATE_HELPER".to_string());
        }
    }
    Ok(())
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
    validate_repair_participants(
        all_party_indices,
        helpers,
        target_party,
        public_package.threshold(),
        public_package.share_count(),
    )?;
    let ceremony_id = format!("rep-{}", uuid::Uuid::new_v4());
    let mut rid = [0u8; 32];
    rand::rng().fill(&mut rid);
    let repair_id_hex = hex::encode(rid);

    let requested_package_bytes = postcard::to_allocvec(public_package)
        .map_err(|e| format!("REPAIR_PUBLIC_PACKAGE_ENCODE_FAILED:{e}"))?;
    let mut sealed_terms = Vec::with_capacity(helpers.len());
    let mut authenticated_public_package: Option<AuthenticatedPublicPackage> = None;
    let mut authenticated_package_bytes: Option<Vec<u8>> = None;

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
        if resp.party_index != h || resp.authenticated_public_package.key_id != key_id.trim() {
            return Err("REPAIR_HELPER_PUBLIC_PACKAGE_IDENTITY_MISMATCH".to_string());
        }

        let helper_dkls_package_bytes =
            postcard::to_allocvec(&resp.authenticated_public_package.public_package)
                .map_err(|e| format!("REPAIR_HELPER_PUBLIC_PACKAGE_ENCODE_FAILED:{e}"))?;
        if helper_dkls_package_bytes != requested_package_bytes {
            return Err("REPAIR_HELPER_PUBLIC_PACKAGE_MISMATCH".to_string());
        }

        // Both independent helpers must provide the exact same already-attested
        // canonical package. The replacement validates all three Ed25519 signatures
        // again before storing it; this equality check prevents helper disagreement
        // or a substituted package from reaching repair_assemble.
        let serialized_authenticated_package =
            serde_json::to_vec(&resp.authenticated_public_package)
                .map_err(|e| format!("REPAIR_AUTHENTICATED_PACKAGE_ENCODE_FAILED:{e}"))?;
        if let Some(previous) = authenticated_package_bytes.as_ref() {
            if previous != &serialized_authenticated_package {
                return Err("REPAIR_HELPER_AUTHENTICATED_PACKAGE_DISAGREEMENT".to_string());
            }
        } else {
            authenticated_package_bytes = Some(serialized_authenticated_package);
            authenticated_public_package = Some(resp.authenticated_public_package.clone());
        }

        sealed_terms.push(resp.sealed_term);
    }

    let authenticated_public_package = authenticated_public_package
        .ok_or_else(|| "REPAIR_AUTHENTICATED_PUBLIC_PACKAGE_MISSING".to_string())?;

    let assembled = transport
        .repair_assemble(
            target_party,
            RepairAssembleRequest {
                ceremony_id: ceremony_id.clone(),
                key_id: key_id.to_string(),
                repair_id_hex,
                public_package: public_package.clone(),
                authenticated_public_package,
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
mod peer_rpc_timestamp_tests {
    use super::{
        accumulate_round4_signature, sign_caller_rpc_ed25519, timestamp_within_peer_rpc_window,
        validate_repair_participants, verify_caller_rpc_ed25519, PeerRound4Response,
        PeerRpcAuthEnvelope,
    };
    use ed25519_dalek::SigningKey;

    #[test]
    fn peer_rpc_signature_authenticates_entire_raw_body_including_lease_context() {
        let signing_key = SigningKey::from_bytes(&[0x42; 32]);
        let verifying_key = signing_key.verifying_key();
        let body = r#"{"sessionKey":"session-a","leaseAuthorization":{"leaseId":"lease-a","peerId":2,"taskIndex":0}}"#;
        let signature = sign_caller_rpc_ed25519(
            &signing_key,
            "gateway",
            2,
            1_800_000_000,
            "nonce-a",
            "session-a",
            body,
        );
        let verify = |raw_body: &str| {
            verify_caller_rpc_ed25519(
                &verifying_key,
                PeerRpcAuthEnvelope {
                    caller_role: "gateway",
                    target_party: 2,
                    ts_sec: 1_800_000_000,
                    nonce: "nonce-a",
                    session_key: "session-a",
                    raw_body,
                    provided_sig_hex: &signature,
                    now_sec: 1_800_000_000,
                },
            )
        };
        assert!(verify(body), "the exact signed body must verify");
        let tampered_lease = body.replace("lease-a", "lease-b");
        assert!(
            !verify(&tampered_lease),
            "lease ID mutation must invalidate signature"
        );
        let tampered_peer = body.replace("peerId\":2", "peerId\":3");
        assert!(
            !verify(&tampered_peer),
            "peer identity mutation must invalidate signature"
        );
        let tampered_task = body.replace("taskIndex\":0", "taskIndex\":1");
        assert!(
            !verify(&tampered_task),
            "task index mutation must invalidate signature"
        );
    }

    #[test]
    fn peer_rpc_timestamp_guard_handles_i64_extremes() {
        assert!(timestamp_within_peer_rpc_window(
            1_800_000_000,
            1_800_000_030
        ));
        assert!(!timestamp_within_peer_rpc_window(
            1_800_000_000,
            1_800_000_031
        ));
        assert!(!timestamp_within_peer_rpc_window(1_800_000_000, i64::MIN));
        assert!(!timestamp_within_peer_rpc_window(1_800_000_000, i64::MAX));
        assert!(timestamp_within_peer_rpc_window(i64::MIN, i64::MIN));
        assert!(timestamp_within_peer_rpc_window(i64::MAX, i64::MAX));
    }

    fn round4_response(
        party_index: u8,
        r_byte: u8,
        s_byte: u8,
        recovery_id: u8,
    ) -> PeerRound4Response {
        PeerRound4Response {
            party_index,
            r_hex: hex::encode([r_byte; 32]),
            s_hex: hex::encode([s_byte; 32]),
            recovery_id,
            peer_signing_receipt: None,
        }
    }

    #[test]
    fn round4_quorum_requires_expected_peer_and_identical_signature_tuple() {
        let mut signature = None;
        assert!(
            accumulate_round4_signature(&mut signature, 1, round4_response(1, 0x11, 0x22, 0),)
                .is_ok()
        );
        assert!(
            accumulate_round4_signature(&mut signature, 2, round4_response(2, 0x11, 0x22, 0),)
                .is_ok()
        );
        assert_eq!(
            signature,
            Some((hex::encode([0x11; 32]), hex::encode([0x22; 32]), 0))
        );

        let mut mismatch = None;
        assert_eq!(
            accumulate_round4_signature(&mut mismatch, 1, round4_response(2, 0x11, 0x22, 0))
                .unwrap_err(),
            "COORDINATOR_ROUND4_PEER_INDEX_MISMATCH"
        );

        for (r, s, recovery_id) in [(0x33, 0x22, 0), (0x11, 0x44, 0), (0x11, 0x22, 1)] {
            let mut quorum = None;
            accumulate_round4_signature(&mut quorum, 1, round4_response(1, 0x11, 0x22, 0)).unwrap();
            assert_eq!(
                accumulate_round4_signature(&mut quorum, 2, round4_response(2, r, s, recovery_id))
                    .unwrap_err(),
                "COORDINATOR_PEER_FINAL_SIGNATURE_DISAGREEMENT"
            );
        }
    }

    #[test]
    fn round4_quorum_rejects_malformed_or_non_32_byte_scalars() {
        let mut signature = None;
        let mut malformed = round4_response(1, 0x11, 0x22, 0);
        malformed.r_hex = "not-hex".to_string();
        assert_eq!(
            accumulate_round4_signature(&mut signature, 1, malformed).unwrap_err(),
            "COORDINATOR_R_HEX_INVALID"
        );
        let mut wrong_length = round4_response(1, 0x11, 0x22, 0);
        wrong_length.s_hex = "01".to_string();
        assert_eq!(
            accumulate_round4_signature(&mut signature, 1, wrong_length).unwrap_err(),
            "COORDINATOR_SIG_LEN_INVALID"
        );
    }

    #[test]
    fn repair_participants_reject_duplicate_helpers_and_invalid_sets() {
        let valid = validate_repair_participants(&[1, 2, 3], &[1, 3], 2, 2, 3);
        assert!(valid.is_ok());
        assert_eq!(
            validate_repair_participants(&[1, 2, 3], &[1, 1], 2, 2, 3).unwrap_err(),
            "REPAIR_DUPLICATE_HELPER"
        );
        assert_eq!(
            validate_repair_participants(&[1, 2, 3], &[1, 3], 4, 2, 3).unwrap_err(),
            "REPAIR_TARGET_NOT_IN_PARTY_SET"
        );
        assert_eq!(
            validate_repair_participants(&[1, 2, 3], &[1, 4], 2, 2, 3).unwrap_err(),
            "REPAIR_HELPER_NOT_ELIGIBLE"
        );
        assert_eq!(
            validate_repair_participants(&[1, 2, 3], &[1, 3], 2, 2, 4).unwrap_err(),
            "REPAIR_INVALID_PARTICIPANT_COUNT"
        );
        assert_eq!(
            validate_repair_participants(&[1, 2, 3], &[1], 2, 2, 3).unwrap_err(),
            "REPAIR_INVALID_PARTICIPANT_COUNT"
        );
    }
}

pub mod dkg_relay;

pub mod cloudflare_dkg_relay;

pub use cloudflare_dkg_relay::{CloudflareDkgRelayTransport, CloudflareWorkerEndpoint};

pub mod cloudflare_dkg_share;
pub use cloudflare_dkg_share::CloudflareDkgShareFetchClient;

/// Operation-bound peer signing receipts (separate from DKG relay acknowledgements).
pub mod peer_signing_receipt;
pub mod receipt_verifier_client;
