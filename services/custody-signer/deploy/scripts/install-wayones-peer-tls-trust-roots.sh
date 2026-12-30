#!/usr/bin/env bash
set -euo pipefail
umask 077

fail() { printf '%s\n' "PEER_TLS_TRUST_INSTALL_BLOCKED: $1" >&2; exit 1; }
[[ "$(uname -s)" == "Linux" ]] || fail "LINUX_HOST_REQUIRED"
[[ "$EUID" -eq 0 ]] || fail "ROOT_REQUIRED"
[[ "$#" -eq 2 ]] || fail "USAGE: install-wayones-peer-tls-trust-roots.sh <gateway-peer-client-ca.pem> <peer-server-ca.pem>"

script_path="$(realpath -e "$0")"
[[ -f "$script_path" && ! -L "$script_path" && "$(stat -c '%u' "$script_path")" == 0 ]] || fail "INSTALLER_MUST_BE_ROOT_OWNED"
parent="$(dirname "$script_path")"
while [[ "$parent" != "/" ]]; do
  [[ -d "$parent" && ! -L "$parent" && "$(stat -c '%u' "$parent")" == 0 ]] || fail "INSTALLER_PARENT_NOT_ROOT_OWNED"
  mode=$(( 8#$(stat -c '%a' "$parent") ))
  (( (mode & 0022) == 0 )) || fail "INSTALLER_PARENT_GROUP_OTHER_WRITABLE"
  parent="$(dirname "$parent")"
done

for cmd in openssl install awk sha256sum; do command -v "$cmd" >/dev/null 2>&1 || fail "${cmd^^}_REQUIRED"; done
getent group wayones-signer >/dev/null 2>&1 || fail "WAYONES_SIGNER_GROUP_REQUIRED"
base="/etc/wayones/custody-signer"
host_identity_marker="$base/peer-host-instance"
[[ -f "$host_identity_marker" && ! -L "$host_identity_marker" && "$(stat -c '%u:%g:%a' "$host_identity_marker")" == "0:0:600" ]] || fail "HOST_ROLE_MARKER_MISSING_OR_INVALID"
marker_instance="$(<"$host_identity_marker")"
case "$marker_instance" in peer-1|peer-2|peer-3) ;; *) fail "HOST_ALREADY_BOUND_TO_DIFFERENT_ROLE" ;; esac
[[ "$(wc -l < "$host_identity_marker")" -eq 1 ]] || fail "HOST_ROLE_MARKER_INVALID"
tls_dir="$base/tls"
[[ -d /etc && ! -L /etc && "$(stat -c '%u:%g:%a' /etc)" == "0:0:755" ]] || fail "ETC_DIRECTORY_TRUST_INVALID"
[[ -d /etc/wayones && ! -L /etc/wayones && "$(stat -c '%u:%g:%a' /etc/wayones)" == "0:0:755" ]] || fail "WAYONES_DIRECTORY_TRUST_INVALID"
group_id="$(getent group wayones-signer | cut -d: -f3)"
[[ -d "$base" && ! -L "$base" && "$(stat -c '%u:%g:%a' "$base")" == "0:$group_id:750" ]] || fail "CUSTODY_SIGNER_DIRECTORY_TRUST_INVALID"
[[ ! -e "$tls_dir" && ! -L "$tls_dir" ]] || fail "PEER_TLS_DIRECTORY_ALREADY_EXISTS_NO_OVERWRITE"

inputs=("$1" "$2")
for f in "${inputs[@]}"; do
  [[ -f "$f" && ! -L "$f" && "$(stat -c '%u' "$f")" == 0 ]] || fail "CA_INPUT_MUST_BE_ROOT_OWNED_REGULAR_FILE"
  [[ "$(realpath -e "$f")" == "$f" ]] || fail "CA_INPUT_PATH_NOT_CANONICAL"
  input_parent="$(dirname "$f")"
  while [[ "$input_parent" != "/" ]]; do
    [[ -d "$input_parent" && ! -L "$input_parent" && "$(stat -c '%u' "$input_parent")" == 0 ]] || fail "CA_INPUT_PARENT_NOT_ROOT_OWNED"
    parent_mode=$(( 8#$(stat -c '%a' "$input_parent") ))
    (( (parent_mode & 0022) == 0 )) || fail "CA_INPUT_PARENT_GROUP_OTHER_WRITABLE"
    input_parent="$(dirname "$input_parent")"
  done
  [[ "$(stat -c '%a' "$f")" == 440 ]] || fail "CA_INPUT_MUST_BE_MODE_0440"
  [[ "$(stat -c '%s' "$f")" -gt 0 && "$(stat -c '%s' "$f")" -le 1048576 ]] || fail "CA_INPUT_SIZE_INVALID"
done

[[ -d /run && ! -L /run && "$(stat -c '%u' /run)" == 0 && "$(stat -c '%a' /run)" == 755 && "$(stat -f -c '%T' /run)" == tmpfs ]] || fail "RUN_TMPFS_REQUIRED"
tmp="$(mktemp -d /run/wayones-peer-ca-install.XXXXXX)"
stage="$(mktemp -d "$base/.tls.XXXXXX")"
chmod 0700 "$tmp"
cleanup() { rm -rf -- "$tmp" "$stage"; }
trap cleanup EXIT INT TERM

validate_ca() {
  local ca="$1" prefix="$2" count
  openssl crl2pkcs7 -nocrl -certfile "$ca" | openssl pkcs7 -print_certs -noout >/dev/null 2>&1 || fail "${prefix^^}_CA_BUNDLE_INVALID"
  count="$(grep -c -- '-----BEGIN CERTIFICATE-----' "$ca" || true)"
  [[ "$count" -ge 1 && "$count" -le 8 ]] || fail "${prefix^^}_CA_COUNT_INVALID"
  awk -v d="$tmp" -v p="$prefix" '
    /-----BEGIN CERTIFICATE-----/ { n++; f=sprintf("%s/%s-ca-%02d.pem",d,p,n) }
    n > 0 { print > f }
    /-----END CERTIFICATE-----/ { close(f) }
    END { if (n == 0) exit 2 }
  ' "$ca" || fail "${prefix^^}_CA_SPLIT_FAILED"
  for cert in "$tmp/$prefix"-ca-*.pem; do
    openssl x509 -in "$cert" -noout -text > "$tmp/ca.txt" 2>/dev/null || fail "${prefix^^}_CA_CERT_INVALID"
    grep -F 'CA:TRUE' "$tmp/ca.txt" >/dev/null || fail "${prefix^^}_CA_BASIC_CONSTRAINTS_INVALID"
    grep -F 'Certificate Sign' "$tmp/ca.txt" >/dev/null || fail "${prefix^^}_CA_KEY_USAGE_INVALID"
    openssl verify -CAfile "$ca" "$cert" >/dev/null 2>&1 || fail "${prefix^^}_CA_CHAIN_OR_EXPIRY_INVALID"
  done
  openssl verify -CAfile "$ca" "$ca" >/dev/null 2>&1 || fail "${prefix^^}_CA_CHAIN_OR_EXPIRY_INVALID"
}
validate_ca "$1" gateway-client
validate_ca "$2" peer-server

# Peer server trust and gateway client trust must never share a CA certificate.
assert_distinct_peer_ca_bundles() {
  local labels=("gateway-client" "peer-server") label cert fingerprint
  declare -A seen=()
  for label in "${labels[@]}"; do
    for cert in "$tmp/$label"-ca-*.pem; do
      [[ -f "$cert" ]] || fail "CA_CERTIFICATE_SET_EMPTY"
      fingerprint="$(openssl x509 -in "$cert" -noout -fingerprint -sha256 | sed 's/^[^=]*=//;s/://g' | tr '[:upper:]' '[:lower:]')" || fail "CA_FINGERPRINT_FAILED"
      [[ "$fingerprint" =~ ^[0-9a-f]{64}$ ]] || fail "CA_FINGERPRINT_INVALID"
      [[ ! -v seen[$fingerprint] ]] || fail "PEER_CA_TRUST_ROLES_NOT_INDEPENDENT"
      seen[$fingerprint]="$label"
    done
  done
}
assert_distinct_peer_ca_bundles

install -o root -g root -m 0644 "$1" "$stage/gateway-client-ca.pem"
install -o root -g root -m 0644 "$2" "$stage/peer-server-ca.pem"
chown root:wayones-signer "$stage"
chmod 0750 "$stage"
mv -T "$stage" "$tls_dir"
rmdir "$stage"

gateway_fp="$(sha256sum "$tls_dir/gateway-client-ca.pem" | awk '{print $1}')"
peer_fp="$(sha256sum "$tls_dir/peer-server-ca.pem" | awk '{print $1}')"
printf 'PEER_TLS_TRUST_ROOTS_INSTALLED_AND_VERIFIED\n'
printf 'CUSTODY_PEER_TLS_CLIENT_CA_PEM=%s\n' "$tls_dir/gateway-client-ca.pem"
printf 'CUSTODY_PEER_TLS_SERVER_CA_PEM=%s\n' "$tls_dir/peer-server-ca.pem"
printf 'GATEWAY_CLIENT_CA_SHA256=%s\n' "$gateway_fp"
printf 'PEER_SERVER_CA_SHA256=%s\n' "$peer_fp"
printf '%s\n' 'Only public trust roots were installed. No private key was copied and no service was started.'