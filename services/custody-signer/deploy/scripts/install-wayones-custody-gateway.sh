#!/usr/bin/env bash
set -euo pipefail
umask 077
fail() { printf '%s\n' "GATEWAY_INSTALL_BLOCKED: $1" >&2; exit 1; }
[[ "$(uname -s)" == "Linux" ]] || fail "LINUX_HOST_REQUIRED"
[[ "$EUID" -eq 0 ]] || fail "ROOT_REQUIRED"
[[ "$#" -eq 1 ]] || fail "USAGE: install-wayones-custody-gateway.sh <release-binary>"
source_binary="$1"
service_user=wayones-signer
service_group=wayones-signer
env_file=/etc/wayones/custody-signer/gateway.env
hmac_source=/etc/wayones/credentials/gateway-hmac-secret
gateway_key_source=/etc/wayones/credentials/gateway-ed25519-key
host_role_marker=/etc/wayones/custody-signer/peer-host-instance
unit_target=/etc/systemd/system/wayones-custody-gateway.service
binary_target=/opt/wayones/bin/wayones-custody-signer
host_preflight_source="$(dirname "$0")/wayones-gateway-host-preflight.sh"
host_preflight_target=/opt/wayones/bin/wayones-gateway-host-preflight.sh

assert_root_trusted_file() {
  file="$1"
  [[ -f "$file" && ! -L "$file" ]] || fail "TRUSTED_RELEASE_FILE_INVALID"
  [[ "$(stat -c '%u' "$file")" == "0" ]] || fail "TRUSTED_RELEASE_FILE_NOT_ROOT_OWNED"
  file_mode=$(( 8#$(stat -c '%a' "$file") ))
  (( (file_mode & 0022) == 0 )) || fail "TRUSTED_RELEASE_FILE_GROUP_OTHER_WRITABLE"
  [[ "$(realpath -e "$file")" == "$file" ]] || fail "TRUSTED_RELEASE_FILE_PATH_NOT_CANONICAL"
  parent="$(dirname "$file")"
  while [[ "$parent" != "/" ]]; do
    [[ -d "$parent" && ! -L "$parent" ]] || fail "TRUSTED_RELEASE_PARENT_INVALID"
    [[ "$(stat -c '%u' "$parent")" == "0" ]] || fail "TRUSTED_RELEASE_PARENT_NOT_ROOT_OWNED"
    mode=$(( 8#$(stat -c '%a' "$parent") ))
    (( (mode & 0022) == 0 )) || fail "TRUSTED_RELEASE_PARENT_GROUP_OTHER_WRITABLE"
    parent="$(dirname "$parent")"
  done
}
assert_root_trusted_file "$0"
assert_root_trusted_file "$source_binary"
assert_root_trusted_file "$host_preflight_source"
unit_source="$(dirname "$0")/../systemd/wayones-custody-gateway.service"
unit_source="$(realpath -e "$unit_source")"
assert_root_trusted_file "$unit_source"
[[ -x "$source_binary" ]] || fail "RELEASE_BINARY_NOT_EXECUTABLE"
id "$service_user" >/dev/null 2>&1 || fail "GATEWAY_SERVICE_USER_MISSING"
getent group "$service_group" >/dev/null 2>&1 || fail "GATEWAY_SERVICE_GROUP_MISSING"
[[ "$(id -gn "$service_user")" == "$service_group" ]] || fail "GATEWAY_SERVICE_PRIMARY_GROUP_MISMATCH"
[[ "$(getent passwd "$service_user" | cut -d: -f7)" == "/usr/sbin/nologin" ]] || fail "GATEWAY_SERVICE_LOGIN_SHELL_NOT_LOCKED"
if id -nG "$service_user" | tr ' ' '\n' | grep -Fxq wayones-hsm; then fail "GATEWAY_MUST_NOT_HAVE_HSM_GROUP"; fi
for file in "$env_file" "$hmac_source" "$gateway_key_source" "$host_role_marker"; do
  [[ -f "$file" && ! -L "$file" ]] || fail "GATEWAY_CONFIGURATION_OR_CREDENTIAL_MISSING"
  [[ "$(stat -c '%u:%a' "$file")" == "0:600" ]] || fail "GATEWAY_CONFIGURATION_OR_CREDENTIAL_OWNER_OR_MODE_INVALID"
done
[[ "$(stat -c '%g' "$host_role_marker")" == "0" && "$(<"$host_role_marker")" == "gateway" && "$(wc -l < "$host_role_marker")" -eq 1 ]] || fail "HOST_ROLE_MARKER_NOT_GATEWAY"
[[ "$(stat -c '%u' "$source_binary")" == "0" ]] || fail "RELEASE_BINARY_MUST_BE_ROOT_OWNED"

ensure_directory() {
  path="$1"; owner="$2"; group="$3"; mode="$4"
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
ensure_directory /opt/wayones/bin root "$service_group" 750
ensure_directory /etc/systemd/system root root 755
ensure_directory /var/lib root root 755
ensure_directory /var/lib/wayones-signer "$service_user" "$service_group" 700
ensure_directory /etc/wayones/credentials root root 700
ensure_directory /etc/wayones/custody-signer root "$service_group" 750
ensure_directory /etc/wayones/custody-signer/gateway-credentials root "$service_group" 750
ensure_directory /etc/wayones/custody-signer/gateway-credentials/tls root "$service_group" 750

if [[ -e "$binary_target" || -L "$binary_target" ]]; then
  [[ -f "$binary_target" && ! -L "$binary_target" ]] || fail "EXISTING_GATEWAY_BINARY_INVALID"
  [[ "$(stat -c '%u:%g:%a' "$binary_target")" == "0:$(getent group "$service_group" | cut -d: -f3):750" ]] || fail "EXISTING_GATEWAY_BINARY_OWNER_OR_MODE_INVALID"
  cmp -s "$source_binary" "$binary_target" || fail "GATEWAY_BINARY_UPDATE_REQUIRES_CONTROLLED_MAINTENANCE"
else
  install -o root -g "$service_group" -m 0750 "$source_binary" "$binary_target"
fi
if [[ -e "$unit_target" || -L "$unit_target" ]]; then
  [[ -f "$unit_target" && ! -L "$unit_target" ]] || fail "EXISTING_GATEWAY_SYSTEMD_UNIT_INVALID"
  [[ "$(stat -c '%u:%g:%a' "$unit_target")" == "0:0:644" ]] || fail "EXISTING_GATEWAY_SYSTEMD_UNIT_OWNER_OR_MODE_INVALID"
  cmp -s "$unit_source" "$unit_target" || fail "GATEWAY_SYSTEMD_UNIT_UPDATE_REQUIRES_CONTROLLED_MAINTENANCE"
else
  install -o root -g root -m 0644 "$unit_source" "$unit_target"
fi
if [[ -e "$host_preflight_target" || -L "$host_preflight_target" ]]; then
  [[ -f "$host_preflight_target" && ! -L "$host_preflight_target" ]] || fail "EXISTING_GATEWAY_HOST_PREFLIGHT_INVALID"
  [[ "$(stat -c '%u:%g:%a' "$host_preflight_target")" == "0:0:755" ]] || fail "EXISTING_GATEWAY_HOST_PREFLIGHT_OWNER_OR_MODE_INVALID"
  cmp -s "$host_preflight_source" "$host_preflight_target" || fail "GATEWAY_HOST_PREFLIGHT_UPDATE_REQUIRES_CONTROLLED_MAINTENANCE"
else
  install -o root -g root -m 0755 "$host_preflight_source" "$host_preflight_target"
fi
systemd-analyze verify "$unit_target" || fail "SYSTEMD_UNIT_VERIFY_FAILED"
systemctl daemon-reload
/bin/sh "$host_preflight_target"
printf '%s\n' "GATEWAY_INSTALL_PREPARED: binary, systemd unit, credential bindings, protected state path and static host preflight are installed."
printf '%s\n' "No service was enabled or started. The Rust gateway --preflight runs as systemd ExecStartPre; activate only after independent mTLS and release approval."
