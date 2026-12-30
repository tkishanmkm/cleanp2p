#!/usr/bin/env bash
set -euo pipefail
fail() { printf '%s\n' "PEER_TLS_CSR_BLOCKED: $1" >&2; exit 1; }
[[ "$(uname -s)" == "Linux" ]] || fail "LINUX_HOST_REQUIRED"
[[ "$EUID" -eq 0 ]] || fail "ROOT_REQUIRED"
[[ "$#" -eq 2 ]] || fail "USAGE: provision-wayones-peer-tls-csr.sh <peer-1|peer-2|peer-3> <peer-dns-name>"
instance="$1"
dns_name="$(printf '%s' "$2" | tr '[:upper:]' '[:lower:]')"
case "$instance" in peer-1|peer-2|peer-3) ;; *) fail "INVALID_PEER_INSTANCE" ;; esac
[[ "$dns_name" =~ ^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$ ]] || fail "INVALID_DNS_NAME"
[[ "$dns_name" != *".."* && "$dns_name" != *".-"* && "$dns_name" != *"-."* && "$dns_name" != *"*"* ]] || fail "INVALID_DNS_NAME_OR_WILDCARD"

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

state_dir="/var/lib/wayones-peer-$instance"
credentials_dir="/etc/wayones/custody-signer/$instance-credentials"
host_identity_marker="/etc/wayones/custody-signer/peer-host-instance"
[[ -f "$host_identity_marker" && ! -L "$host_identity_marker" && "$(stat -c '%u:%g:%a' "$host_identity_marker")" == "0:0:600" ]] || fail "HOST_PEER_IDENTITY_MARKER_MISSING_OR_INVALID"
marker_instance="$(<"$host_identity_marker")"
[[ "$marker_instance" == "$instance" && "$(wc -l < "$host_identity_marker")" -eq 1 ]] || fail "HOST_ALREADY_BOUND_TO_DIFFERENT_PEER"
[[ -d "$state_dir" && ! -L "$state_dir" ]] || fail "PEER_STATE_DIRECTORY_MISSING"
[[ "$(stat -c '%u' "$state_dir")" == "$(id -u wayones-signer)" && "$(stat -c '%a' "$state_dir")" == "700" ]] || fail "PEER_STATE_DIRECTORY_OWNER_OR_MODE_MISMATCH"
[[ -d "$credentials_dir" && ! -L "$credentials_dir" ]] || fail "PEER_CREDENTIALS_DIRECTORY_MISSING"
[[ "$(stat -c '%u' "$credentials_dir")" == "0" && "$(stat -c '%g' "$credentials_dir")" == "$(getent group wayones-signer | cut -d: -f3)" && "$(stat -c '%a' "$credentials_dir")" == "750" ]] || fail "PEER_CREDENTIALS_DIRECTORY_OWNER_OR_MODE_MISMATCH"
tls_target="$credentials_dir/tls"
[[ ! -e "$tls_target" && ! -L "$tls_target" ]] || fail "TLS_DIRECTORY_ALREADY_EXISTS_NO_OVERWRITE"
[[ -d /run && ! -L /run && "$(stat -c '%u' /run)" == "0" && "$(stat -c '%a' /run)" == "755" ]] || fail "RUN_DIRECTORY_TRUST_INVALID"
[[ "$(stat -f -c '%T' /run)" == "tmpfs" ]] || fail "RUN_TMPFS_REQUIRED"

tmp_dir="$(mktemp -d /run/wayones-peer-tls.XXXXXX)"
chmod 0700 "$tmp_dir"
staged_dir="$(mktemp -d "$credentials_dir/.tls-staging.XXXXXX")"
cleanup() { rm -rf -- "$staged_dir" "$tmp_dir"; }
trap cleanup EXIT INT TERM

cat > "$tmp_dir/openssl.cnf" <<EOF
[ req ]
prompt = no
distinguished_name = dn
req_extensions = req_ext
default_md = sha256
[ dn ]
CN = $dns_name
[ req_ext ]
subjectAltName = @alt_names
extendedKeyUsage = serverAuth
keyUsage = digitalSignature
[ alt_names ]
DNS.1 = $dns_name
EOF

openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$tmp_dir/peer-tls-key.pem" 2>/dev/null || fail "TLS_PRIVATE_KEY_GENERATION_FAILED"
chmod 0600 "$tmp_dir/peer-tls-key.pem"
openssl req -new -sha256 -key "$tmp_dir/peer-tls-key.pem" -out "$tmp_dir/peer-tls.csr" -config "$tmp_dir/openssl.cnf" 2>/dev/null || fail "TLS_CSR_GENERATION_FAILED"
openssl req -in "$tmp_dir/peer-tls.csr" -noout -verify >/dev/null 2>&1 || fail "TLS_CSR_SELF_SIGNATURE_INVALID"
openssl req -in "$tmp_dir/peer-tls.csr" -noout -text > "$tmp_dir/peer-tls-csr.txt" || fail "TLS_CSR_PARSE_FAILED"
grep -F "DNS:$dns_name" "$tmp_dir/peer-tls-csr.txt" >/dev/null || fail "TLS_CSR_SAN_MISSING"
grep -F "TLS Web Server Authentication" "$tmp_dir/peer-tls-csr.txt" >/dev/null || fail "TLS_CSR_SERVER_AUTH_EKU_MISSING"
install -o wayones-signer -g wayones-signer -m 0400 "$tmp_dir/peer-tls-key.pem" "$staged_dir/peer-tls-key.pem"
install -o root -g wayones-signer -m 0440 "$tmp_dir/peer-tls.csr" "$staged_dir/peer-tls.csr"
chown root:wayones-signer "$staged_dir"
chmod 0750 "$staged_dir"
mv -T "$staged_dir" "$tls_target"

key_fingerprint="$(openssl pkey -in "$tls_target/peer-tls-key.pem" -pubout -outform DER 2>/dev/null | sha256sum | awk '{print $1}')"
csr_fingerprint="$(sha256sum "$tls_target/peer-tls.csr" | awk '{print $1}')"
printf 'PEER_TLS_CSR_PROVISIONED: %s\n' "$instance"
printf 'PEER_TLS_DNS_SAN=%s\n' "$dns_name"
printf 'PEER_TLS_CSR_PATH=%s\n' "$tls_target/peer-tls.csr"
printf 'PEER_TLS_CSR_SHA256=%s\n' "$csr_fingerprint"
printf 'PEER_TLS_PUBLIC_KEY_SHA256=%s\n' "$key_fingerprint"
printf '%s\n' "Private TLS key remains on this host with owner wayones-signer and mode 0400. Submit only the CSR to the offline CA. No CA key or certificate was created."
