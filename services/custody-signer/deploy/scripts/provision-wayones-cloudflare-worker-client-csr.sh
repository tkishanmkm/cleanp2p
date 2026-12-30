#!/usr/bin/env bash
set -euo pipefail
umask 077

fail() { printf '%s\n' "WORKER_MTLS_CSR_BLOCKED: $1" >&2; exit 1; }
[[ "$(uname -s)" == "Linux" ]] || fail "LINUX_HOST_REQUIRED"
[[ "$EUID" -eq 0 ]] || fail "ROOT_REQUIRED"
[[ "$#" -eq 1 ]] || fail "USAGE: provision-wayones-cloudflare-worker-client-csr.sh <worker-client-dns-san>"

dns="$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')"
[[ "$dns" =~ ^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$ ]] || fail "WORKER_CLIENT_DNS_INVALID"
[[ "$dns" != *".."* && "$dns" != *".-"* && "$dns" != *"-."* && "$dns" != *"*"* ]] || fail "WORKER_CLIENT_DNS_INVALID"
[[ "$dns" != *[!a-z0-9.-]* ]] || fail "WORKER_CLIENT_DNS_INVALID"

for cmd in openssl install sha256sum; do command -v "$cmd" >/dev/null 2>&1 || fail "${cmd^^}_REQUIRED"; done
openssl version | grep -Eq 'OpenSSL (1\.1\.[1-9]|1\.[2-9]\.|[2-9]\.)' || fail "OPENSSL_1_1_1_OR_NEWER_REQUIRED"
[[ -d /run && ! -L /run && "$(stat -c '%u' /run)" == "0" && "$(stat -c '%a' /run)" == "755" ]] || fail "RUN_DIRECTORY_TRUST_INVALID"
[[ "$(stat -f -c '%T' /run)" == "tmpfs" ]] || fail "RUN_TMPFS_REQUIRED"

out="/run/wayones-cloudflare-worker-client"
[[ ! -e "$out" && ! -L "$out" ]] || fail "OUTPUT_ALREADY_EXISTS_NO_OVERWRITE"
install -d -o root -g root -m 0700 "$out"
tmp="$(mktemp -d /run/wayones-worker-client-csr.XXXXXX)"
chmod 0700 "$tmp"
cleanup() { rm -rf -- "$tmp"; }
trap cleanup EXIT INT TERM

cat > "$tmp/worker-client.cnf" <<EOF
[ req ]
prompt = no
distinguished_name = dn
req_extensions = req_ext
default_md = sha256
[ dn ]
CN = $dns
[ req_ext ]
subjectAltName = @alt_names
extendedKeyUsage = clientAuth
keyUsage = digitalSignature
[ alt_names ]
DNS.1 = $dns
EOF

openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$tmp/worker-client-key.pem" 2>/dev/null || fail "KEY_GENERATION_FAILED"
openssl req -new -sha256 -key "$tmp/worker-client-key.pem" -out "$tmp/worker-client.csr" -config "$tmp/worker-client.cnf" 2>/dev/null || fail "CSR_GENERATION_FAILED"
openssl req -in "$tmp/worker-client.csr" -noout -verify >/dev/null 2>&1 || fail "CSR_SIGNATURE_INVALID"
openssl req -in "$tmp/worker-client.csr" -noout -text > "$tmp/csr-inspection.txt" || fail "CSR_PARSE_FAILED"
grep -F "DNS:$dns" "$tmp/csr-inspection.txt" >/dev/null || fail "CSR_SAN_MISSING"
grep -F "TLS Web Client Authentication" "$tmp/csr-inspection.txt" >/dev/null || fail "CSR_CLIENT_AUTH_EKU_MISSING"

install -o root -g root -m 0400 "$tmp/worker-client-key.pem" "$out/worker-client-key.pem"
install -o root -g root -m 0440 "$tmp/worker-client.csr" "$out/worker-client.csr"
key_fingerprint="$(openssl pkey -in "$out/worker-client-key.pem" -pubout -outform DER 2>/dev/null | sha256sum | awk '{print $1}')"
csr_fingerprint="$(sha256sum "$out/worker-client.csr" | awk '{print $1}')"
printf 'WORKER_CLIENT_MTLS_CSR_PROVISIONED\n'
printf 'WORKER_CLIENT_DNS_SAN=%s\n' "$dns"
printf 'WORKER_CLIENT_CSR_PATH=%s\n' "$out/worker-client.csr"
printf 'WORKER_CLIENT_CSR_SHA256=%s\n' "$csr_fingerprint"
printf 'WORKER_CLIENT_PUBLIC_KEY_SHA256=%s\n' "$key_fingerprint"
printf '%s\n' "Private key remains root-only on tmpfs at $out/worker-client-key.pem. Submit only the CSR to the dedicated Worker-client CA. After the signed leaf is verified and uploaded to Cloudflare's dedicated mTLS certificate resource, remove the local key directory and verify the resource by read-only GET. No CA or certificate was created."
