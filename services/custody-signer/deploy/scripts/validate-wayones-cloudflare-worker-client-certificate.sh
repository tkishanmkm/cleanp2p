#!/usr/bin/env bash
set -euo pipefail
umask 077

fail() { printf '%s\n' "WORKER_MTLS_CERT_BLOCKED: $1" >&2; exit 1; }
[[ "$(uname -s)" == "Linux" ]] || fail "LINUX_HOST_REQUIRED"
[[ "$EUID" -eq 0 ]] || fail "ROOT_REQUIRED"
[[ "$#" -eq 3 ]] || fail "USAGE: validate-wayones-cloudflare-worker-client-certificate.sh <worker-client-dns-san> <signed-leaf-chain.pem> <worker-client-ca-bundle.pem>"

dns="$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')"
[[ "$dns" =~ ^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$ ]] || fail "WORKER_CLIENT_DNS_INVALID"
[[ "$dns" != *".."* && "$dns" != *".-"* && "$dns" != *"-."* && "$dns" != *"*"* ]] || fail "WORKER_CLIENT_DNS_INVALID"
[[ "$dns" != *[!a-z0-9.-]* ]] || fail "WORKER_CLIENT_DNS_INVALID"
for cmd in openssl awk grep stat realpath sha256sum install; do command -v "$cmd" >/dev/null 2>&1 || fail "${cmd^^}_REQUIRED"; done

run_key="/run/wayones-cloudflare-worker-client/worker-client-key.pem"
[[ -d /run && ! -L /run && "$(stat -c '%u:%a' /run)" == "0:755" && "$(stat -f -c '%T' /run)" == tmpfs ]] || fail "RUN_TMPFS_REQUIRED"
[[ -d "$(dirname "$run_key")" && ! -L "$(dirname "$run_key")" && "$(stat -c '%u:%a' "$(dirname "$run_key")")" == "0:700" ]] || fail "WORKER_KEY_DIRECTORY_INVALID"
[[ -f "$run_key" && ! -L "$run_key" && "$(stat -c '%u:%g:%a' "$run_key")" == "0:0:400" ]] || fail "WORKER_PRIVATE_KEY_FILE_INVALID"
[[ -f "$2" && ! -L "$2" && "$(stat -c '%u:%a' "$2")" == "0:440" && "$(realpath -e "$2")" == "$2" ]] || fail "SIGNED_CERTIFICATE_INPUT_INVALID"
[[ -f "$3" && ! -L "$3" && "$(stat -c '%u:%a' "$3")" == "0:440" && "$(realpath -e "$3")" == "$3" ]] || fail "WORKER_CA_INPUT_INVALID"
for f in "$2" "$3"; do [[ "$(stat -c '%s' "$f")" -gt 0 && "$(stat -c '%s' "$f")" -le 1048576 ]] || fail "CERTIFICATE_INPUT_SIZE_INVALID"; done

tmp="$(mktemp -d /run/wayones-worker-client-verify.XXXXXX)"
chmod 0700 "$tmp"
cleanup() { rm -rf -- "$tmp"; }
trap cleanup EXIT INT TERM

awk -v leaf="$tmp/leaf.pem" -v rest="$tmp/intermediates.pem" '
  /-----BEGIN CERTIFICATE-----/ { n++; if (n == 1) out=leaf; else out=rest }
  n > 0 { print > out }
  /-----END CERTIFICATE-----/ { if (n == 1) close(leaf); else close(rest) }
  END { if (n < 1) exit 2 }
' "$2" || fail "SIGNED_CERTIFICATE_BUNDLE_INVALID"
openssl x509 -in "$tmp/leaf.pem" -noout >/dev/null 2>&1 || fail "LEAF_CERTIFICATE_INVALID"
openssl crl2pkcs7 -nocrl -certfile "$3" | openssl pkcs7 -print_certs -noout >/dev/null 2>&1 || fail "WORKER_CA_BUNDLE_INVALID"
ca_count="$(grep -c -- '-----BEGIN CERTIFICATE-----' "$3" || true)"
[[ "$ca_count" -ge 1 && "$ca_count" -le 8 ]] || fail "WORKER_CA_COUNT_INVALID"
awk -v d="$tmp" '
  /-----BEGIN CERTIFICATE-----/ { n++; f=sprintf("%s/worker-ca-%02d.pem",d,n) }
  n > 0 { print > f }
  /-----END CERTIFICATE-----/ { close(f) }
  END { if (n == 0) exit 2 }
' "$3" || fail "WORKER_CA_BUNDLE_INVALID"
for ca_cert in "$tmp"/worker-ca-*.pem; do
  openssl x509 -in "$ca_cert" -noout -text > "$tmp/worker-ca.txt" 2>/dev/null || fail "WORKER_CA_CERTIFICATE_INVALID"
  grep -F 'CA:TRUE' "$tmp/worker-ca.txt" >/dev/null || fail "WORKER_CA_BASIC_CONSTRAINTS_INVALID"
  grep -F 'Certificate Sign' "$tmp/worker-ca.txt" >/dev/null || fail "WORKER_CA_KEY_USAGE_INVALID"
  openssl verify -CAfile "$3" "$ca_cert" >/dev/null 2>&1 || fail "WORKER_CA_CHAIN_OR_EXPIRY_INVALID"
done

openssl x509 -in "$tmp/leaf.pem" -noout -ext subjectAltName > "$tmp/san.txt" 2>/dev/null || fail "WORKER_CLIENT_SAN_MISSING"
grep -F "DNS:$dns" "$tmp/san.txt" >/dev/null || fail "WORKER_CLIENT_SAN_MISMATCH"
# Require exactly one SAN entry: no additional DNS, IP, URI, or wildcard identities.
san_value="$(sed '1d' "$tmp/san.txt" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')"
[[ "$san_value" == "dns:$dns" ]] || fail "WORKER_CLIENT_SAN_SCOPE_TOO_BROAD"
openssl x509 -in "$tmp/leaf.pem" -noout -ext extendedKeyUsage > "$tmp/eku.txt" 2>/dev/null || fail "WORKER_CLIENT_EKU_MISSING"
grep -F 'TLS Web Client Authentication' "$tmp/eku.txt" >/dev/null || fail "WORKER_CLIENT_AUTH_EKU_REQUIRED"
if grep -F 'TLS Web Server Authentication' "$tmp/eku.txt" >/dev/null; then fail "WORKER_CLIENT_SERVER_AUTH_EKU_FORBIDDEN"; fi
openssl x509 -in "$tmp/leaf.pem" -noout -ext keyUsage > "$tmp/ku.txt" 2>/dev/null || fail "WORKER_CLIENT_KEY_USAGE_MISSING"
grep -F 'Digital Signature' "$tmp/ku.txt" >/dev/null || fail "WORKER_CLIENT_DIGITAL_SIGNATURE_REQUIRED"
if grep -F 'Certificate Sign' "$tmp/ku.txt" >/dev/null; then fail "WORKER_CLIENT_CA_KEY_USAGE_FORBIDDEN"; fi

if [[ -s "$tmp/intermediates.pem" ]]; then
  openssl crl2pkcs7 -nocrl -certfile "$tmp/intermediates.pem" | openssl pkcs7 -print_certs -noout >/dev/null 2>&1 || fail "WORKER_CLIENT_INTERMEDIATE_CHAIN_INVALID"
  openssl verify -CAfile "$3" -untrusted "$tmp/intermediates.pem" -purpose sslclient -verify_hostname "$dns" "$tmp/leaf.pem" >/dev/null 2>&1 || fail "WORKER_CLIENT_CHAIN_OR_PURPOSE_OR_HOSTNAME_INVALID"
else
  openssl verify -CAfile "$3" -purpose sslclient -verify_hostname "$dns" "$tmp/leaf.pem" >/dev/null 2>&1 || fail "WORKER_CLIENT_CHAIN_OR_PURPOSE_OR_HOSTNAME_INVALID"
fi

key_fp="$(openssl pkey -in "$run_key" -pubout -outform DER 2>/dev/null | sha256sum | awk '{print $1}')" || fail "WORKER_PRIVATE_KEY_PARSE_FAILED"
cert_fp="$(openssl x509 -in "$tmp/leaf.pem" -pubkey -noout 2>/dev/null | openssl pkey -pubin -outform DER 2>/dev/null | sha256sum | awk '{print $1}')" || fail "WORKER_CERT_PUBLIC_KEY_PARSE_FAILED"
[[ -n "$key_fp" && "$key_fp" == "$cert_fp" ]] || fail "WORKER_CERTIFICATE_PRIVATE_KEY_MISMATCH"

leaf_fp="$(openssl x509 -in "$tmp/leaf.pem" -noout -fingerprint -sha256 | sed 's/^[^=]*=//;s/://g' | tr '[:upper:]' '[:lower:]')"
not_after="$(openssl x509 -in "$tmp/leaf.pem" -noout -enddate | cut -d= -f2)"
issuer="$(openssl x509 -in "$tmp/leaf.pem" -noout -issuer -nameopt RFC2253 | sed 's/^issuer=//')"
printf 'WORKER_CLIENT_CERTIFICATE_VALIDATED\n'
printf 'WORKER_CLIENT_DNS_SAN=%s\n' "$dns"
printf 'WORKER_CLIENT_LEAF_SHA256=%s\n' "$leaf_fp"
printf 'WORKER_CLIENT_NOT_AFTER=%s\n' "$not_after"
printf 'WORKER_CLIENT_ISSUER=%s\n' "$issuer"
printf 'WORKER_CLIENT_PUBLIC_KEY_SHA256=%s\n' "$key_fp"
printf '%s\n' 'The signed leaf chain and local private key match. Upload only after independent CA approval to the intended Cloudflare account as a custom mTLS leaf (ca=false). Keep the private key file on this trusted host until upload verification, then securely remove the tmpfs directory. This validator performs no upload and prints no private key material.'
