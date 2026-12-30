#!/bin/sh
# Read-only Linux host validation for one WAYONES custody peer.
# Usage: sudo wayones-peer-host-preflight.sh <instance> <env-file> <pin-file> <hsm-device>
set -eu
fail() { printf '%s\n' "PREFLIGHT_FAIL:$1" >&2; exit 1; }
pass() { printf '%s\n' "PREFLIGHT_OK:$1"; }
[ "$(id -u)" -eq 0 ] || fail "ROOT_REQUIRED"
[ "$(uname -s)" = "Linux" ] || fail "LINUX_REQUIRED"
[ "$#" -eq 4 ] || fail "USAGE_INSTANCE_ENV_PIN_HSM_REQUIRED"
instance=$1; env_file=$2; pin_file=$3; hsm_device=$4
case "$instance" in peer-1|peer-2|peer-3) ;; *) fail "INVALID_PEER_INSTANCE" ;; esac
expected_env_file="/etc/wayones/custody-signer/${instance}.env"
expected_pin_file="/etc/wayones/credentials/${instance}-pkcs11-pin"
[ "$env_file" = "$expected_env_file" ] || fail "INSTANCE_ENV_FILE_BINDING_MISMATCH"
[ "$pin_file" = "$expected_pin_file" ] || fail "INSTANCE_PIN_FILE_BINDING_MISMATCH"
assert_canonical_path() {
  case "$1" in /*) ;; *) fail "ABSOLUTE_PATH_REQUIRED" ;; esac
  resolved=$(realpath -e -- "$1" 2>/dev/null) || fail "PATH_NOT_RESOLVABLE"
  [ "$resolved" = "$1" ] || fail "SYMLINK_OR_NONCANONICAL_PATH_FORBIDDEN"
}
assert_canonical_path "$env_file"
assert_canonical_path "$pin_file"
binary=/opt/wayones/bin/wayones-custody-signer
unit=/etc/systemd/system/wayones-custody-peer@.service
host_identity_marker=/etc/wayones/custody-signer/peer-host-instance
service_user=wayones-signer; service_group=wayones-signer; hsm_group=wayones-hsm
assert_canonical_path "$binary"
assert_canonical_path "$unit"
assert_canonical_path "$hsm_device"
[ -f "$binary" ] && [ ! -L "$binary" ] || fail "SIGNER_BINARY_MISSING_OR_SYMLINK"
[ -x "$binary" ] || fail "SIGNER_BINARY_NOT_EXECUTABLE"
[ "$(stat -c '%G' "$binary")" = "$service_group" ] || fail "SIGNER_BINARY_GROUP_MISMATCH"
[ "$(stat -c '%a' "$binary")" = "750" ] || fail "SIGNER_BINARY_MODE_MUST_BE_0750"
[ -f "$unit" ] && [ ! -L "$unit" ] || fail "SYSTEMD_UNIT_MISSING_OR_SYMLINK"
[ -f "$env_file" ] && [ ! -L "$env_file" ] || fail "ENV_FILE_MISSING_OR_SYMLINK"
[ -f "$pin_file" ] && [ ! -L "$pin_file" ] || fail "PIN_CREDENTIAL_MISSING_OR_SYMLINK"
[ -c "$hsm_device" ] || [ -b "$hsm_device" ] || fail "HSM_DEVICE_NOT_FOUND"
id "$service_user" >/dev/null 2>&1 || fail "SERVICE_USER_MISSING"
getent group "$service_group" >/dev/null 2>&1 || fail "SERVICE_GROUP_MISSING"
getent group "$hsm_group" >/dev/null 2>&1 || fail "HSM_GROUP_MISSING"
require_single_unit_line() {
  expected=$1
  code=$2
  section=${3:-Service}
  awk -v wanted_section="$section" -v expected="$expected" '
    /^\[[^]]+\]$/ { current=substr($0, 2, length($0)-2); next }
    current == wanted_section && $0 == expected { count++ }
    END { exit (count == 1 ? 0 : 1) }
  ' "$unit" || fail "$code"
}
require_single_unit_line "Type=simple" "SYSTEMD_SERVICE_TYPE_MISMATCH"
require_single_unit_line "User=$service_user" "SYSTEMD_SERVICE_USER_MISMATCH"
require_single_unit_line "Group=$service_group" "SYSTEMD_SERVICE_GROUP_MISMATCH"
require_single_unit_line "SupplementaryGroups=$hsm_group" "SYSTEMD_HSM_GROUP_GRANT_MISSING"
require_single_unit_line "WorkingDirectory=/var/lib/wayones-peer-%i" "SYSTEMD_WORKING_DIRECTORY_MISMATCH"
require_single_unit_line "StateDirectory=wayones-peer-%i" "SYSTEMD_STATE_DIRECTORY_MISMATCH"
require_single_unit_line "StateDirectoryMode=0700" "SYSTEMD_STATE_DIRECTORY_MODE_MISMATCH"
require_single_unit_line "UMask=0077" "SYSTEMD_UMASK_MISMATCH"
require_single_unit_line "LimitCORE=0" "SYSTEMD_CORE_DUMP_LIMIT_MISSING"
require_single_unit_line "EnvironmentFile=/etc/wayones/custody-signer/%i.env" "SYSTEMD_ENV_FILE_MISMATCH"
require_single_unit_line "LoadCredential=pkcs11-user-pin:/etc/wayones/credentials/%i-pkcs11-pin" "SYSTEMD_PIN_CREDENTIAL_SOURCE_MISMATCH"
require_single_unit_line "Environment=WAYONES_PKCS11_USER_PIN_FILE=%d/pkcs11-user-pin" "SYSTEMD_PIN_CREDENTIAL_INJECTION_MISMATCH"
require_single_unit_line "ExecStartPre=/opt/wayones/bin/wayones-custody-signer peer --preflight" "SIGNER_PREFLIGHT_HOOK_MISSING"
require_single_unit_line "ExecStart=/opt/wayones/bin/wayones-custody-signer peer" "SIGNER_EXECUTABLE_MISMATCH"
require_single_unit_line "NoNewPrivileges=true" "SYSTEMD_NO_NEW_PRIVILEGES_MISSING"
require_single_unit_line "ProtectSystem=strict" "SYSTEMD_PROTECT_SYSTEM_MISSING"
require_single_unit_line "ProtectHome=true" "SYSTEMD_PROTECT_HOME_MISSING"
require_single_unit_line "PrivateDevices=no" "SYSTEMD_PRIVATE_DEVICES_POLICY_MISMATCH"
require_single_unit_line "WantedBy=multi-user.target" "SYSTEMD_INSTALL_TARGET_MISMATCH" Install
require_single_unit_line "CapabilityBoundingSet=" "SYSTEMD_CAPABILITY_BOUNDARY_MISSING"
require_single_unit_line "PrivateTmp=true" "SYSTEMD_PRIVATE_TMP_MISSING"
require_single_unit_line "ProtectKernelTunables=true" "SYSTEMD_KERNEL_TUNABLES_PROTECTION_MISSING"
require_single_unit_line "ProtectKernelModules=true" "SYSTEMD_KERNEL_MODULES_PROTECTION_MISSING"
require_single_unit_line "ProtectControlGroups=true" "SYSTEMD_CGROUP_PROTECTION_MISSING"
require_single_unit_line "ProtectClock=true" "SYSTEMD_CLOCK_PROTECTION_MISSING"
require_single_unit_line "ProtectHostname=true" "SYSTEMD_HOSTNAME_PROTECTION_MISSING"
require_single_unit_line "ProtectProc=invisible" "SYSTEMD_PROC_PROTECTION_MISSING"
require_single_unit_line "ProcSubset=pid" "SYSTEMD_PROC_SUBSET_MISSING"
require_single_unit_line "RestrictSUIDSGID=true" "SYSTEMD_SUID_SGID_RESTRICTION_MISSING"
require_single_unit_line "LockPersonality=true" "SYSTEMD_PERSONALITY_LOCK_MISSING"
require_single_unit_line "RestrictRealtime=true" "SYSTEMD_REALTIME_RESTRICTION_MISSING"
require_single_unit_line "RestrictNamespaces=true" "SYSTEMD_NAMESPACE_RESTRICTION_MISSING"
require_single_unit_line "RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6" "SYSTEMD_ADDRESS_FAMILY_RESTRICTION_MISSING"
require_single_unit_line "SystemCallArchitectures=native" "SYSTEMD_SYSCALL_ARCH_RESTRICTION_MISSING"
require_single_unit_line "Restart=on-failure" "SYSTEMD_RESTART_POLICY_MISMATCH"
require_single_unit_line "RestartSec=5s" "SYSTEMD_RESTART_DELAY_MISMATCH"
require_single_unit_line "TimeoutStopSec=30s" "SYSTEMD_STOP_TIMEOUT_MISMATCH"
systemd_version=$(systemd --version 2>/dev/null | awk 'NR==1 {print $2}')
case "$systemd_version" in ''|*[!0-9]*) fail "SYSTEMD_VERSION_UNREADABLE" ;; esac
[ "$systemd_version" -ge 247 ] || fail "SYSTEMD_247_OR_NEWER_REQUIRED"
if grep -Eq '^[[:space:]]*WAYONES_PKCS11_USER_PIN[[:space:]]*=' "$env_file"; then fail "INLINE_PKCS11_PIN_FORBIDDEN"; fi
if grep -Eq '^[[:space:]]*WAYONES_PKCS11_USER_PIN_FILE[[:space:]]*=' "$env_file"; then fail "PIN_FILE_MUST_USE_SYSTEMD_CREDENTIAL"; fi
case "$instance" in peer-1) expected_party=1 ;; peer-2) expected_party=2 ;; peer-3) expected_party=3 ;; esac
awk -v expected="WAYONES_PKCS11_PEER_INDEX=$expected_party" '
  $0 == expected { count++ }
  /^WAYONES_PKCS11_PEER_INDEX[[:space:]]*=/ && $0 != expected { mismatch=1 }
  END { exit (count == 1 && !mismatch ? 0 : 1) }
' "$env_file" || fail "PKCS11_PEER_INDEX_BINDING_MISMATCH"
assert_secure_parent_chain() {
  directory=$(dirname "$1")
  while [ "$directory" != "/" ]; do
    [ -d "$directory" ] && [ ! -L "$directory" ] || fail "SENSITIVE_PARENT_DIRECTORY_INVALID"
    [ "$(stat -c '%u' "$directory")" = "0" ] || fail "SENSITIVE_PARENT_DIRECTORY_NOT_ROOT_OWNED"
    assert_no_group_other_write "$(stat -c '%a' "$directory")"
    directory=$(dirname "$directory")
  done
}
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
for path in "$env_file" "$pin_file" "$unit" "$binary" "$host_identity_marker"; do
  assert_secure_parent_chain "$path"
  [ "$(stat -c '%u' "$path")" = "0" ] || fail "ROOT_OWNERSHIP_REQUIRED"
  assert_no_group_other_write "$(stat -c '%a' "$path")"
done
[ -f "$host_identity_marker" ] && [ ! -L "$host_identity_marker" ] || fail "HOST_PEER_IDENTITY_MARKER_MISSING_OR_INVALID"
[ "$(stat -c '%u:%g:%a' "$host_identity_marker")" = "0:0:600" ] || fail "HOST_PEER_IDENTITY_MARKER_PERMISSIONS_INVALID"
marker_instance=$(cat "$host_identity_marker")
[ "$marker_instance" = "$instance" ] && [ "$(wc -l < "$host_identity_marker")" -eq 1 ] || fail "HOST_ALREADY_BOUND_TO_DIFFERENT_PEER"
[ "$(stat -c '%a' "$env_file")" = "600" ] || fail "ENV_FILE_MUST_BE_MODE_0600"
[ "$(stat -c '%a' "$pin_file")" = "600" ] || fail "PIN_CREDENTIAL_MUST_BE_MODE_0600"
grep -Fq 'LoadCredential=pkcs11-user-pin:' "$unit" || fail "SYSTEMD_LOADCREDENTIAL_MISSING"
grep -Fq 'ExecStartPre=/opt/wayones/bin/wayones-custody-signer peer --preflight' "$unit" || fail "SIGNER_PREFLIGHT_HOOK_MISSING"
grep -Fq 'LimitCORE=0' "$unit" || fail "CORE_DUMP_LIMIT_MISSING"
systemd-analyze verify "$unit" >/dev/null 2>&1 || fail "SYSTEMD_UNIT_VERIFY_FAILED"
service="wayones-custody-peer@${instance}.service"
fragment=$(systemctl show "$service" --property=FragmentPath --value 2>/dev/null) || fail "SYSTEMD_EFFECTIVE_UNIT_UNAVAILABLE"
[ "$fragment" = "$unit" ] || fail "SYSTEMD_EFFECTIVE_FRAGMENT_MISMATCH"
dropins=$(systemctl show "$service" --property=DropInPaths --value 2>/dev/null) || fail "SYSTEMD_DROPIN_QUERY_FAILED"
[ -z "$dropins" ] || fail "SYSTEMD_DROPIN_OVERRIDES_FORBIDDEN"
effective_user=$(systemctl show "$service" --property=User --value 2>/dev/null) || fail "SYSTEMD_EFFECTIVE_USER_QUERY_FAILED"
[ "$effective_user" = "$service_user" ] || fail "SYSTEMD_EFFECTIVE_USER_MISMATCH"
effective_group=$(systemctl show "$service" --property=Group --value 2>/dev/null) || fail "SYSTEMD_EFFECTIVE_GROUP_QUERY_FAILED"
[ "$effective_group" = "$service_group" ] || fail "SYSTEMD_EFFECTIVE_GROUP_MISMATCH"
effective_supplementary_groups=$(systemctl show "$service" --property=SupplementaryGroups --value 2>/dev/null) || fail "SYSTEMD_EFFECTIVE_SUPPLEMENTARY_GROUPS_QUERY_FAILED"
case " $effective_supplementary_groups " in *" $hsm_group "*) ;; *) fail "SYSTEMD_EFFECTIVE_HSM_GROUP_MISSING" ;; esac
pass "SYSTEMD_UNIT_VALID"
[ "$(stat -c '%u' "$hsm_device")" = "0" ] || fail "HSM_DEVICE_MUST_BE_ROOT_OWNED"
[ "$(stat -c '%G' "$hsm_device")" = "$hsm_group" ] || fail "HSM_DEVICE_GROUP_MISMATCH"
hsm_mode=$(stat -c '%a' "$hsm_device")
case "$hsm_mode" in
  *[!0-7]*) fail "HSM_DEVICE_MODE_INVALID" ;;
esac
hsm_group_bits=$(stat -c '%a' "$hsm_device" | awk '{print substr($0,length($0)-1,1)}')
hsm_other_bits=$(stat -c '%a' "$hsm_device" | awk '{print substr($0,length($0),1)}')
case "$hsm_group_bits" in 6|7) ;; *) fail "HSM_DEVICE_GROUP_READ_WRITE_REQUIRED" ;; esac
case "$hsm_other_bits" in 0) ;; *) fail "HSM_DEVICE_OTHER_ACCESS_FORBIDDEN" ;; esac
pass "HSM_DEVICE_ACCESS_POLICY"
pass "PEER_HOST_STATIC_CHECKS_COMPLETE"
printf '%s\n' "NEXT: start selected peer service only after independent key ceremony and release approval."
