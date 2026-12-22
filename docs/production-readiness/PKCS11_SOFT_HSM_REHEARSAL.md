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

## Negative startup cases still required

Test isolated disposable-token cases for missing module, no matching token, wrong token
serial/label, bad PIN, missing/duplicate object ID, non-AES object, non-256-bit AES key,
extractable key, non-sensitive key, and missing encrypt/decrypt permissions. Each must fail
initialization without software KEK fallback.

Production remains fail-closed until an independently reviewed hardware provider, production
key ceremony, assurance evidence, multi-peer rehearsal, and operational recovery plan pass.
