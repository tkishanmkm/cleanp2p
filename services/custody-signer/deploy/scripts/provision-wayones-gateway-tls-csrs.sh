#!/usr/bin/env bash
set -euo pipefail
umask 077

fail() { printf '%s\n' "GATEWAY_TLS_CSR_BLOCKED: $1" >&2; exit 1; }
[[ "$(uname -s)" == "Linux" ]] || fail "LINUX_HOST_REQUIRED"
[[ "$EUID" -eq 0 ]] || fail "ROOT_REQUIRED"
[[ "$#" -eq 2 ]] || fail "USAGE: provision-wayones-gateway-tls-csrs.sh <gateway-server-dns> <gateway-peer-client-dns>"

server_dns="$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')"
peer_client_dns="$(printf '%s' "$2" | tr '[:upper:]' '[:lower:]')"
validate_dns() {
  local name="$1"
  [[ "$name" =~ ^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$ ]] || return 1
  [[ "$name" != *".."* && "$name" != *".-"* && "$name" != *"-."* && "$name" != *"*"* ]]
}
validate_dns "$server_dns" || fail "GATEWAY_SERVER_DNS_INVALID"
validate_dns "$peer_client_dns" || fail "GATEWAY_PEER_CLIENT_DNS_INVALID"

script_path="$(realpath -e "$0")"
[[ -f "$script_path" && ! -L "$script_path" && "$(stat -c '%u' "$script_path")" == "0" ]] || fail "PROVISIONER_MUST_BE_ROOT_OWNED"
parent="$(dirname "$script_path")"
while [[ "$parent" != "/" ]]; do
  [[ -d "$parent" && ! -L "$parent" && "$(stat -c '%u' "$parent")" == "0" ]] || fail "PROVISIONER_PARENT_NOT_ROOT_OWNED"
  parent_mode_value=$(( 8#$(stat -c '%a' "$parent") ))
  (( (parent_mode_value & 0022) == 0 )) || fail "PROVISIONER_PARENT_GROUP_OTHER_WRITABLE"
  parent="$(dirname "$parent")"
done

command -v openssl >/dev/null 2>&1 || fail "OPENSSL_REQUIRED"
command -v install >/dev/null 2>&1 || fail "INSTALL_REQUIRED"
command -v sha256sum >/dev/null 2>&1 || fail "SHA256SUM_REQUIRED"
openssl version | grep -Eq 'OpenSSL (1\.1\.[1-9]|1\.[2-9]\.|[2-9]\.)' || fail "OPENSSL_1_1_1_OR_NEWER_REQUIRED"
id wayones-signer >/dev/null 2>&1 || fail "WAYONES_SIGNER_ACCOUNT_REQUIRED"
getent group wayones-signer >/dev/null 2>&1 || fail "WAYONES_SIGNER_GROUP_REQUIRED"
credentials_parent="/etc/wayones/custody-signer"
credentials_dir="$credentials_parent/gateway-credentials"
[[ -d "$credentials_parent" && ! -L "$credentials_parent" ]] || fail "GATEWAY_CREDENTIALS_PARENT_MISSING"
[[ "$(stat -c '%u' "$credentials_parent")" == "0" && "$(stat -c '%g' "$credentials_parent")" == "$(getent group wayones-signer | cut -d: -f3)" && "$(stat -c '%a' "$credentials_parent")" == "750" ]] || fail "GATEWAY_CREDENTIALS_PARENT_OWNER_OR_MODE_MISMATCH"
[[ ! -e "$credentials_dir" && ! -L "$credentials_dir" ]] || fail "GATEWAY_TLS_CREDENTIALS_ALREADY_EXIST_NO_OVERWRITE"
[[ -d /run && ! -L /run && "$(stat -c '%u' /run)" == "0" && "$(stat -c '%a' /run)" == "755" ]] || fail "RUN_DIRECTORY_TRUST_INVALID"
[[ "$(stat -f -c '%T' /run)" == "tmpfs" ]] || fail "RUN_TMPFS_REQUIRED"
command -v flock >/dev/null 2>&1 || fail "FLOCK_REQUIRED_FOR_HOST_ROLE_BINDING"
host_identity_marker="$credentials_parent/peer-host-instance"
host_identity_lock="/run/wayones-signer-host-role.lock"
if [[ -e "$host_identity_lock" || -L "$host_identity_lock" ]]; then
  [[ -f "$host_identity_lock" && ! -L "$host_identity_lock" && "$(stat -c '%u:%g:%a' "$host_identity_lock")" == "0:0:600" ]] || fail "HOST_ROLE_LOCK_FILE_INVALID"
fi
exec 9>>"$host_identity_lock"
flock -x 9 || fail "HOST_ROLE_LOCK_UNAVAILABLE"
if [[ -e "$host_identity_marker" || -L "$host_identity_marker" ]]; then
  [[ -f "$host_identity_marker" && ! -L "$host_identity_marker" && "$(stat -c '%u:%g:%a' "$host_identity_marker")" == "0:0:600" ]] || fail "HOST_ROLE_MARKER_INVALID"
  marker_instance="$(<"$host_identity_marker")"
  [[ "$marker_instance" == "gateway" && "$(wc -l < "$host_identity_marker")" -eq 1 ]] || fail "HOST_ALREADY_BOUND_TO_DIFFERENT_ROLE"
else
  for existing_instance in peer-1 peer-2 peer-3; do
    other_state_dir="/var/lib/wayones-peer-$existing_instance"
    other_credentials_dir="$credentials_parent/$existing_instance-credentials"
    [[ ! -e "$other_state_dir" && ! -L "$other_state_dir" ]] || fail "HOST_ALREADY_BOUND_TO_PEER_ROLE"
    [[ ! -e "$other_credentials_dir" && ! -L "$other_credentials_dir" ]] || fail "HOST_ALREADY_BOUND_TO_PEER_ROLE"
  done
  marker_stage="$(mktemp "$credentials_parent/.peer-host-instance.XXXXXX")"
  printf '%s\n' "gateway" > "$marker_stage"
  chown root:root "$marker_stage"
  chmod 0600 "$marker_stage"
  ln "$marker_stage" "$host_identity_marker" || { rm -f -- "$marker_stage"; fail "HOST_ROLE_MARKER_CREATE_FAILED"; }
  rm -f -- "$marker_stage"
fi

tmp_dir="$(mktemp -d /run/wayones-gateway-tls.XXXXXX)"
chmod 0700 "$tmp_dir"
staged_dir="$(mktemp -d "$credentials_parent/.gateway-credentials.XXXXXX")"
cleanup() { rm -rf -- "$staged_dir" "$tmp_dir"; }
trap cleanup EXIT INT TERM

make_csr() {
  local role="$1" dns="$2" eku="$3" key="$4" csr="$5" config="$6" expected_eku="$7"
  cat > "$config" <<EOF
[ req ]
prompt = no
distinguished_name = dn
req_extensions = req_ext
default_md = sha256
[ dn ]
CN = $dns
[ req_ext ]
subjectAltName = @alt_names
extendedKeyUsage = $eku
keyUsage = digitalSignature
[ alt_names ]
DNS.1 = $dns
EOF
  openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$key" 2>/dev/null || fail "$role KEY_GENERATION_FAILED"
  chmod 0600 "$key"
  openssl req -new -sha256 -key "$key" -out "$csr" -config "$config" 2>/dev/null || fail "$role CSR_GENERATION_FAILED"
  openssl req -in "$csr" -noout -verify >/dev/null 2>&1 || fail "$role CSR_SIGNATURE_INVALID"
  openssl req -in "$csr" -noout -text > "$config.txt" || fail "$role CSR_PARSE_FAILED"
  grep -F "DNS:$dns" "$config.txt" >/dev/null || fail "$role CSR_SAN_MISSING"
  grep -F "$expected_eku" "$config.txt" >/dev/null || fail "$role CSR_EKU_MISSING"
}

make_csr "GATEWAY_SERVER" "$server_dns" "serverAuth" \
  "$tmp_dir/gateway-server-key.pem" "$tmp_dir/gateway-server.csr" \
  "$tmp_dir/gateway-server.cnf" "TLS Web Server Authentication"
make_csr "GATEWAY_PEER_CLIENT" "$peer_client_dns" "clientAuth" \
  "$tmp_dir/gateway-peer-client-key.pem" "$tmp_dir/gateway-peer-client.csr" \
  "$tmp_dir/gateway-peer-client.cnf" "TLS Web Client Authentication"

install -o wayones-signer -g wayones-signer -m 0400 "$tmp_dir/gateway-server-key.pem" "$staged_dir/gateway-server-key.pem"
install -o root -g wayones-signer -m 0440 "$tmp_dir/gateway-server.csr" "$staged_dir/gateway-server.csr"
install -o wayones-signer -g wayones-signer -m 0400 "$tmp_dir/gateway-peer-client-key.pem" "$staged_dir/gateway-peer-client-key.pem"
install -o root -g wayones-signer -m 0440 "$tmp_dir/gateway-peer-client.csr" "$staged_dir/gateway-peer-client.csr"
chown root:wayones-signer "$staged_dir"
chmod 0750 "$staged_dir"
mv -T "$staged_dir" "$credentials_dir"

server_key_fingerprint="$(openssl pkey -in "$credentials_dir/gateway-server-key.pem" -pubout -outform DER 2>/dev/null | sha256sum | awk '{print $1}')"
server_csr_fingerprint="$(sha256sum "$credentials_dir/gateway-server.csr" | awk '{print $1}')"
client_key_fingerprint="$(openssl pkey -in "$credentials_dir/gateway-peer-client-key.pem" -pubout -outform DER 2>/dev/null | sha256sum | awk '{print $1}')"
client_csr_fingerprint="$(sha256sum "$credentials_dir/gateway-peer-client.csr" | awk '{print $1}')"
printf 'GATEWAY_TLS_CSRS_PROVISIONED\n'
printf 'GATEWAY_SERVER_DNS_SAN=%s\n' "$server_dns"
printf 'GATEWAY_SERVER_CSR_PATH=%s\n' "$credentials_dir/gateway-server.csr"
printf 'GATEWAY_SERVER_CSR_SHA256=%s\n' "$server_csr_fingerprint"
printf 'GATEWAY_SERVER_PUBLIC_KEY_SHA256=%s\n' "$server_key_fingerprint"
printf 'GATEWAY_PEER_CLIENT_DNS_SAN=%s\n' "$peer_client_dns"
printf 'GATEWAY_PEER_CLIENT_CSR_PATH=%s\n' "$credentials_dir/gateway-peer-client.csr"
printf 'GATEWAY_PEER_CLIENT_CSR_SHA256=%s\n' "$client_csr_fingerprint"
printf 'GATEWAY_PEER_CLIENT_PUBLIC_KEY_SHA256=%s\n' "$client_key_fingerprint"
printf '%s\n' "Key material stays on this gateway host in a root-owned mode-0750 directory. Submit only public CSRs to their separate offline CAs. No CA or certificate was created."
