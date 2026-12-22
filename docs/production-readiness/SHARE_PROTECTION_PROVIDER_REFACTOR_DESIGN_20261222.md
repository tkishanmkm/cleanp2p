# Share-protection provider refactor design — 2026-12-22

## Scope and decision

This design specifies the smallest safe seam for replacing the current in-process ShareKek with an opaque-key provider. It is deliberately a design checkpoint, not a claim that a hardware adapter exists. Preserve the current production startup interlock until a real provider, key attributes, attestation, independent deployment domains, and recovery have been demonstrated.

## Source-grounded call graph

PeerDaemonState currently stores pub kek: ShareKek and is constructed synchronously by PeerDaemonState::new(config, kek, db). The share persistence operations are synchronous and are invoked from synchronous peer handlers:

- Signing: handle_round1 unseals the root party before deriving an intent-specific party.
- DKG: phase 4 seals the newly created party.
- Refresh: phase 1 unseals; phase 4 seals the refreshed party.
- Repair: repair-term unseals; repair-assemble seals the hollow repaired party.
- Startup/initialization paths also load and validate existing party shares.

The current store verifies envelope version, cipher/KDF identifiers, key ID, party index, envelope digest, and recovered party public-key/session/chain-code bindings. Those checks must remain mandatory around the provider call.

## Minimal API boundary

Replace ShareKek with an object-safe, synchronous, thread-safe interface injected as Arc<dyn ShareProtectionProvider> into peer state. The provider owns all key handles and must never return KEK or derived-key bytes. Conceptually:

- seal(key_id, aad, plaintext) -> SealedPayload { algorithm_id, nonce, ciphertext }
- unseal(key_id, aad, algorithm_id, nonce, ciphertext) -> plaintext

The provider implementation must perform HKDF-SHA256 and AES-256-GCM within the token/HSM boundary. The application may serialize and deserialize the DKLS party payload because MPC requires the share in process memory; it must not receive the wrapping key or a derived AES key. The provider must be Send + Sync, document PKCS#11 session/thread semantics, and serialize or pool sessions safely.

Keep filesystem responsibilities and envelope validation in share_store; move only cryptographic key operations behind the provider. Generate a fresh 96-bit nonce with the OS CSPRNG, reject malformed lengths, and bind AAD to the protocol domain, party index, key ID, and compressed public key. The token must authenticate the AAD as GCM additional authenticated data.

## Compatibility and migration

- Existing version=1, aes-256-gcm, hkdf-sha256-v1 envelopes are software-key development artifacts. Do not silently reinterpret them under a token key or attempt automatic production migration.
- Introduce an explicit provider/algorithm identity and a new envelope version for token-backed artifacts. Bind provider key identity/version into authenticated metadata.
- Production startup must reject v1 software envelopes and reject unknown provider/algorithm IDs. Migration, if ever required, is a controlled offline ceremony with backup, independent verification, and explicit rollback; never an automatic fallback.
- Keep ShareKek only in a clearly gated test/dev implementation. No production config path may construct it.

## Error and operational contract

Provider errors are fail-closed and non-secret: unavailable token, invalid PIN, missing mechanism, missing key handle, key marked extractable, attestation mismatch, session exhaustion, authentication failure, and provider restart must all stop the operation. Never fall back to local files/env KEKs. Do not log PINs, key material, plaintext shares, or raw PKCS#11 object handles. Health checks may report provider identity/capability state, not secrets.

The provider must prove key attributes (CKA_SENSITIVE=true, CKA_EXTRACTABLE=false, appropriate usage restrictions), allowed mechanisms, key identity, token serial/firmware, and attested module identity. Merely seeing AES-GCM or EdDSA in C_GetMechanismList is insufficient.

## Test plan before implementation is accepted

1. Provider contract tests with deterministic test-only vectors and malformed input.
2. SoftHSM integration tests for login/session lifecycle, non-extractable key attributes, HKDF derivation entirely inside the token, AES-GCM seal/unseal, AAD tampering, nonce/ciphertext tampering, wrong key ID, wrong token, invalid PIN, unsupported mechanisms, restart, and missing key object.
3. Verify test harness proves key bytes cannot be exported through the adapter API; SoftHSM is only a software-token test, never production evidence.
4. Run the full existing signer suite plus DKG/refresh/repair/restart and real mTLS integration tests.
5. Separate Ed25519 Policy Attestor provider and SoftHSM tests; do not reuse peer key objects or trust domain.
6. Real HSM evaluation, firmware/module attestation, backup/recovery ceremony, five-domain topology, independent review, and owner key ceremony remain separate release gates.

## Current verification

On 2026-12-22, cargo test --locked completed with exit code 0: 4 library tests and 13 integration tests passed, 0 failed; binary and doc-test targets contained 0 tests. This verifies the current software implementation only. No PKCS#11 module is installed and no provider adapter was built or tested.

## Explicit non-goals

No ShareKek production bypass, no mock promoted as hardware, no token initialization, no key generation, no TPM mutation/reboot, no production secret/config/database change, no DKG, no push, and no deployment.

## Implementation checkpoint — provider seam extracted

- Implemented ShareProtectionProvider: Send + Sync with synchronous seal and unseal methods taking key ID and authenticated context. The interface returns only nonce/ciphertext from sealing and zeroizing plaintext share bytes from unsealing; it exposes no KEK or derived-key API.
- PeerDaemonState now owns Arc<dyn ShareProtectionProvider>. Signing, DKG phase 4, refresh, and repair persistence all use the injected provider. Filesystem handling, envelope checks, digest checks, AAD construction, and post-decryption party bindings remain in share_store.
- The existing ShareKek implements this interface only as the current software test/development provider. No PKCS#11 or hardware implementation exists; production configuration/startup interlocks remain unchanged and fail closed.
- cargo test --locked after the refactor: 4/4 library tests and 13/13 integration tests passed, 0 failed; integration suite runtime 261.48 seconds. cargo test --locked --no-run also passed after formatting. cargo fmt --manifest-path services/custody-signer/Cargo.toml -- --check and git diff --check passed.
- This is an API seam only, not evidence of non-exportable custody. Next: implement a separately feature-gated PKCS#11 test provider only after a trustworthy SoftHSM2 runtime is available, prove exact token mechanisms/attributes, and separately implement/test the Policy Attestor Ed25519 provider.