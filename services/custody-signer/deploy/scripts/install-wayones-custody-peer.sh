#!/usr/bin/env bash
set -euo pipefail

fail() {
  printf '%s\n' "PEER_INSTALL_BLOCKED: $1" >&2
  exit 1
}

[[ "$(uname -s)" == "Linux" ]] || fail "LINUX_HOST_REQUIRED"
[[ "$EUID" -eq 0 ]] || fail "ROOT_REQUIRED"
[[ "$#" -eq 3 ]] || fail "USAGE: install-wayones-custody-peer.sh <peer-1|peer-2|peer-3> <release-binary> <hsm-device>"

instance="$1"
source_binary="$2"
hsm_device="$3"
case "$instance" in
  peer-1) party=1 ;;
  peer-2) party=2 ;;
  peer-3) party=3 ;;
  *) fail "INVALID_PEER_INSTANCE" ;;
esac

expected_env="/etc/wayones/custody-signer/${instance}.env"
expected_pin="/etc/wayones/credentials/${instance}-pkcs11-pin"
unit_target="/etc/systemd/system/wayones-custody-peer@.service"
binary_target="/opt/wayones/bin/wayones-custody-signer"

assert_root_trusted_file() {
  local file="$1" parent parent_mode parent_mode_value
  [[ -f "$file" && ! -L "$file" ]] || fail "TRUSTED_RELEASE_FILE_INVALID"
  [[ "$(stat -c '%u' "$file")" == "0" ]] || fail "TRUSTED_RELEASE_FILE_NOT_ROOT_OWNED"
  [[ "$(realpath -e "$file")" == "$file" ]] || fail "TRUSTED_RELEASE_FILE_PATH_NOT_CANONICAL"
  parent="$(dirname "$file")"
  while [[ "$parent" != "/" ]]; do
    [[ -d "$parent" && ! -L "$parent" ]] || fail "TRUSTED_RELEASE_PARENT_INVALID"
    [[ "$(stat -c '%u' "$parent")" == "0" ]] || fail "TRUSTED_RELEASE_PARENT_NOT_ROOT_OWNED"
    parent_mode="$(stat -c '%a' "$parent")"
    parent_mode_value=$(( 8#$parent_mode ))
    (( (parent_mode_value & 0022) == 0 )) || fail "TRUSTED_RELEASE_PARENT_GROUP_OTHER_WRITABLE"
    parent="$(dirname "$parent")"
  done
}
script_path="$(realpath -e "${BASH_SOURCE[0]}")"
assert_root_trusted_file "$script_path"
assert_root_trusted_file "$source_binary"
unit_source="$(dirname "$script_path")/../systemd/wayones-custody-peer@.service"
unit_source="$(realpath -e "$unit_source")"
assert_root_trusted_file "$unit_source"
[[ -x "$source_binary" ]] || fail "RELEASE_BINARY_NOT_EXECUTABLE"
[[ -f "$expected_env" && ! -L "$expected_env" ]] || fail "PEER_ENV_FILE_MISSING_OR_SYMLINK"
[[ -f "$expected_pin" && ! -L "$expected_pin" ]] || fail "PEER_PIN_CREDENTIAL_MISSING_OR_SYMLINK"
[[ -c "$hsm_device" || -b "$hsm_device" ]] || fail "HSM_DEVICE_NOT_CHARACTER_OR_BLOCK_DEVICE"
[[ "$(realpath -e "$hsm_device")" == "$hsm_device" ]] || fail "HSM_DEVICE_PATH_NOT_CANONICAL"
[[ -f "$unit_source" && ! -L "$unit_source" ]] || fail "SYSTEMD_TEMPLATE_MISSING"

[[ "$(stat -c '%u' "$expected_env")" == "0" && "$(stat -c '%a' "$expected_env")" == "600" ]] || fail "PEER_ENV_MUST_BE_ROOT_OWNED_MODE_0600"
[[ "$(stat -c '%u' "$expected_pin")" == "0" && "$(stat -c '%a' "$expected_pin")" == "600" ]] || fail "PEER_PIN_MUST_BE_ROOT_OWNED_MODE_0600"
[[ "$(stat -c '%u' "$source_binary")" == "0" ]] || fail "RELEASE_BINARY_MUST_BE_ROOT_OWNED"

expected_state_dir="/var/lib/wayones-peer-${instance}"
expected_share_dir="$expected_state_dir/shares"
expected_credentials_dir="/etc/wayones/custody-signer/$instance-credentials"
expected_state_db="$expected_state_dir/peer-state.db"
host_identity_marker="/etc/wayones/custody-signer/peer-host-instance"
[[ -f "$host_identity_marker" && ! -L "$host_identity_marker" && "$(stat -c '%u:%g:%a' "$host_identity_marker")" == "0:0:600" ]] || fail "HOST_PEER_IDENTITY_MARKER_MISSING_OR_INVALID"
marker_instance="$(<"$host_identity_marker")"
[[ "$marker_instance" == "$instance" && "$(wc -l < "$host_identity_marker")" -eq 1 ]] || fail "HOST_ALREADY_BOUND_TO_DIFFERENT_PEER"
expected_ed25519_key="$expected_credentials_dir/peer-ed25519.hex"
expected_box_key="$expected_credentials_dir/peer-box-private.hex"
expected_tls_cert="/etc/wayones/custody-signer/tls/"$instance"-server-chain.pem"
expected_tls_key="$expected_credentials_dir/tls/peer-tls-key.pem"
expected_tls_client_ca="/etc/wayones/custody-signer/tls/gateway-client-ca.pem"
expected_tls_server_ca="/etc/wayones/custody-signer/tls/peer-server-ca.pem"
awk -v environment="CUSTODY_ENV=production" \
    -v provider="CUSTODY_SHARE_KEY_PROVIDER=pkcs11" \
    -v pkcs11_index="WAYONES_PKCS11_PEER_INDEX=$party" \
    -v peer_index="CUSTODY_PEER_INDEX=$party" \
    -v share_dir="CUSTODY_PEER_SHARE_DIR=$expected_share_dir" \
    -v state_db="CUSTODY_PEER_STATE_DB=$expected_state_db" \
    -v ed25519_key="CUSTODY_PEER_ED25519_KEY_FILE=$expected_ed25519_key" \
    -v box_key="CUSTODY_PEER_BOX_PRIVKEY_FILE=$expected_box_key" \
    -v tls_cert="CUSTODY_PEER_TLS_CERT_PEM=$expected_tls_cert" \
    -v tls_key="CUSTODY_PEER_TLS_KEY_PEM=$expected_tls_key" \
    -v tls_client_ca="CUSTODY_PEER_TLS_CLIENT_CA_PEM=$expected_tls_client_ca" \
    -v tls_server_ca="CUSTODY_PEER_TLS_SERVER_CA_PEM=$expected_tls_server_ca" '
  $0 == environment { environment_count++ }
  $0 == provider { provider_count++ }
  $0 == pkcs11_index { pkcs11_count++ }
  $0 == peer_index { peer_count++ }
  $0 == share_dir { share_count++ }
  $0 == state_db { db_count++ }
  $0 == ed25519_key { ed25519_count++ }
  $0 == box_key { box_count++ }
  $0 == tls_cert { tls_cert_count++ }
  $0 == tls_key { tls_key_count++ }
  $0 == tls_client_ca { tls_client_ca_count++ }
  $0 == tls_server_ca { tls_server_ca_count++ }
  /^CUSTODY_ENV[[:space:]]*=/ && $0 != environment { mismatch=1 }
  /^CUSTODY_SHARE_KEY_PROVIDER[[:space:]]*=/ && $0 != provider { mismatch=1 }
  /^WAYONES_PKCS11_PEER_INDEX[[:space:]]*=/ && $0 != pkcs11_index { mismatch=1 }
  /^CUSTODY_PEER_INDEX[[:space:]]*=/ && $0 != peer_index { mismatch=1 }
  /^CUSTODY_PEER_SHARE_DIR[[:space:]]*=/ && $0 != share_dir { mismatch=1 }
  /^CUSTODY_PEER_STATE_DB[[:space:]]*=/ && $0 != state_db { mismatch=1 }
  /^CUSTODY_PEER_ED25519_KEY_FILE[[:space:]]*=/ && $0 != ed25519_key { mismatch=1 }
  /^CUSTODY_PEER_BOX_PRIVKEY_FILE[[:space:]]*=/ && $0 != box_key { mismatch=1 }
  /^CUSTODY_PEER_TLS_CERT_PEM[[:space:]]*=/ && $0 != tls_cert { mismatch=1 }
  /^CUSTODY_PEER_TLS_KEY_PEM[[:space:]]*=/ && $0 != tls_key { mismatch=1 }
  /^CUSTODY_PEER_TLS_CLIENT_CA_PEM[[:space:]]*=/ && $0 != tls_client_ca { mismatch=1 }
  /^CUSTODY_PEER_TLS_SERVER_CA_PEM[[:space:]]*=/ && $0 != tls_server_ca { mismatch=1 }
  /^CUSTODY_PEER_ED25519_KEY[[:space:]]*=/ { inline_identity=1 }
  /^CUSTODY_PEER_BOX_PRIVKEY[[:space:]]*=/ { inline_identity=1 }
  /^CUSTODY_PEER_ED25519_KEY_HEX[[:space:]]*=/ { inline_identity=1 }
  /^CUSTODY_PEER_BOX_PRIVKEY_HEX[[:space:]]*=/ { inline_identity=1 }
  /^CUSTODY_PEER_KEK_(FILE|HEX)[[:space:]]*=/ { inline_kek=1 }
  /^WAYONES_PKCS11_USER_PIN[[:space:]]*=/ { inline_pin=1 }
  /^WAYONES_PKCS11_USER_PIN_FILE[[:space:]]*=/ { external_pin_override=1 }
  /^CUSTODY_PEER_PUBLIC_TLS_SAN[[:space:]]*=/ { peer_tls_san_count++ }
  /^CUSTODY_EXPECTED_GATEWAY_TLS_SAN[[:space:]]*=/ { gateway_tls_san_count++ }
  END { exit (environment_count == 1 && provider_count == 1 && pkcs11_count == 1 && peer_count == 1 && share_count == 1 && db_count == 1 && ed25519_count == 1 && box_count == 1 && tls_cert_count == 1 && tls_key_count == 1 && tls_client_ca_count == 1 && tls_server_ca_count == 1 && peer_tls_san_count == 1 && gateway_tls_san_count == 1 && !mismatch && !inline_identity && !inline_kek && !inline_pin && !external_pin_override ? 0 : 1) }
' "$expected_env" || fail "PEER_ENV_PRODUCTION_PROVIDER_INDEX_PATH_SECRET_TLS_OR_PIN_BINDING_INVALID"

command -v openssl >/dev/null 2>&1 || fail "OPENSSL_REQUIRED"
peer_tls_san="$(awk -F= '$1 == "CUSTODY_PEER_PUBLIC_TLS_SAN" { sub(/^[^=]*=/, ""); print }' "$expected_env")"
gateway_tls_san="$(awk -F= '$1 == "CUSTODY_EXPECTED_GATEWAY_TLS_SAN" { sub(/^[^=]*=/, ""); print }' "$expected_env")"
[[ "$peer_tls_san" =~ ^[a-zA-Z0-9]([a-zA-Z0-9.-]{0,251}[a-zA-Z0-9])?$ && "$peer_tls_san" != *".."* && "$peer_tls_san" != *"*"* ]] || fail "PEER_PUBLIC_TLS_SAN_INVALID"
[[ "$gateway_tls_san" =~ ^[a-zA-Z0-9]([a-zA-Z0-9.-]{0,251}[a-zA-Z0-9])?$ && "$gateway_tls_san" != *".."* && "$gateway_tls_san" != *"*"* ]] || fail "GATEWAY_TLS_SAN_INVALID"
[[ -f "$expected_tls_cert" && ! -L "$expected_tls_cert" && "$(realpath -e "$expected_tls_cert")" == "$expected_tls_cert" ]] || fail "PEER_TLS_CERTIFICATE_MISSING_SYMLINK_OR_NONCANONICAL"
[[ -f "$expected_tls_key" && ! -L "$expected_tls_key" && "$(realpath -e "$expected_tls_key")" == "$expected_tls_key" ]] || fail "PEER_TLS_PRIVATE_KEY_MISSING_SYMLINK_OR_NONCANONICAL"
[[ -f "$expected_tls_client_ca" && ! -L "$expected_tls_client_ca" && "$(realpath -e "$expected_tls_client_ca")" == "$expected_tls_client_ca" ]] || fail "GATEWAY_CLIENT_CA_MISSING_SYMLINK_OR_NONCANONICAL"
[[ -f "$expected_tls_server_ca" && ! -L "$expected_tls_server_ca" && "$(realpath -e "$expected_tls_server_ca")" == "$expected_tls_server_ca" ]] || fail "PEER_SERVER_CA_MISSING_SYMLINK_OR_NONCANONICAL"
[[ "$(stat -c '%u' "$expected_tls_key")" == "$(id -u wayones-signer)" && "$(stat -c '%a' "$expected_tls_key")" == "400" ]] || fail "PEER_TLS_PRIVATE_KEY_OWNER_OR_MODE_INVALID"
for ca_file in "$expected_tls_client_ca" "$expected_tls_server_ca"; do
  [[ "$(stat -c '%u' "$ca_file")" == "0" && "$(stat -c '%a' "$ca_file")" == "644" ]] || fail "TLS_CA_MUST_BE_ROOT_OWNED_MODE_0644"
  openssl x509 -in "$ca_file" -noout -text | grep "CA:TRUE" >/dev/null || fail "TLS_TRUST_ANCHOR_NOT_CA"
  openssl x509 -in "$ca_file" -noout -text | grep -A2 "X509v3 Key Usage" | grep "Certificate Sign" >/dev/null || fail "TLS_TRUST_ANCHOR_CANNOT_SIGN_CERTIFICATES"
  openssl verify -CAfile "$ca_file" "$ca_file" >/dev/null 2>&1 || fail "TLS_TRUST_ANCHOR_EXPIRED_OR_INVALID"
done
gateway_client_ca_fingerprint="$(openssl x509 -in "$expected_tls_client_ca" -noout -fingerprint -sha256 | sed 's/^[^=]*=//;s/://g' | tr '[:upper:]' '[:lower:]')"
peer_server_ca_fingerprint="$(openssl x509 -in "$expected_tls_server_ca" -noout -fingerprint -sha256 | sed 's/^[^=]*=//;s/://g' | tr '[:upper:]' '[:lower:]')"
[[ -n "$gateway_client_ca_fingerprint" && -n "$peer_server_ca_fingerprint" && "$gateway_client_ca_fingerprint" != "$peer_server_ca_fingerprint" ]] || fail "GATEWAY_CLIENT_AND_PEER_SERVER_CA_MUST_BE_DISTINCT"
[[ "$(stat -c '%u' "$expected_tls_cert")" == "0" && "$(stat -c '%g' "$expected_tls_cert")" == "$(getent group wayones-signer | cut -d: -f3)" && "$(stat -c '%a' "$expected_tls_cert")" == "640" ]] || fail "PEER_TLS_CERTIFICATE_OWNER_OR_MODE_INVALID"
tls_tmp="$(mktemp -d /run/wayones-peer-tls-verify.XXXXXX)"
trap 'rm -rf -- "$tls_tmp"' EXIT INT TERM
awk 'BEGIN { n=0; active=0 } /-----BEGIN CERTIFICATE-----/ { n++; if (n == 1) active=1 } active { print } /-----END CERTIFICATE-----/ && active { exit }' "$expected_tls_cert" > "$tls_tmp/leaf.pem"
awk 'BEGIN { n=0 } /-----BEGIN CERTIFICATE-----/ { n++ } n > 1 { print }' "$expected_tls_cert" > "$tls_tmp/intermediates.pem"
[[ -s "$tls_tmp/leaf.pem" ]] || fail "PEER_TLS_LEAF_CERTIFICATE_MISSING"
openssl x509 -in "$tls_tmp/leaf.pem" -noout -text > "$tls_tmp/leaf.txt" || fail "PEER_TLS_LEAF_CERTIFICATE_PARSE_FAILED"
grep -F "DNS:$peer_tls_san" "$tls_tmp/leaf.txt" >/dev/null || fail "PEER_TLS_CERTIFICATE_SAN_EXTENSION_MISSING"
grep -F "TLS Web Server Authentication" "$tls_tmp/leaf.txt" >/dev/null || fail "PEER_TLS_CERTIFICATE_SERVER_AUTH_EKU_MISSING"
openssl x509 -in "$tls_tmp/leaf.pem" -noout -checkhost "$peer_tls_san" >/dev/null 2>&1 || fail "PEER_TLS_CERTIFICATE_SAN_MISMATCH"
if [[ -s "$tls_tmp/intermediates.pem" ]]; then
  openssl verify -purpose sslserver -verify_hostname "$peer_tls_san" -CAfile "$expected_tls_server_ca" -untrusted "$tls_tmp/intermediates.pem" "$tls_tmp/leaf.pem" >/dev/null 2>&1 || fail "PEER_TLS_CERTIFICATE_CHAIN_OR_EKU_INVALID"
else
  openssl verify -purpose sslserver -verify_hostname "$peer_tls_san" -CAfile "$expected_tls_server_ca" "$tls_tmp/leaf.pem" >/dev/null 2>&1 || fail "PEER_TLS_CERTIFICATE_CHAIN_OR_EKU_INVALID"
fi
cert_pub_hash="$(openssl x509 -in "$tls_tmp/leaf.pem" -pubkey -noout | openssl pkey -pubin -outform DER 2>/dev/null | sha256sum | awk '{print $1}')"
key_pub_hash="$(openssl pkey -in "$expected_tls_key" -pubout -outform DER 2>/dev/null | sha256sum | awk '{print $1}')"
[[ -n "$cert_pub_hash" && "$cert_pub_hash" == "$key_pub_hash" ]] || fail "PEER_TLS_CERTIFICATE_PRIVATE_KEY_MISMATCH"
rm -rf -- "$tls_tmp"
trap - EXIT INT TERM

systemd_version="$(systemd --version | awk 'NR == 1 { print $2 }')"
[[ "$systemd_version" =~ ^[0-9]+$ ]] && (( systemd_version >= 247 )) || fail "SYSTEMD_VERSION_247_REQUIRED"
command -v systemd-analyze >/dev/null 2>&1 || fail "SYSTEMD_ANALYZE_REQUIRED"

getent group wayones-signer >/dev/null 2>&1 || groupadd --system wayones-signer
getent group wayones-hsm >/dev/null 2>&1 || groupadd --system wayones-hsm
state_dir="/var/lib/wayones-peer-${instance}"
if ! id wayones-signer >/dev/null 2>&1; then
  useradd --system --no-create-home --home-dir "$state_dir" --shell /usr/sbin/nologin --gid wayones-signer --groups wayones-hsm wayones-signer
else
  [[ "$(id -gn wayones-signer)" == "wayones-signer" ]] || fail "EXISTING_SIGNER_PRIMARY_GROUP_MISMATCH"
  [[ "$(getent passwd wayones-signer | cut -d: -f7)" == "/usr/sbin/nologin" ]] || fail "EXISTING_SIGNER_LOGIN_SHELL_NOT_LOCKED"
  id -nG wayones-signer | tr ' ' '\n' | grep -Fxq wayones-hsm || fail "EXISTING_SIGNER_HSM_GROUP_MISSING"
fi

ensure_directory() {
  local path="$1" owner="$2" group="$3" mode="$4"
  if [[ -e "$path" || -L "$path" ]]; then
    [[ -d "$path" && ! -L "$path" ]] || fail "DIRECTORY_INVALID"
    [[ "$(stat -c '%u' "$path")" == "$(id -u "$owner")" ]] || fail "DIRECTORY_OWNER_MISMATCH"
    [[ "$(stat -c '%g' "$path")" == "$(getent group "$group" | cut -d: -f3)" ]] || fail "DIRECTORY_GROUP_MISMATCH"
    [[ "$(stat -c '%a' "$path")" == "$mode" ]] || fail "DIRECTORY_MODE_MISMATCH"
  else
    install -d -o "$owner" -g "$group" -m "$mode" "$path"
  fi
}
ensure_directory /opt/wayones root root 755
ensure_directory /opt/wayones/bin root wayones-signer 750
ensure_directory /etc/wayones root root 755
ensure_directory /etc/wayones/custody-signer root wayones-signer 750
ensure_directory /etc/wayones/custody-signer/tls root wayones-signer 750
ensure_directory /etc/wayones/credentials root root 700
ensure_directory /etc/systemd/system root root 755
ensure_directory /var/lib root root 755
ensure_directory "$state_dir" wayones-signer wayones-signer 700
ensure_directory "$expected_share_dir" wayones-signer wayones-signer 700
ensure_directory "$expected_credentials_dir" root wayones-signer 750
for secret_file in "$expected_ed25519_key" "$expected_box_key"; do
  [[ -f "$secret_file" && ! -L "$secret_file" ]] || fail "PEER_IDENTITY_SECRET_FILE_MISSING_OR_SYMLINK"
  [[ "$(stat -c '%u' "$secret_file")" == "$(id -u wayones-signer)" && "$(stat -c '%a' "$secret_file")" == "400" ]] || fail "PEER_IDENTITY_SECRET_FILE_OWNERSHIP_OR_MODE_INVALID"
done
if [[ -e "$expected_state_db" ]]; then
  [[ -f "$expected_state_db" && ! -L "$expected_state_db" ]] || fail "PEER_STATE_DATABASE_INVALID"
  [[ "$(stat -c '%u' "$expected_state_db")" == "$(id -u wayones-signer)" && "$(stat -c '%a' "$expected_state_db")" == "600" ]] || fail "PEER_STATE_DATABASE_OWNERSHIP_OR_MODE_INVALID"
fi
if [[ -e "$binary_target" || -L "$binary_target" ]]; then
  [[ -f "$binary_target" && ! -L "$binary_target" ]] || fail "EXISTING_SIGNER_BINARY_INVALID"
  [[ "$(stat -c '%u' "$binary_target")" == "0" && "$(stat -c '%g' "$binary_target")" == "$(getent group wayones-signer | cut -d: -f3)" && "$(stat -c '%a' "$binary_target")" == "750" ]] || fail "EXISTING_SIGNER_BINARY_OWNERSHIP_OR_MODE_INVALID"
  cmp -s "$source_binary" "$binary_target" || fail "SIGNER_BINARY_UPDATE_REQUIRES_CONTROLLED_MAINTENANCE"
else
  install -o root -g wayones-signer -m 0750 "$source_binary" "$binary_target"
fi
if [[ -e "$unit_target" || -L "$unit_target" ]]; then
  [[ -f "$unit_target" && ! -L "$unit_target" ]] || fail "EXISTING_SYSTEMD_TEMPLATE_INVALID"
  [[ "$(stat -c '%u' "$unit_target")" == "0" && "$(stat -c '%a' "$unit_target")" == "644" ]] || fail "EXISTING_SYSTEMD_TEMPLATE_OWNERSHIP_OR_MODE_INVALID"
  cmp -s "$unit_source" "$unit_target" || fail "SYSTEMD_TEMPLATE_UPDATE_REQUIRES_CONTROLLED_MAINTENANCE"
else
  install -o root -g root -m 0644 "$unit_source" "$unit_target"
fi

hsm_group="$(stat -c '%G' "$hsm_device")"
hsm_mode="$(stat -c '%a' "$hsm_device")"
[[ "$hsm_group" == "wayones-hsm" ]] || fail "HSM_DEVICE_MUST_BE_ASSIGNED_TO_WAYONES_HSM_GROUP"
hsm_mode_value=$(( 8#$hsm_mode ))
hsm_group_perm=$(( (hsm_mode_value >> 3) & 7 ))
hsm_other_perm=$(( hsm_mode_value & 7 ))
(( (hsm_group_perm & 6) == 6 )) || fail "HSM_DEVICE_GROUP_READ_WRITE_REQUIRED"
(( hsm_other_perm == 0 )) || fail "HSM_DEVICE_OTHER_ACCESS_FORBIDDEN"

systemd-analyze verify "$unit_target" || fail "SYSTEMD_TEMPLATE_VERIFY_FAILED"
systemctl daemon-reload
bash "$(dirname "${BASH_SOURCE[0]}")/wayones-peer-host-preflight.sh" "$instance" "$expected_env" "$expected_pin" "$hsm_device"

printf '%s\n' "PEER_INSTALL_PREPARED: ${instance}; binary, service identity, protected paths, systemd template and read-only host preflight are installed."
printf '%s\n' "No service was enabled or started. Complete the independently witnessed HSM and DKLs23 ceremony before any activation."
