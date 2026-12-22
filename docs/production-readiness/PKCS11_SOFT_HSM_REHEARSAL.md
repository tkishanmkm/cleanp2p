# PKCS#11 share-protection integration rehearsal

This rehearsal is separate from production startup. It validates the Rust adapter against a
disposable PKCS#11 token only. A SoftHSM result is not evidence of physical HSM assurance,
managed KMS assurance, HA, attestation, or production key custody.

## Required disposable token

Provision SoftHSM2 or another PKCS#11 test token outside the application process. Create
one AES-256 secret-key object with a unique CKA_ID and these attributes:
- CKA_CLASS = CKO_SECRET_KEY
- CKA_KEY_TYPE = CKK_AES
- CKA_VALUE_LEN = 32
- CKA_SENSITIVE = true
- CKA_EXTRACTABLE = false
- CKA_ALWAYS_SENSITIVE = true
- CKA_NEVER_EXTRACTABLE = true
- CKA_ENCRYPT = true
- CKA_DECRYPT = true

Do not reuse production keys or production PINs. Never export key material.

## Environment

Set only in the disposable test process:
- WAYONES_PKCS11_MODULE: absolute path to PKCS#11 module
- WAYONES_PKCS11_TOKEN_LABEL: exact token label
- WAYONES_PKCS11_TOKEN_SERIAL: exact token serial
- WAYONES_PKCS11_USER_PIN: disposable test PIN
- WAYONES_PKCS11_LOGICAL_KEY_ID: logical custody key ID
- WAYONES_PKCS11_OBJECT_ID_HEX: hex CKA_ID
- WAYONES_PKCS11_INTEGRATION=1

Run from services/custody-signer:

    cargo test --locked --features pkcs11-hsm pkcs11_aes_gcm_roundtrip_and_authentication_fail_closed -- --nocapture

The test checks token-backed AES-GCM round trip, 12-byte nonce, 16-byte tag, AAD tamper
rejection, ciphertext tamper rejection, logical key-ID mismatch, and invalid nonce rejection.
It is a no-op unless the explicit integration flag is set. The dedicated GitHub Actions workflow provisions a fresh CI-only SoftHSM token and sets this flag so the test performs live token operations.

## Verified CI execution — 2026-12-22

- GitHub Actions [SoftHSM rehearsal run #8](https://github.com/tkishanmkm/cleanp2p/actions/runs/51043235097) completed successfully on commit `6e7283649c41a54d15af2de3124d902a5864893c`.
- Ubuntu 24.04 installed SoftHSM2 2.6.1 and OpenSC 0.25.0, initialized an isolated disposable token, and generated a 32-byte AES key with sensitive/non-extractable attributes.
- The integration flag was required by a separate CI preflight; the live Rust test ran **1/1 PASS, 0 failures, 0 skipped**. It verified AES-GCM seal/unseal, 12-byte nonce, 16-byte tag, altered-AAD rejection, ciphertext-tamper rejection, logical-key-ID mismatch, and invalid-nonce rejection.
- The same adapter code passed the [Rust signer quality run #163](https://github.com/tkishanmkm/cleanp2p/actions/runs/51042684919), including all signer tests and Clippy with warnings denied. The related [disposable PostgreSQL 17 run #85](https://github.com/tkishanmkm/cleanp2p/actions/runs/51042684920) also completed successfully.
- These results verify the adapter's software-token integration mechanics only. They do not establish physical HSM assurance, production KEK custody, HA, attestation, operator ceremony, or production recovery. The adapter remains unwired to production startup and the signer activation gate remains closed.
## Negative startup cases still required

Test isolated disposable-token cases for missing module, no matching token, wrong token
serial/label, bad PIN, missing/duplicate object ID, non-AES object, non-256-bit AES key,
extractable key, non-sensitive key, and missing encrypt/decrypt permissions. Each must fail
initialization without software KEK fallback.

Production remains fail-closed until an independently reviewed hardware provider, production
key ceremony, assurance evidence, multi-peer rehearsal, and operational recovery plan pass.
