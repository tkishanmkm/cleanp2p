# Custody signer opaque key-operation provider contract

Date: 2026-12-22
Status: design contract; not an implemented or approved production provider

## 1. Objective

Replace the production peer's in-process raw `ShareKek` dependency with a provider boundary that performs authenticated encryption and decryption using a non-exportable key handle. The signer process must never receive the KEK or a derived wrapping key from a production provider.

This is deliberately not a "unwrap KEK then pass bytes to Rust" design. That design protects the KEK only while stored and exposes it to the process during operation.

## 2. Current implementation and migration boundary

Current implementation in `services/custody-signer/src/share_store/mod.rs`:
- `ShareKek` owns `raw: [u8; 32]`.
- `derive_subkey` runs HKDF-SHA256 in process.
- `seal_party_share` and `unseal_party_share` run AES-256-GCM in process.
- `PeerDaemonState` owns a concrete `ShareKek`.

Keep this implementation only for isolated test/development fixtures. It must not be accepted by a production peer configuration.

## 3. Required provider API shape

The production abstraction should operate on opaque key handles and ciphertext, not raw key bytes. Conceptual Rust interface (not yet added to the codebase):

```rust
pub trait ShareCryptoProvider: Send + Sync {
    fn provider_id(&self) -> &str;
    fn key_id(&self) -> &str;

    fn seal(
        &self,
        key_handle: &OpaqueKeyHandle,
        nonce: &[u8; 12],
        aad: &[u8],
        plaintext: &[u8],
    ) -> Result<Vec<u8>, ProviderError>;

    fn unseal(
        &self,
        key_handle: &OpaqueKeyHandle,
        nonce: &[u8; 12],
        aad: &[u8],
        ciphertext: &[u8],
    ) -> Result<Zeroizing<Vec<u8>>, ProviderError>;
}
```

The API above is a contract sketch, not a guarantee that every TPM/HSM supports AES-256-GCM through its native API. Production implementations must document whether the protected device performs AEAD itself or uses a provider-managed non-exportable data key with an explicitly reviewed operation boundary. A provider that returns the KEK or derived AES key to the caller is non-conforming.

The provider must also expose a non-secret capability/attestation report: provider implementation/version, hardware identity class, key handle identifier, key algorithm, protection attributes, export policy, and attestation evidence reference. It must never return key material or sensitive device credentials in this report.

## 4. Envelope contract

Keep the existing authenticated binding properties:
- Party index, key ID, compressed public key, session ID and chain code remain authenticated/bound.
- Ciphertext authentication must cover the canonical AAD.
- Nonce uniqueness is mandatory per key; use a CSPRNG or a provider-approved nonce strategy and document persistence/restart behavior.
- Envelope integrity digest remains a consistency check, not a replacement for AEAD authentication.
- Reject unsupported envelope versions, algorithms, key IDs, party indices and provider/key-handle mismatches.
- Key rotation requires explicit versioned key handles and a tested rewrap/migration process. Never silently fall back to local file/env KEKs.

If a provider uses an algorithm other than AES-256-GCM, introduce a new envelope version and cryptographic review; do not relabel ciphertext or silently change algorithm semantics.

## 5. Production acceptance tests

A provider is not production eligible until all applicable tests pass on the actual hardware/provider build:

1. Raw KEK and derived-key bytes are never exposed by the provider API, logs, diagnostics, FFI, environment or RPC.
2. Non-exportability is independently verified using provider metadata and hardware attestation, not merely asserted by configuration.
3. Round-trip seal/unseal succeeds for valid party share payloads.
4. Modified AAD, nonce, ciphertext, party index, key ID, public-key binding, session ID and chain-code binding all fail closed.
5. Wrong provider, wrong hardware identity, wrong key handle, revoked handle and unavailable device all fail closed.
6. Concurrent requests are safe; provider sessions/handles are correctly isolated and released.
7. Power loss, process crash, host restart, firmware update and provider outage do not corrupt or silently replace keys.
8. Backup/recovery and peer replacement preserve the threshold security assumptions and have been rehearsed.
9. Key rotation and envelope migration are tested with rollback protections.
10. Security review covers FFI memory safety, access control, side channels, error behavior, audit events and supply-chain pinning.

## 6. Windows TPM feasibility boundary

The connected Windows host reports an Intel TPM and Windows CNG is a candidate API surface for a lab investigation. That alone does not prove support for the required AEAD operation with a non-exportable symmetric key handle, nor does it provide the independent key-attestation evidence and multi-host operational controls required here.

Do not implement a production adapter by:
- creating an RSA key in the TPM and decrypting/unwrapping the KEK into process memory;
- sealing a KEK blob to PCR state and then unsealing raw bytes into `ShareKek`;
- using DPAPI or software-only CNG keys as a substitute for hardware-backed custody;
- treating `TpmPresent` / `TpmReady` as proof of non-exportability or attestation.

Any Windows prototype must remain isolated to synthetic test shares and must prove the actual provider operation semantics before code integration.

## 7. Separate attestor requirement

The Policy Attestor is a distinct signing trust domain. The current Node implementation loads an Ed25519 private key into application memory. A peer KEK provider does not solve this. A separate hardware-backed Ed25519 signing adapter and its own key provisioning, identity, attestation, rotation and recovery review are required.

## 8. Production gates remain unchanged

- `CUSTODY_PRODUCTION_HSM_KMS_UNPROVISIONED` must continue to block production peer startup.
- Do not set `nonExportableSigner=true`.
- Do not populate placeholder signer endpoint, HMAC, key ID or KEK ID values.
- Do not perform DKG, key ceremony, mainnet deposits, sweeps or withdrawals using this unprovisioned topology.
- One local TPM is at most one candidate peer protection domain; gateway, three peers and separate Policy Attestor still require five independent trust domains.

## 9. Current verification status

This document is a design contract based on source inspection. No provider implementation, Windows CNG call, TPM key creation, attestation, DKG or production change was performed. The existing raw-key test implementation is unchanged. The full Rust test suite was not verified to completion in the preceding session; only the tests whose passing output was observed may be counted as passing.
