#!/bin/sh
# Read-only Linux host validation for the native WAYONES custody gateway.
set -eu
fail() { printf '%s\n' "GATEWAY_HOST_PREFLIGHT_FAIL:$1" >&2; exit 1; }
pass() { printf '%s\n' "GATEWAY_HOST_PREFLIGHT_OK:$1"; }
[ "$(id -u)" -eq 0 ] || fail "ROOT_REQUIRED"
[ "$(uname -s)" = "Linux" ] || fail "LINUX_REQUIRED"

env_file=/etc/wayones/custody-signer/gateway.env
unit=/etc/systemd/system/wayones-custody-gateway.service
binary=/opt/wayones/bin/wayones-custody-signer
host_role_marker=/etc/wayones/custody-signer/peer-host-instance
hmac_source=/etc/wayones/credentials/gateway-hmac-secret
gateway_key_source=/etc/wayones/credentials/gateway-ed25519-key
service_user=wayones-signer
service_group=wayones-signer

assert_no_group_other_write() {
  mode=$1
  case "$mode" in
    [0-7][0-7][0-7]) permissions=$mode ;;
    [0-7][0-7][0-7][0-7]) permissions=${mode#?} ;;
    *) fail "FILE_MODE_INVALID" ;;
  esac
  group_other=$(printf '%s' "$permissions" | sed 's/.*\(..\)$/\1/')
  group_perm=${group_other%?}
  other_perm=${group_other#?}
  case "$group_perm:$other_perm" in
    [2367]:*|*:[2367]) fail "GROUP_OR_OTHER_WRITE_PERMISSION" ;;
  esac
}
assert_canonical_path() {
  case "$1" in /*) ;; *) fail "ABSOLUTE_PATH_REQUIRED" ;; esac
  resolved=$(realpath -e -- "$1" 2>/dev/null) || fail "PATH_NOT_RESOLVABLE"
  [ "$resolved" = "$1" ] || fail "SYMLINK_OR_NONCANONICAL_PATH_FORBIDDEN"
}
assert_secure_parent_chain() {
  directory=$(dirname "$1")
  while [ "$directory" != "/" ]; do
    [ -d "$directory" ] && [ ! -L "$directory" ] || fail "SENSITIVE_PARENT_DIRECTORY_INVALID"
    [ "$(stat -c '%u' "$directory")" = "0" ] || fail "SENSITIVE_PARENT_DIRECTORY_NOT_ROOT_OWNED"
    assert_no_group_other_write "$(stat -c '%a' "$directory")"
    directory=$(dirname "$directory")
  done
}
assert_root_file() {
  file=$1
  mode=$2
  [ -f "$file" ] && [ ! -L "$file" ] || fail "ROOT_FILE_MISSING_OR_SYMLINK"
  [ "$(stat -c '%u:%a' "$file")" = "0:$mode" ] || fail "ROOT_FILE_OWNERSHIP_OR_MODE_INVALID"
  assert_canonical_path "$file"
  assert_secure_parent_chain "$file"
}

for file in "$env_file" "$hmac_source" "$gateway_key_source" "$unit" "$binary" "$host_role_marker"; do
  assert_canonical_path "$file"
  assert_secure_parent_chain "$file"
done
assert_root_file "$env_file" 600
assert_root_file "$hmac_source" 600
assert_root_file "$gateway_key_source" 600
assert_root_file "$host_role_marker" 600
for root_only_file in "$env_file" "$hmac_source" "$gateway_key_source" "$unit" "$host_role_marker"; do
  [ "$(stat -c '%g' "$root_only_file")" = "0" ] || fail "ROOT_ONLY_FILE_GROUP_INVALID"
done
[ "$(stat -c '%g' "$host_role_marker")" = "0" ] || fail "HOST_ROLE_MARKER_GROUP_INVALID"
marker_role=$(cat "$host_role_marker")
[ "$marker_role" = "gateway" ] && [ "$(wc -l < "$host_role_marker")" -eq 1 ] || fail "HOST_ROLE_MARKER_NOT_GATEWAY"

[ -f "$binary" ] && [ ! -L "$binary" ] && [ -x "$binary" ] || fail "GATEWAY_BINARY_MISSING_OR_NOT_EXECUTABLE"
[ "$(stat -c '%u' "$binary")" = "0" ] || fail "GATEWAY_BINARY_NOT_ROOT_OWNED"
[ "$(stat -c '%G:%a' "$binary")" = "$service_group:750" ] || fail "GATEWAY_BINARY_GROUP_OR_MODE_INVALID"
assert_root_file "$unit" 644

id "$service_user" >/dev/null 2>&1 || fail "GATEWAY_SERVICE_USER_MISSING"
getent group "$service_group" >/dev/null 2>&1 || fail "GATEWAY_SERVICE_GROUP_MISSING"
[ "$(id -gn "$service_user")" = "$service_group" ] || fail "GATEWAY_SERVICE_PRIMARY_GROUP_MISMATCH"
[ "$(getent passwd "$service_user" | cut -d: -f7)" = "/usr/sbin/nologin" ] || fail "GATEWAY_SERVICE_LOGIN_SHELL_NOT_LOCKED"
if id -nG "$service_user" | tr ' ' '\n' | grep -Fxq wayones-hsm; then
  fail "GATEWAY_MUST_NOT_HAVE_HSM_GROUP"
fi

# EnvironmentFile is parsed by systemd, not by a shell. Enforce one plain
# NAME=value assignment per setting so duplicate keys cannot override a pin.
awk '
  /^[[:space:]]*$/ || /^[[:space:]]*#/ { next }
  {
    line=$0
    sub(/^[[:space:]]+/, "", line)
    if (line !~ /^[A-Za-z_][A-Za-z0-9_]*=/) exit 1
    name=line
    sub(/=.*/, "", name)
    if (seen[name]++) exit 1
  }
' "$env_file" || fail "GATEWAY_ENV_FILE_MALFORMED_OR_DUPLICATE_ASSIGNMENT"

require_env_line() {
  expected=$1
  code=$2
  key=$(printf '%s' "$expected" | cut -d= -f1)
  awk -v key="$key" -v expected="$expected" '
    /^[[:space:]]*$/ || /^[[:space:]]*#/ { next }
    {
      line=$0
      sub(/^[[:space:]]+/, "", line)
      name=line
      sub(/=.*/, "", name)
      if (name == key) {
        count++
        if (line != expected) mismatch=1
      }
    }
    END { exit (count == 1 && !mismatch ? 0 : 1) }
  ' "$env_file" || fail "$code"
}
require_env_line "CUSTODY_ENV=production" "GATEWAY_ENVIRONMENT_MUST_BE_PRODUCTION"
require_env_line "CUSTODY_GATEWAY_LISTEN=0.0.0.0:9443" "GATEWAY_LISTEN_BINDING_MISMATCH"
require_env_line "CUSTODY_GATEWAY_STATE_DB=/var/lib/wayones-signer/gateway-state.db" "GATEWAY_STATE_DB_PATH_MISMATCH"
require_env_line "CUSTODY_GATEWAY_TLS_CERT_PEM=/etc/wayones/custody-signer/gateway-credentials/tls/gateway-server-chain.pem" "GATEWAY_TLS_CERT_PATH_MISMATCH"
require_env_line "CUSTODY_GATEWAY_TLS_KEY_PEM=/etc/wayones/custody-signer/gateway-credentials/gateway-server-key.pem" "GATEWAY_TLS_KEY_PATH_MISMATCH"
require_env_line "CUSTODY_GATEWAY_TLS_CLIENT_CA_PEM=/etc/wayones/custody-signer/gateway-credentials/tls/worker-client-ca.pem" "GATEWAY_WORKER_CA_PATH_MISMATCH"
require_env_line "CUSTODY_PEER_CA_CERT_PEM=/etc/wayones/custody-signer/gateway-credentials/tls/peer-server-ca.pem" "GATEWAY_PEER_CA_PATH_MISMATCH"
require_env_line "CUSTODY_PEER_CLIENT_IDENTITY_PEM=/etc/wayones/custody-signer/gateway-credentials/tls/gateway-peer-client-identity.pem" "GATEWAY_PEER_CLIENT_IDENTITY_PATH_MISMATCH"
require_env_line "CUSTODY_THRESHOLD=2" "GATEWAY_THRESHOLD_MUST_BE_TWO"
if grep -Eq '^[[:space:]]*(CUSTODY_SIGNER_HMAC_SECRET(_HEX|_FILE)?|CUSTODY_GATEWAY_ED25519_KEY(_HEX|_FILE)?)[[:space:]]*=' "$env_file"; then
  fail "GATEWAY_SECRET_MUST_USE_SYSTEMD_CREDENTIAL"
fi
if grep -Eq '^[[:space:]]*CUSTODY_ALLOW_INSECURE_LOOPBACK[[:space:]]*=[[:space:]]*true' "$env_file"; then
  fail "INSECURE_LOOPBACK_FORBIDDEN"
fi

for file in \
  /etc/wayones/custody-signer/gateway-credentials/tls/gateway-server-chain.pem \
  /etc/wayones/custody-signer/gateway-credentials/tls/worker-client-ca.pem \
  /etc/wayones/custody-signer/gateway-credentials/tls/peer-server-ca.pem; do
  assert_root_file "$file" 440
  [ "$(stat -c '%g' "$file")" = "$(getent group "$service_group" | cut -d: -f3)" ] || fail "GATEWAY_PUBLIC_TLS_FILE_GROUP_INVALID"
done
for file in \
  /etc/wayones/custody-signer/gateway-credentials/gateway-server-key.pem \
  /etc/wayones/custody-signer/gateway-credentials/tls/gateway-peer-client-identity.pem; do
  [ -f "$file" ] && [ ! -L "$file" ] || fail "GATEWAY_PRIVATE_TLS_FILE_MISSING"
  [ "$(stat -c '%u:%g:%a' "$file")" = "$(id -u "$service_user"):$(getent group "$service_group" | cut -d: -f3):400" ] || fail "GATEWAY_PRIVATE_TLS_FILE_OWNER_OR_MODE_INVALID"
  assert_canonical_path "$file"
  assert_secure_parent_chain "$file"
done

state_dir=/var/lib/wayones-signer
[ -d "$state_dir" ] && [ ! -L "$state_dir" ] || fail "GATEWAY_STATE_DIRECTORY_MISSING"
[ "$(stat -c '%u:%g:%a' "$state_dir")" = "$(id -u "$service_user"):$(getent group "$service_group" | cut -d: -f3):700" ] || fail "GATEWAY_STATE_DIRECTORY_OWNER_OR_MODE_INVALID"
state_db="$state_dir/gateway-state.db"
if [ -e "$state_db" ] || [ -L "$state_db" ]; then
  [ -f "$state_db" ] && [ ! -L "$state_db" ] || fail "GATEWAY_STATE_DATABASE_INVALID"
  [ "$(stat -c '%u:%a' "$state_db")" = "$(id -u "$service_user"):600" ] || fail "GATEWAY_STATE_DATABASE_OWNER_OR_MODE_INVALID"
fi

require_unit_line() {
  expected=$1
  code=$2
  section=${3:-Service}
  awk -v wanted_section="$section" -v expected="$expected" '
    /^\[[^]]+\]$/ { current=substr($0, 2, length($0)-2); next }
    current == wanted_section && $0 == expected { count++ }
    END { exit (count == 1 ? 0 : 1) }
  ' "$unit" || fail "$code"
}
require_unit_line "Type=simple" "SYSTEMD_SERVICE_TYPE_MISMATCH"
require_unit_line "User=$service_user" "SYSTEMD_SERVICE_USER_MISMATCH"
require_unit_line "Group=$service_group" "SYSTEMD_SERVICE_GROUP_MISMATCH"
require_unit_line "WorkingDirectory=/var/lib/wayones-signer" "SYSTEMD_WORKING_DIRECTORY_MISMATCH"
require_unit_line "StateDirectory=wayones-signer" "SYSTEMD_STATE_DIRECTORY_MISMATCH"
require_unit_line "StateDirectoryMode=0700" "SYSTEMD_STATE_DIRECTORY_MODE_MISMATCH"
require_unit_line "UMask=0077" "SYSTEMD_UMASK_MISMATCH"
require_unit_line "LimitCORE=0" "SYSTEMD_CORE_DUMP_LIMIT_MISSING"
require_unit_line "EnvironmentFile=/etc/wayones/custody-signer/gateway.env" "SYSTEMD_ENV_FILE_MISMATCH"
require_unit_line "LoadCredential=signer-hmac-secret:/etc/wayones/credentials/gateway-hmac-secret" "SYSTEMD_HMAC_CREDENTIAL_SOURCE_MISMATCH"
require_unit_line "LoadCredential=gateway-ed25519-key:/etc/wayones/credentials/gateway-ed25519-key" "SYSTEMD_GATEWAY_KEY_CREDENTIAL_SOURCE_MISMATCH"
require_unit_line "Environment=CUSTODY_SIGNER_HMAC_SECRET_FILE=%d/signer-hmac-secret" "SYSTEMD_HMAC_CREDENTIAL_INJECTION_MISMATCH"
require_unit_line "Environment=CUSTODY_GATEWAY_ED25519_KEY_FILE=%d/gateway-ed25519-key" "SYSTEMD_GATEWAY_KEY_CREDENTIAL_INJECTION_MISMATCH"
require_unit_line "ExecStartPre=/opt/wayones/bin/wayones-custody-signer gateway --preflight" "GATEWAY_PREFLIGHT_HOOK_MISSING"
require_unit_line "ExecStart=/opt/wayones/bin/wayones-custody-signer gateway" "GATEWAY_EXECUTABLE_MISMATCH"
require_unit_line "NoNewPrivileges=true" "SYSTEMD_NO_NEW_PRIVILEGES_MISSING"
require_unit_line "CapabilityBoundingSet=" "SYSTEMD_CAPABILITY_BOUNDARY_MISSING"
require_unit_line "AmbientCapabilities=" "SYSTEMD_AMBIENT_CAPABILITIES_NOT_EMPTY"
require_unit_line "ProtectSystem=strict" "SYSTEMD_PROTECT_SYSTEM_MISSING"
require_unit_line "ProtectHome=true" "SYSTEMD_PROTECT_HOME_MISSING"
require_unit_line "PrivateTmp=true" "SYSTEMD_PRIVATE_TMP_MISSING"
require_unit_line "PrivateDevices=true" "SYSTEMD_PRIVATE_DEVICES_MISSING"
require_unit_line "ProtectKernelTunables=true" "SYSTEMD_KERNEL_TUNABLES_PROTECTION_MISSING"
require_unit_line "ProtectKernelModules=true" "SYSTEMD_KERNEL_MODULES_PROTECTION_MISSING"
require_unit_line "ProtectControlGroups=true" "SYSTEMD_CGROUP_PROTECTION_MISSING"
require_unit_line "ProtectClock=true" "SYSTEMD_CLOCK_PROTECTION_MISSING"
require_unit_line "ProtectHostname=true" "SYSTEMD_HOSTNAME_PROTECTION_MISSING"
require_unit_line "ProtectProc=invisible" "SYSTEMD_PROC_PROTECTION_MISSING"
require_unit_line "ProcSubset=pid" "SYSTEMD_PROC_SUBSET_MISSING"
require_unit_line "RestrictSUIDSGID=true" "SYSTEMD_SUID_SGID_RESTRICTION_MISSING"
require_unit_line "LockPersonality=true" "SYSTEMD_PERSONALITY_LOCK_MISSING"
require_unit_line "RestrictRealtime=true" "SYSTEMD_REALTIME_RESTRICTION_MISSING"
require_unit_line "RestrictNamespaces=true" "SYSTEMD_NAMESPACE_RESTRICTION_MISSING"
require_unit_line "RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6" "SYSTEMD_ADDRESS_FAMILY_RESTRICTION_MISSING"
require_unit_line "SystemCallArchitectures=native" "SYSTEMD_SYSCALL_ARCH_RESTRICTION_MISSING"
require_unit_line "Restart=on-failure" "SYSTEMD_RESTART_POLICY_MISMATCH"
require_unit_line "RestartSec=5s" "SYSTEMD_RESTART_DELAY_MISMATCH"
require_unit_line "TimeoutStopSec=30s" "SYSTEMD_STOP_TIMEOUT_MISMATCH"
require_unit_line "WantedBy=multi-user.target" "SYSTEMD_INSTALL_TARGET_MISMATCH" Install

systemd_version=$(systemd --version 2>/dev/null | awk 'NR==1 {print $2}')
case "$systemd_version" in ''|*[!0-9]*) fail "SYSTEMD_VERSION_UNREADABLE" ;; esac
[ "$systemd_version" -ge 247 ] || fail "SYSTEMD_247_OR_NEWER_REQUIRED"
command -v systemd-analyze >/dev/null 2>&1 || fail "SYSTEMD_ANALYZE_REQUIRED"
systemd-analyze verify "$unit" >/dev/null 2>&1 || fail "SYSTEMD_UNIT_VERIFY_FAILED"
service=wayones-custody-gateway.service
fragment=$(systemctl show "$service" --property=FragmentPath --value 2>/dev/null) || fail "SYSTEMD_EFFECTIVE_UNIT_UNAVAILABLE"
[ "$fragment" = "$unit" ] || fail "SYSTEMD_EFFECTIVE_FRAGMENT_MISMATCH"
dropins=$(systemctl show "$service" --property=DropInPaths --value 2>/dev/null) || fail "SYSTEMD_DROPIN_QUERY_FAILED"
[ -z "$dropins" ] || fail "SYSTEMD_DROPIN_OVERRIDES_FORBIDDEN"
effective_user=$(systemctl show "$service" --property=User --value 2>/dev/null) || fail "SYSTEMD_EFFECTIVE_USER_QUERY_FAILED"
[ "$effective_user" = "$service_user" ] || fail "SYSTEMD_EFFECTIVE_USER_MISMATCH"
effective_group=$(systemctl show "$service" --property=Group --value 2>/dev/null) || fail "SYSTEMD_EFFECTIVE_GROUP_QUERY_FAILED"
[ "$effective_group" = "$service_group" ] || fail "SYSTEMD_EFFECTIVE_GROUP_MISMATCH"
pass "SYSTEMD_UNIT_VALID"
pass "GATEWAY_CREDENTIAL_SOURCES_PROTECTED"
pass "GATEWAY_MTLS_FILES_PROTECTED"
pass "GATEWAY_STATE_PATH_PROTECTED"
pass "GATEWAY_HOST_STATIC_CHECKS_COMPLETE"
printf '%s\n' "NEXT: allow systemd ExecStartPre to run the Rust gateway --preflight; only activate after independent release approval."
