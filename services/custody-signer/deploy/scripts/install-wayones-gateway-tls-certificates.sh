#!/usr/bin/env bash
set -euo pipefail
umask 077

fail() { printf '%s\n' "GATEWAY_TLS_INSTALL_BLOCKED: $1" >&2; exit 1; }
[[ "$(uname -s)" == "Linux" ]] || fail "LINUX_HOST_REQUIRED"
[[ "$EUID" -eq 0 ]] || fail "ROOT_REQUIRED"
[[ "$#" -eq 8 ]] || fail "USAGE: install-wayones-gateway-tls-certificates.sh <server-dns> <peer-client-dns> <server-chain.pem> <server-ca.pem> <peer-client-chain.pem> <peer-client-ca.pem> <worker-client-ca.pem> <peer-server-ca.pem>"

server_dns="$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')"
client_dns="$(printf '%s' "$2" | tr '[:upper:]' '[:lower:]')"
validate_dns() {
  local name="$1"
  [[ "$name" =~ ^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$ ]] &&
    [[ "$name" != *".."* && "$name" != *".-"* && "$name" != *"-."* ]]
}
validate_dns "$server_dns" || fail "GATEWAY_SERVER_DNS_INVALID"
validate_dns "$client_dns" || fail "GATEWAY_PEER_CLIENT_DNS_INVALID"

script_path="$(realpath -e "$0")"
[[ -f "$script_path" && ! -L "$script_path" && "$(stat -c '%u' "$script_path")" == "0" ]] || fail "INSTALLER_MUST_BE_ROOT_OWNED"
parent="$(dirname "$script_path")"
while [[ "$parent" != "/" ]]; do
  [[ -d "$parent" && ! -L "$parent" && "$(stat -c '%u' "$parent")" == "0" ]] || fail "INSTALLER_PARENT_NOT_ROOT_OWNED"
  mode=$(( 8#$(stat -c '%a' "$parent") ))
  (( (mode & 0022) == 0 )) || fail "INSTALLER_PARENT_GROUP_OTHER_WRITABLE"
  parent="$(dirname "$parent")"
done

for cmd in openssl install awk sha256sum; do command -v "$cmd" >/dev/null 2>&1 || fail "${cmd^^}_REQUIRED"; done
id wayones-signer >/dev/null 2>&1 || fail "WAYONES_SIGNER_ACCOUNT_REQUIRED"
getent group wayones-signer >/dev/null 2>&1 || fail "WAYONES_SIGNER_GROUP_REQUIRED"
group_id="$(getent group wayones-signer | cut -d: -f3)"
cred="/etc/wayones/custody-signer/gateway-credentials"
host_identity_marker="/etc/wayones/custody-signer/peer-host-instance"
[[ -f "$host_identity_marker" && ! -L "$host_identity_marker" && "$(stat -c '%u:%g:%a' "$host_identity_marker")" == "0:0:600" ]] || fail "HOST_ROLE_MARKER_MISSING_OR_INVALID"
marker_instance="$(<"$host_identity_marker")"
[[ "$marker_instance" == "gateway" && "$(wc -l < "$host_identity_marker")" -eq 1 ]] || fail "HOST_ALREADY_BOUND_TO_DIFFERENT_ROLE"
[[ -d "$cred" && ! -L "$cred" && "$(stat -c '%u' "$cred")" == 0 && "$(stat -c '%g' "$cred")" == "$group_id" && "$(stat -c '%a' "$cred")" == 750 ]] || fail "GATEWAY_CREDENTIALS_DIRECTORY_INVALID"
[[ ! -e "$cred/tls" && ! -L "$cred/tls" ]] || fail "GATEWAY_TLS_ARTIFACTS_ALREADY_EXIST_NO_OVERWRITE"
[[ -f "$cred/gateway-server-key.pem" && ! -L "$cred/gateway-server-key.pem" && "$(stat -c '%u:%g:%a' "$cred/gateway-server-key.pem")" == "$(id -u wayones-signer):$group_id:400" ]] || fail "GATEWAY_SERVER_PRIVATE_KEY_INVALID"
[[ -f "$cred/gateway-peer-client-key.pem" && ! -L "$cred/gateway-peer-client-key.pem" && "$(stat -c '%u:%g:%a' "$cred/gateway-peer-client-key.pem")" == "$(id -u wayones-signer):$group_id:400" ]] || fail "GATEWAY_PEER_CLIENT_PRIVATE_KEY_INVALID"

inputs=("$3" "$4" "$5" "$6" "$7" "$8")
for f in "${inputs[@]}"; do
  [[ -f "$f" && ! -L "$f" && "$(stat -c '%u' "$f")" == 0 ]] || fail "INPUT_MUST_BE_ROOT_OWNED_REGULAR_FILE"
  [[ "$(realpath -e "$f")" == "$f" ]] || fail "INPUT_PATH_NOT_CANONICAL"
  input_parent="$(dirname "$f")"
  while [[ "$input_parent" != "/" ]]; do
    [[ -d "$input_parent" && ! -L "$input_parent" && "$(stat -c '%u' "$input_parent")" == 0 ]] || fail "INPUT_PARENT_NOT_ROOT_OWNED"
    parent_mode=$(( 8#$(stat -c '%a' "$input_parent") ))
    (( (parent_mode & 0022) == 0 )) || fail "INPUT_PARENT_GROUP_OTHER_WRITABLE"
    input_parent="$(dirname "$input_parent")"
  done
  mode=$(( 8#$(stat -c '%a' "$f") ))
  (( (mode & 0022) == 0 )) || fail "INPUT_GROUP_OTHER_WRITABLE"
  [[ "$(stat -c '%s' "$f")" -le 1048576 && "$(stat -c '%s' "$f")" -gt 0 ]] || fail "INPUT_SIZE_INVALID"
done
[[ "$(stat -c '%a' "$3")" == 440 && "$(stat -c '%a' "$4")" == 440 && "$(stat -c '%a' "$5")" == 440 && "$(stat -c '%a' "$6")" == 440 && "$(stat -c '%a' "$7")" == 440 && "$(stat -c '%a' "$8")" == 440 ]] || fail "INPUT_CERTIFICATE_FILES_MUST_BE_0440"

[[ -d /run && ! -L /run && "$(stat -c '%u' /run)" == 0 && "$(stat -c '%a' /run)" == 755 && "$(stat -f -c '%T' /run)" == tmpfs ]] || fail "RUN_TMPFS_REQUIRED"
tmp="$(mktemp -d /run/wayones-gateway-cert-install.XXXXXX)"
stage="$(mktemp -d "$cred/.tls.XXXXXX")"
chmod 0700 "$tmp"
cleanup() { rm -rf -- "$tmp" "$stage"; }
trap cleanup EXIT INT TERM

extract_chain() {
  local bundle="$1" prefix="$2"
  awk -v leaf="$tmp/$prefix-leaf.pem" -v rest="$tmp/$prefix-intermediates.pem" '
    /-----BEGIN CERTIFICATE-----/ { n++; if (n == 1) out=leaf; else out=rest }
    n > 0 { print > out }
    /-----END CERTIFICATE-----/ { if (n == 1) close(leaf); else close(rest) }
    END { if (n < 1) exit 2 }
  ' "$bundle" || fail "${prefix^^}_CERTIFICATE_BUNDLE_INVALID"
  openssl x509 -in "$tmp/$prefix-leaf.pem" -noout >/dev/null 2>&1 || fail "${prefix^^}_LEAF_CERT_INVALID"
  if [[ -s "$tmp/$prefix-intermediates.pem" ]]; then
    openssl crl2pkcs7 -nocrl -certfile "$tmp/$prefix-intermediates.pem" | openssl pkcs7 -print_certs -noout >/dev/null 2>&1 || fail "${prefix^^}_INTERMEDIATE_CHAIN_INVALID"
  fi
}
validate_ca_bundle() {
  local ca="$1" prefix="$2"
  openssl crl2pkcs7 -nocrl -certfile "$ca" | openssl pkcs7 -print_certs -noout >/dev/null 2>&1 || fail "${prefix^^}_CA_BUNDLE_INVALID"
  local count
  count="$(grep -c -- '-----BEGIN CERTIFICATE-----' "$ca" || true)"
  [[ "$count" -ge 1 && "$count" -le 8 ]] || fail "${prefix^^}_CA_COUNT_INVALID"
  while IFS= read -r block; do
    [[ -n "$block" ]] || continue
    openssl x509 -in "$block" -noout -text > "$tmp/ca.txt" 2>/dev/null || fail "${prefix^^}_CA_CERT_INVALID"
    grep -F 'CA:TRUE' "$tmp/ca.txt" >/dev/null || fail "${prefix^^}_CA_BASIC_CONSTRAINTS_INVALID"
    grep -F 'Certificate Sign' "$tmp/ca.txt" >/dev/null || fail "${prefix^^}_CA_KEY_USAGE_INVALID"
    openssl verify -CAfile "$ca" "$block" >/dev/null 2>&1 || fail "${prefix^^}_CA_CHAIN_OR_EXPIRY_INVALID"
  done < <(awk -v d="$tmp" -v p="$prefix" '
    /-----BEGIN CERTIFICATE-----/ { n++; f=sprintf("%s/%s-ca-%02d.pem",d,p,n) }
    n > 0 { print > f }
    /-----END CERTIFICATE-----/ { close(f) }
    END { if (n == 0) exit 2 }
  ' "$ca" >/dev/null; for f in "$tmp/$prefix"-ca-*.pem; do printf '%s\n' "$f"; done)
}
verify_leaf() {
  local leaf="$1" intermediates="$2" ca="$3" purpose="$4" dns="$5" prefix="$6"
  openssl x509 -in "$leaf" -noout -ext subjectAltName > "$tmp/$prefix-san.txt" 2>/dev/null || fail "${prefix^^}_SAN_EXTENSION_MISSING"
  grep -F "DNS:$dns" "$tmp/$prefix-san.txt" >/dev/null || fail "${prefix^^}_EXPECTED_DNS_SAN_MISSING"
  openssl x509 -in "$leaf" -noout -ext extendedKeyUsage > "$tmp/$prefix-eku.txt" 2>/dev/null || fail "${prefix^^}_EKU_MISSING"
  if [[ "$purpose" == sslserver ]]; then
    grep -F 'TLS Web Server Authentication' "$tmp/$prefix-eku.txt" >/dev/null || fail "${prefix^^}_SERVER_AUTH_EKU_REQUIRED"
  else
    grep -F 'TLS Web Client Authentication' "$tmp/$prefix-eku.txt" >/dev/null || fail "${prefix^^}_CLIENT_AUTH_EKU_REQUIRED"
  fi
  if [[ -s "$intermediates" ]]; then
    openssl verify -CAfile "$ca" -untrusted "$intermediates" -purpose "$purpose" -verify_hostname "$dns" "$leaf" >/dev/null 2>&1 || fail "${prefix^^}_CHAIN_OR_PURPOSE_OR_HOSTNAME_INVALID"
  else
    openssl verify -CAfile "$ca" -purpose "$purpose" -verify_hostname "$dns" "$leaf" >/dev/null 2>&1 || fail "${prefix^^}_CHAIN_OR_PURPOSE_OR_HOSTNAME_INVALID"
  fi
}
key_matches() {
  local key="$1" cert="$2" prefix="$3"
  local a b
  a="$(openssl pkey -in "$key" -pubout -outform DER 2>/dev/null | sha256sum | awk '{print $1}')" || fail "${prefix^^}_PRIVATE_KEY_PARSE_FAILED"
  b="$(openssl x509 -in "$cert" -pubkey -noout 2>/dev/null | openssl pkey -pubin -outform DER 2>/dev/null | sha256sum | awk '{print $1}')" || fail "${prefix^^}_CERT_PUBLIC_KEY_PARSE_FAILED"
  [[ -n "$a" && "$a" == "$b" ]] || fail "${prefix^^}_CERTIFICATE_PRIVATE_KEY_MISMATCH"
}

extract_chain "$3" server
extract_chain "$5" peer-client
validate_ca_bundle "$4" server
validate_ca_bundle "$6" peer-client
validate_ca_bundle "$7" worker-client
validate_ca_bundle "$8" peer-server

# Each TLS trust role must use an independent CA certificate set.
# Compare decoded X.509 fingerprints, not PEM formatting.
assert_distinct_ca_bundles() {
  local labels=("server" "peer-client" "worker-client" "peer-server") label cert fingerprint
  declare -A seen=()
  for label in "${labels[@]}"; do
    for cert in "$tmp/$label"-ca-*.pem; do
      [[ -f "$cert" ]] || fail "CA_CERTIFICATE_SET_EMPTY"
      fingerprint="$(openssl x509 -in "$cert" -noout -fingerprint -sha256 | sed 's/^[^=]*=//;s/://g' | tr '[:upper:]' '[:lower:]')" || fail "CA_FINGERPRINT_FAILED"
      [[ "$fingerprint" =~ ^[0-9a-f]{64}$ ]] || fail "CA_FINGERPRINT_INVALID"
      [[ ! -v seen[$fingerprint] ]] || fail "CA_TRUST_ROLES_NOT_INDEPENDENT"
      seen[$fingerprint]="$label"
    done
  done
}
assert_distinct_ca_bundles
verify_leaf "$tmp/server-leaf.pem" "$tmp/server-intermediates.pem" "$4" sslserver "$server_dns" gateway-server
verify_leaf "$tmp/peer-client-leaf.pem" "$tmp/peer-client-intermediates.pem" "$6" sslclient "$client_dns" gateway-peer-client
key_matches "$cred/gateway-server-key.pem" "$tmp/server-leaf.pem" gateway-server
key_matches "$cred/gateway-peer-client-key.pem" "$tmp/peer-client-leaf.pem" gateway-peer-client

install -d -o root -g wayones-signer -m 0750 "$stage/tls"
install -o root -g wayones-signer -m 0440 "$3" "$stage/tls/gateway-server-chain.pem"
install -o root -g wayones-signer -m 0440 "$4" "$stage/tls/gateway-server-ca.pem"
install -o root -g wayones-signer -m 0440 "$5" "$stage/tls/gateway-peer-client-chain.pem"
install -o root -g wayones-signer -m 0440 "$6" "$stage/tls/gateway-peer-client-ca.pem"
install -o root -g wayones-signer -m 0440 "$7" "$stage/tls/worker-client-ca.pem"
install -o root -g wayones-signer -m 0440 "$8" "$stage/tls/peer-server-ca.pem"
cat "$5" "$cred/gateway-peer-client-key.pem" > "$stage/tls/gateway-peer-client-identity.pem"
chown wayones-signer:wayones-signer "$stage/tls/gateway-peer-client-identity.pem"
chmod 0400 "$stage/tls/gateway-peer-client-identity.pem"
chown root:wayones-signer "$stage/tls"
chmod 0750 "$stage/tls"
mv -T "$stage/tls" "$cred/tls"
rmdir "$stage"

printf 'GATEWAY_TLS_CERTIFICATES_INSTALLED_AND_VERIFIED\n'
printf 'CUSTODY_GATEWAY_TLS_CERT_PEM=%s\n' "$cred/tls/gateway-server-chain.pem"
printf 'CUSTODY_GATEWAY_TLS_KEY_PEM=%s\n' "$cred/gateway-server-key.pem"
printf 'CUSTODY_GATEWAY_TLS_CLIENT_CA_PEM=%s\n' "$cred/tls/worker-client-ca.pem"
printf 'CUSTODY_PEER_CLIENT_IDENTITY_PEM=%s\n' "$cred/tls/gateway-peer-client-identity.pem"
printf 'CUSTODY_PEER_CA_CERT_PEM=%s\n' "$cred/tls/peer-server-ca.pem"
printf 'GATEWAY_PEER_CLIENT_CA_FOR_PEER_HOSTS=%s\n' "$cred/tls/gateway-peer-client-ca.pem"
printf 'GATEWAY_SERVER_CA_FOR_CLOUDFLARE_VPC=%s\n' "$cred/tls/gateway-server-ca.pem"
printf '%s\n' 'Worker-client CA and peer-server CA are installed as separate trust roots. The peer-side gateway-client CA remains gateway-peer-client-ca.pem. No service was started.'

