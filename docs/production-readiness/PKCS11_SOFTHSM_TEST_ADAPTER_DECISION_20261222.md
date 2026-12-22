# PKCS#11 / SoftHSM test-adapter integration decision — 2026-12-22

## Decision

PKCS#11 is a viable *test-harness interface* for a future opaque-key adapter, but a safe adapter cannot be dropped into the current signer without first refactoring the share-store and peer-state key boundary. No PKCS#11 adapter was added in this step because the required native module (SoftHSM2) is not installed on the connected Windows host, and an unexercised adapter would not be a tested deliverable.

## Evidence from the repository

- `services/custody-signer/src/share_store/mod.rs` defines `ShareKek { raw: [u8; 32] }`. Its `derive_subkey` method performs HKDF-SHA256 in the Rust process and returns a 32-byte subkey. `seal_party_share` and `unseal_party_share` instantiate RustCrypto `Aes256Gcm` with that subkey and perform AEAD in process.
- `PeerDaemonState` in `src/peer/mod.rs` owns a concrete `ShareKek`; the peer DKG/refresh/signing persistence paths call the existing concrete seal/unseal functions.
- Therefore, simply loading a PKCS#11 key and unwrapping it into `ShareKek` would preserve the current raw-key exposure and would not meet the opaque-key contract.
- A conforming design needs an injected share-protection interface that accepts an opaque token key handle and performs the complete HKDF + AES-GCM operation inside the PKCS#11 module (or uses an HSM-supported derivation mechanism). Application code may receive ciphertext/plaintext share payloads, but must never receive the KEK or derived AES key. The production peer config must fail closed unless the selected provider reports the required mechanisms and non-extractable key attributes.
- Policy Attestor is a separate problem: it currently constructs `ed25519_dalek::SigningKey` from a seed in process. A future PKCS#11 attestor adapter must call token EdDSA signing with a non-extractable Ed25519 private-key object; it must not export a seed. This provider must remain separately administered from peer modules.

## PKCS#11 and SoftHSM feasibility

- The Rust `cryptoki` crate is an Apache-2.0 PKCS#11 wrapper; its published documentation says its own development/CI uses SoftHSM2. This makes it a plausible Rust test adapter foundation, subject to API and mechanism verification. See https://docs.rs/cryptoki/latest/ and https://github.com/parallaxsecond/rust-cryptoki.
- SoftHSM2 is explicitly a software implementation of a generic cryptographic device behind PKCS#11, not a physical HSM. Its project description explains the interface's intended opaque-key behavior but also states SoftHSM is a software implementation. See https://github.com/softhsm/SoftHSMv2.
- A current algorithm comparison lists SoftHSM2 support for AES-GCM and Ed25519/EdDSA, but this must be confirmed against the exact installed SoftHSM build and mechanism info at runtime; mechanism support alone does not establish the correct token key attributes or end-to-end security. See https://docs.eviden.com/key_management_system/hsm_support/algorithm_support.html.
- The PKCS#11 Rust wrapper and SoftHSM are suitable for integration tests (token initialization, login, key generation, sensitive/non-extractable attributes, AES-GCM encrypt/decrypt, Ed25519 sign/verify, invalid PIN, missing mechanism, restart, and key-handle loss). Such tests demonstrate adapter correctness against a software token only.

## Local environment / test observations

- No `softhsm2-util`, `pkcs11-tool`, `p11-kit`, or `openssl` executable was found on PATH. No package was installed.
- Rust toolchain is available via `%USERPROFILE%\\.cargo\\bin`.
- `cargo test --locked` started. Library tests passed (4/4), binary tests had 0 tests, and the integration suite began (13 tests declared). Six integration tests printed as passing, but the process remained running without further output during subsequent polls. The full suite is **incomplete/unverified**; no full-suite pass is claimed.
- The PKCS#11 adapter itself was not built or tested because there is no PKCS#11 shared library on this host.

## Safe next implementation boundary

1. Introduce a provider trait for share protection at the persistence boundary, not a `ShareKek` wrapper that exposes bytes.
2. Keep current software implementation explicitly test/dev-only.
3. Add a separate PKCS#11 test implementation behind a non-default feature or isolated workspace crate. It must keep token key objects non-extractable and perform HKDF/GCM in the token; no raw KEK/subkey API.
4. Test the exact SoftHSM version/mechanisms and key attributes. Keep a separate Ed25519 token signer test for Policy Attestor.
5. Production provider selection must be explicit, attested, and fail closed. SoftHSM must never satisfy the production hardware flag.
6. Only after test harness passes should a real independently administered HSM provider be evaluated. Do not treat a test token as an HSM or enable mainnet signing.

## Release impact

- No production code changed in this step; the existing fail-closed production gate is preserved.
- Custody signer and Policy Attestor remain NOT MAINNET READY.
- No keys/tokens initialized, no packages installed, no secrets accessed, no database/config changes, no DKG, push or deploy.
