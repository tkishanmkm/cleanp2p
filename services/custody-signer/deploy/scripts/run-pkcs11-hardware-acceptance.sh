#!/usr/bin/env bash
set -euo pipefail

fail() {
  printf '%s\n' "PKCS11_HARDWARE_ACCEPTANCE_BLOCKED: $1" >&2
  exit 1
}

[[ "$(uname -s)" == "Linux" ]] || fail "LINUX_HOST_REQUIRED"
[[ "${WAYONES_PKCS11_INTEGRATION:-}" == "1" ]] || fail "EXPLICIT_HARDWARE_TEST_OPT_IN_REQUIRED"
[[ -z "${WAYONES_PKCS11_USER_PIN:-}" ]] || fail "INLINE_PIN_FORBIDDEN"
[[ -n "${WAYONES_PKCS11_USER_PIN_FILE:-}" ]] || fail "SYSTEMD_CREDENTIAL_PIN_FILE_REQUIRED"
[[ -f "$WAYONES_PKCS11_USER_PIN_FILE" && ! -L "$WAYONES_PKCS11_USER_PIN_FILE" ]] || fail "PIN_CREDENTIAL_FILE_INVALID"
[[ "$(stat -c '%u' "$WAYONES_PKCS11_USER_PIN_FILE")" == "$(id -u)" ]] || fail "PIN_CREDENTIAL_OWNER_MISMATCH"
pin_mode="$(stat -c '%a' "$WAYONES_PKCS11_USER_PIN_FILE")"
[[ "$pin_mode" == "400" || "$pin_mode" == "600" ]] || fail "PIN_CREDENTIAL_MODE_MUST_BE_0400_OR_0600"

[[ -n "${WAYONES_PKCS11_MODULE:-}" ]] || fail "REQUIRED_CONFIGURATION_MISSING"
[[ -n "${WAYONES_PKCS11_TOKEN_LABEL:-}" ]] || fail "REQUIRED_CONFIGURATION_MISSING"
[[ -n "${WAYONES_PKCS11_TOKEN_SERIAL:-}" ]] || fail "REQUIRED_CONFIGURATION_MISSING"
[[ -n "${WAYONES_PKCS11_KEY_OBJECTS_JSON:-}" ]] || fail "REQUIRED_CONFIGURATION_MISSING"
[[ -n "${CUSTODY_ALLOWED_KEY_IDS:-}" ]] || fail "REQUIRED_CONFIGURATION_MISSING"
[[ -n "${WAYONES_PKCS11_TEST_LOGICAL_KEY_ID:-}" ]] || fail "REQUIRED_CONFIGURATION_MISSING"
[[ -n "${WAYONES_PKCS11_TEST_OTHER_LOGICAL_KEY_ID:-}" ]] || fail "REQUIRED_CONFIGURATION_MISSING"

[[ "$WAYONES_PKCS11_TOKEN_LABEL" == WAYONES-DISPOSABLE-TEST-* ]] || fail "DISPOSABLE_TEST_TOKEN_LABEL_REQUIRED"
[[ "$WAYONES_PKCS11_TEST_LOGICAL_KEY_ID" == test-* ]] || fail "TEST_KEY_ID_PREFIX_REQUIRED"
[[ "$WAYONES_PKCS11_TEST_OTHER_LOGICAL_KEY_ID" == test-* ]] || fail "TEST_KEY_ID_PREFIX_REQUIRED"
[[ "$WAYONES_PKCS11_TEST_LOGICAL_KEY_ID" != "$WAYONES_PKCS11_TEST_OTHER_LOGICAL_KEY_ID" ]] || fail "TEST_LOGICAL_KEY_IDS_MUST_DIFFER"
[[ "$CUSTODY_ALLOWED_KEY_IDS" == "$WAYONES_PKCS11_TEST_LOGICAL_KEY_ID,$WAYONES_PKCS11_TEST_OTHER_LOGICAL_KEY_ID" || "$CUSTODY_ALLOWED_KEY_IDS" == "$WAYONES_PKCS11_TEST_OTHER_LOGICAL_KEY_ID,$WAYONES_PKCS11_TEST_LOGICAL_KEY_ID" ]] || fail "EXACTLY_TWO_DISPOSABLE_TEST_KEY_IDS_REQUIRED"

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
cd "$repo_root"

printf '%s\n' "Running isolated PKCS#11 AES-GCM hardware acceptance against a disposable test token; no signer share or transaction is created."
export WAYONES_PKCS11_INTEGRATION=1
cargo test --locked --manifest-path services/custody-signer/Cargo.toml --lib --features pkcs11-hsm pkcs11_aes_gcm_roundtrip_and_authentication_fail_closed -- --ignored --nocapture
