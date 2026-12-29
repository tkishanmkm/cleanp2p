//! Server-side contract for an authenticated share-DEK broker.
//!
//! This module provides policy and orchestration only. Production must supply a
//! non-exportable KMS/HSM unwrap implementation, a protected response signer, and
//! a durable atomic nonce store. No software-key or in-memory production fallback
//! is provided here.

use std::collections::{BTreeMap, BTreeSet};
use std::future::Future;
use std::pin::Pin;
use std::time::{SystemTime, UNIX_EPOCH};

use ed25519_dalek::VerifyingKey;
use subtle::ConstantTimeEq;

use super::{
    AuthenticatedShareKekResponse, ShareKek, ShareKekPurpose, ShareKekRequest, ShareKekResponse,
};

const MAX_BROKER_CLOCK_SKEW_SECS: u64 = 60;

pub type BrokerFuture<'a, T> = Pin<Box<dyn Future<Output = Result<T, String>> + Send + 'a>>;

/// SHA-256 fingerprint of the verified TLS client leaf certificate.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct VerifiedPeerCertificate {
    pub sha256_fingerprint: [u8; 32],
}

/// Immutable peer-index to mTLS certificate allowlist.
/// All three peers must be present and have distinct certificate fingerprints.
pub struct PeerCertificateRoster {
    fingerprints: BTreeMap<u8, [u8; 32]>,
}

impl PeerCertificateRoster {
    pub fn new(fingerprints: BTreeMap<u8, [u8; 32]>) -> Result<Self, String> {
        if fingerprints.len() != 3 || !(1..=3).all(|peer| fingerprints.contains_key(&peer)) {
            return Err("CUSTODY_BROKER_PEER_ROSTER_INCOMPLETE".to_string());
        }
        if fingerprints
            .values()
            .any(|fingerprint| fingerprint.iter().all(|b| *b == 0))
        {
            return Err("CUSTODY_BROKER_EMPTY_CERTIFICATE_FINGERPRINT".to_string());
        }
        let distinct: BTreeSet<[u8; 32]> = fingerprints.values().copied().collect();
        if distinct.len() != fingerprints.len() {
            return Err("CUSTODY_BROKER_DUPLICATE_PEER_CERTIFICATE".to_string());
        }
        Ok(Self { fingerprints })
    }

    pub fn authorize(
        &self,
        peer_index: u8,
        certificate: &VerifiedPeerCertificate,
    ) -> Result<(), String> {
        let expected = self
            .fingerprints
            .get(&peer_index)
            .ok_or_else(|| "CUSTODY_BROKER_UNKNOWN_PEER".to_string())?;
        if !bool::from(expected.ct_eq(&certificate.sha256_fingerprint)) {
            return Err("CUSTODY_BROKER_PEER_CERTIFICATE_MISMATCH".to_string());
        }
        Ok(())
    }
}

/// Must unwrap only the peer/key/purpose-bound envelope using a non-exportable
/// KEK held by a managed KMS or hardware HSM. Never implement this with env vars,
/// local files, software master keys, or general-purpose secret stores.
pub trait NonExportableShareKekBackend: Send + Sync {
    fn unwrap_share_kek<'a>(&'a self, request: ShareKekRequest) -> BrokerFuture<'a, ShareKek>;
}

/// Production implementations must use a separately provisioned protected
/// signing key; callers must not be able to export that key.
pub trait ProtectedProviderResponseSigner: Send + Sync {
    /// Stable, non-secret identifier for the protected signing key version.
    /// Production callers must pin this identifier alongside the public key used
    /// by peers. It must not be derived from caller-controlled request data.
    fn key_id(&self) -> &str;
    /// Public Ed25519 verification key corresponding to the protected signing key.
    fn verifying_key_bytes(&self) -> [u8; 32];
    /// Signs through a non-exportable KMS/HSM handle; never returns private key bytes.
    fn sign_response(&self, payload: &[u8]) -> Result<[u8; 64], String>;
}

/// Stable broker signing identity pinned by signer peers. Both the key version
/// and its Ed25519 public key are checked before a nonce is consumed or a DEK
/// unwrap is attempted.
pub struct PinnedProviderSignerIdentity {
    key_id: String,
    verifying_key: [u8; 32],
}

impl PinnedProviderSignerIdentity {
    pub fn new(key_id: impl Into<String>, verifying_key: [u8; 32]) -> Result<Self, String> {
        let key_id = key_id.into();
        if key_id.is_empty() || key_id.len() > 128 || key_id.chars().any(char::is_control) {
            return Err("CUSTODY_BROKER_RESPONSE_SIGNER_PIN_INVALID".to_string());
        }
        VerifyingKey::from_bytes(&verifying_key)
            .map_err(|_| "CUSTODY_BROKER_RESPONSE_SIGNER_PUBLIC_KEY_INVALID".to_string())?;
        Ok(Self {
            key_id,
            verifying_key,
        })
    }

    fn authorize(&self, signer: &dyn ProtectedProviderResponseSigner) -> Result<(), String> {
        if signer.key_id() != self.key_id
            || !bool::from(self.verifying_key.ct_eq(&signer.verifying_key_bytes()))
        {
            return Err("CUSTODY_BROKER_RESPONSE_SIGNER_IDENTITY_MISMATCH".to_string());
        }
        Ok(())
    }
}

/// Atomic, durable replay store. claim must return true exactly once for a
/// (peer_index, nonce) pair and persist the claim before returning true.
pub trait DurableProviderNonceStore: Send + Sync {
    fn claim(&self, peer_index: u8, nonce: &[u8; 32], expires_at_unix: u64)
        -> Result<bool, String>;
}

/// Authorizes the verified mTLS identity, consumes the request nonce, obtains
/// the peer-scoped DEK from the non-exportable backend, and signs the response.
/// Any failed dependency aborts the request; no key is returned on partial failure.
#[allow(clippy::too_many_arguments)]
pub async fn issue_authenticated_share_kek(
    roster: &PeerCertificateRoster,
    certificate: &VerifiedPeerCertificate,
    backend: &dyn NonExportableShareKekBackend,
    response_signer: &dyn ProtectedProviderResponseSigner,
    signer_pin: &PinnedProviderSignerIdentity,
    nonce_store: &dyn DurableProviderNonceStore,
    request: ShareKekRequest,
    request_nonce: [u8; 32],
    issued_at_unix: u64,
    max_nonce_lifetime_secs: u64,
) -> Result<AuthenticatedShareKekResponse, String> {
    roster.authorize(request.peer_index, certificate)?;
    signer_pin.authorize(response_signer)?;
    let validated_request = ShareKekRequest::new(request.peer_index, &request.key_id)?;
    if validated_request.key_id != request.key_id || request.envelope_version != 1 {
        return Err("CUSTODY_BROKER_REQUEST_SCOPE_INVALID".to_string());
    }
    if request_nonce.iter().all(|byte| *byte == 0) {
        return Err("CUSTODY_BROKER_ZERO_NONCE_REJECTED".to_string());
    }
    if max_nonce_lifetime_secs == 0 || max_nonce_lifetime_secs > 900 {
        return Err("CUSTODY_BROKER_NONCE_LIFETIME_INVALID".to_string());
    }
    let now_unix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "CUSTODY_BROKER_CLOCK_INVALID".to_string())?
        .as_secs();
    if issued_at_unix.abs_diff(now_unix) > MAX_BROKER_CLOCK_SKEW_SECS {
        return Err("CUSTODY_BROKER_ISSUED_AT_OUT_OF_RANGE".to_string());
    }
    let expires_at = issued_at_unix
        .checked_add(max_nonce_lifetime_secs)
        .ok_or_else(|| "CUSTODY_BROKER_NONCE_EXPIRY_OVERFLOW".to_string())?;
    if !nonce_store.claim(request.peer_index, &request_nonce, expires_at)? {
        return Err("CUSTODY_BROKER_REPLAY_REJECTED".to_string());
    }

    let share_kek = backend.unwrap_share_kek(request.clone()).await?;
    let mut response = AuthenticatedShareKekResponse {
        response: ShareKekResponse {
            peer_index: request.peer_index,
            key_id: request.key_id,
            envelope_version: request.envelope_version,
            purpose: ShareKekPurpose::Dkls23ShareEnvelope,
            share_kek,
        },
        issued_at_unix,
        request_nonce,
        signature: [0u8; 64],
    };
    let payload = response.signing_payload()?;
    response.signature = response_signer.sign_response(&payload)?;
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn roster() -> PeerCertificateRoster {
        PeerCertificateRoster::new(BTreeMap::from([
            (1, [1u8; 32]),
            (2, [2u8; 32]),
            (3, [3u8; 32]),
        ]))
        .unwrap()
    }

    #[test]
    fn requires_three_distinct_nonzero_peer_certificates() {
        assert_eq!(
            PeerCertificateRoster::new(BTreeMap::from([(1, [1; 32]), (2, [2; 32])]))
                .err()
                .as_deref(),
            Some("CUSTODY_BROKER_PEER_ROSTER_INCOMPLETE")
        );
        assert_eq!(
            PeerCertificateRoster::new(BTreeMap::from([(1, [1; 32]), (2, [1; 32]), (3, [3; 32]),]))
                .err()
                .as_deref(),
            Some("CUSTODY_BROKER_DUPLICATE_PEER_CERTIFICATE")
        );
        assert!(PeerCertificateRoster::new(BTreeMap::from([
            (1, [0; 32]),
            (2, [2; 32]),
            (3, [3; 32]),
        ]))
        .is_err());
    }

    #[test]
    fn authorizes_only_the_certificate_bound_to_the_requested_peer() {
        let roster = roster();
        assert!(roster
            .authorize(
                2,
                &VerifiedPeerCertificate {
                    sha256_fingerprint: [2; 32],
                },
            )
            .is_ok());
        assert_eq!(
            roster
                .authorize(
                    2,
                    &VerifiedPeerCertificate {
                        sha256_fingerprint: [1; 32],
                    },
                )
                .err()
                .as_deref(),
            Some("CUSTODY_BROKER_PEER_CERTIFICATE_MISMATCH")
        );
        assert_eq!(
            roster
                .authorize(
                    4,
                    &VerifiedPeerCertificate {
                        sha256_fingerprint: [4; 32],
                    },
                )
                .err()
                .as_deref(),
            Some("CUSTODY_BROKER_UNKNOWN_PEER")
        );
    }
}

#[cfg(test)]
mod issue_tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};
    use std::collections::HashSet;
    use std::sync::Mutex;

    fn now_unix() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs()
    }

    struct TestBackend;
    impl NonExportableShareKekBackend for TestBackend {
        fn unwrap_share_kek<'a>(&'a self, _request: ShareKekRequest) -> BrokerFuture<'a, ShareKek> {
            Box::pin(async { ShareKek::from_bytes([9u8; 32]) })
        }
    }

    struct TestSigner(SigningKey);
    impl ProtectedProviderResponseSigner for TestSigner {
        fn key_id(&self) -> &str {
            "test-provider-key-v1"
        }

        fn verifying_key_bytes(&self) -> [u8; 32] {
            self.0.verifying_key().to_bytes()
        }

        fn sign_response(&self, payload: &[u8]) -> Result<[u8; 64], String> {
            Ok(self.0.sign(payload).to_bytes())
        }
    }

    #[derive(Default)]
    struct TestNonceStore(Mutex<HashSet<(u8, [u8; 32])>>);
    impl DurableProviderNonceStore for TestNonceStore {
        fn claim(
            &self,
            peer_index: u8,
            nonce: &[u8; 32],
            _expires_at_unix: u64,
        ) -> Result<bool, String> {
            let mut claimed = self
                .0
                .lock()
                .map_err(|_| "TEST_NONCE_LOCK_FAILED".to_string())?;
            Ok(claimed.insert((peer_index, *nonce)))
        }
    }

    #[tokio::test]
    async fn issues_signed_peer_scoped_response_and_rejects_nonce_replay() {
        let roster = PeerCertificateRoster::new(BTreeMap::from([
            (1, [1u8; 32]),
            (2, [2u8; 32]),
            (3, [3u8; 32]),
        ]))
        .unwrap();
        let cert = VerifiedPeerCertificate {
            sha256_fingerprint: [2u8; 32],
        };
        let request = ShareKekRequest::new(2, "wallet-key-2").unwrap();
        let nonce = [7u8; 32];
        let issued_at = now_unix();
        let signing_key = SigningKey::from_bytes(&[4u8; 32]);
        let verifying_key = signing_key.verifying_key();
        let signer = TestSigner(signing_key);
        let signer_pin =
            PinnedProviderSignerIdentity::new("test-provider-key-v1", verifying_key.to_bytes())
                .unwrap();
        let nonce_store = TestNonceStore::default();

        let response = issue_authenticated_share_kek(
            &roster,
            &cert,
            &TestBackend,
            &signer,
            &signer_pin,
            &nonce_store,
            request.clone(),
            nonce,
            issued_at,
            60,
        )
        .await
        .unwrap();
        let dek = response
            .verify_for(&request, &nonce, issued_at + 10, 60, &verifying_key)
            .unwrap();
        assert_eq!(dek.raw, [9u8; 32]);

        let replay = issue_authenticated_share_kek(
            &roster,
            &cert,
            &TestBackend,
            &signer,
            &signer_pin,
            &nonce_store,
            request,
            nonce,
            issued_at + 1,
            60,
        )
        .await;
        assert_eq!(
            replay.err().as_deref(),
            Some("CUSTODY_BROKER_REPLAY_REJECTED")
        );
    }

    #[tokio::test]
    async fn rejects_stale_and_future_issue_times_before_nonce_claim() {
        let roster = PeerCertificateRoster::new(BTreeMap::from([
            (1, [1u8; 32]),
            (2, [2u8; 32]),
            (3, [3u8; 32]),
        ]))
        .unwrap();
        let signer = TestSigner(SigningKey::from_bytes(&[4u8; 32]));
        let pin =
            PinnedProviderSignerIdentity::new("test-provider-key-v1", signer.verifying_key_bytes())
                .unwrap();
        for issued_at in [now_unix().saturating_sub(61), now_unix() + 61] {
            let nonce_store = TestNonceStore::default();
            let result = issue_authenticated_share_kek(
                &roster,
                &VerifiedPeerCertificate {
                    sha256_fingerprint: [2u8; 32],
                },
                &TestBackend,
                &signer,
                &pin,
                &nonce_store,
                ShareKekRequest::new(2, "wallet-key-2").unwrap(),
                [0xA5u8; 32],
                issued_at,
                60,
            )
            .await;
            assert_eq!(
                result.err().as_deref(),
                Some("CUSTODY_BROKER_ISSUED_AT_OUT_OF_RANGE")
            );
            assert!(nonce_store.0.lock().unwrap().is_empty());
        }
    }

    #[tokio::test]
    async fn rejects_unpinned_response_signer_before_nonce_claim_or_unwrap() {
        let roster = PeerCertificateRoster::new(BTreeMap::from([
            (1, [1u8; 32]),
            (2, [2u8; 32]),
            (3, [3u8; 32]),
        ]))
        .unwrap();
        let nonce_store = TestNonceStore::default();
        let result = issue_authenticated_share_kek(
            &roster,
            &VerifiedPeerCertificate {
                sha256_fingerprint: [2u8; 32],
            },
            &TestBackend,
            &TestSigner(SigningKey::from_bytes(&[5u8; 32])),
            &PinnedProviderSignerIdentity::new(
                "test-provider-key-v1",
                SigningKey::from_bytes(&[6u8; 32])
                    .verifying_key()
                    .to_bytes(),
            )
            .unwrap(),
            &nonce_store,
            ShareKekRequest::new(2, "wallet-key-2").unwrap(),
            [6u8; 32],
            1_800_000_000,
            60,
        )
        .await;
        assert_eq!(
            result.err().as_deref(),
            Some("CUSTODY_BROKER_RESPONSE_SIGNER_IDENTITY_MISMATCH")
        );
        assert!(nonce_store.0.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn rejects_invalid_peer_certificate_before_nonce_claim_or_unwrap() {
        let roster = PeerCertificateRoster::new(BTreeMap::from([
            (1, [1u8; 32]),
            (2, [2u8; 32]),
            (3, [3u8; 32]),
        ]))
        .unwrap();
        let cert = VerifiedPeerCertificate {
            sha256_fingerprint: [8u8; 32],
        };
        let result = issue_authenticated_share_kek(
            &roster,
            &cert,
            &TestBackend,
            &TestSigner(SigningKey::from_bytes(&[5u8; 32])),
            &PinnedProviderSignerIdentity::new(
                "test-provider-key-v1",
                SigningKey::from_bytes(&[5u8; 32])
                    .verifying_key()
                    .to_bytes(),
            )
            .unwrap(),
            &TestNonceStore::default(),
            ShareKekRequest::new(2, "wallet-key-2").unwrap(),
            [6u8; 32],
            1_800_000_000,
            60,
        )
        .await;
        assert_eq!(
            result.err().as_deref(),
            Some("CUSTODY_BROKER_PEER_CERTIFICATE_MISMATCH")
        );
    }
}

/// Durable SQLite-backed replay protection for the share-key broker.
impl DurableProviderNonceStore for crate::state::DurableState {
    fn claim(
        &self,
        peer_index: u8,
        nonce: &[u8; 32],
        expires_at_unix: u64,
    ) -> Result<bool, String> {
        self.claim_provider_broker_nonce(peer_index, nonce, expires_at_unix)
    }
}
