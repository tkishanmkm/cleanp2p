#!/usr/bin/env bash
set -euo pipefail
umask 077

fail() { printf '%s\n' "POLICY_HSM_TLS_INSTALL_BLOCKED: $1" >&2; exit 1; }
[[ "$(uname -s)" == "Linux" ]] || fail "LINUX_HOST_REQUIRED"
[[ "$EUID" -eq 0 ]] || fail "ROOT_REQUIRED"
[[ "$#" -eq 5 ]] || fail "USAGE: install-wayones-policy-hsm-bridge-tls.sh <server-dns> <server-chain.pem> <server-ca.pem> <server-key.pem> <attestor-client-ca.pem>"

server_dns="$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')"
[[ "$server_dns" =~ ^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$ ]] &&
  [[ "$server_dns" != *".."* && "$server_dns" != *".-"* && "$server_dns" != *"-."* ]] || fail "SERVER_DNS_INVALID"

script_path="$(realpath -e "$0")"
[[ -f "$script_path" && ! -L "$script_path" && "$(stat -c '%u' "$script_path")" == 0 ]] || fail "INSTALLER_MUST_BE_ROOT_OWNED"
parent="$(dirname "$script_path")"
while [[ "$parent" != "/" ]]; do
  [[ -d "$parent" && ! -L "$parent" && "$(stat -c '%u' "$parent")" == 0 ]] || fail "INSTALLER_PARENT_NOT_ROOT_OWNED"
  mode=$(( 8#$(stat -c '%a' "$parent") ))
  (( (mode & 0022) == 0 )) || fail "INSTALLER_PARENT_GROUP_OTHER_WRITABLE"
  parent="$(dirname "$parent")"
done

for cmd in openssl install awk sha256sum getent; do command -v "$cmd" >/dev/null 2>&1 || fail "${cmd^^}_REQUIRED"; done
getent group wayones-hsm >/dev/null 2>&1 || fail "WAYONES_HSM_GROUP_REQUIRED"
hsm_gid="$(getent group wayones-hsm | cut -d: -f3)"
[[ -n "$hsm_gid" ]] || fail "WAYONES_HSM_GROUP_REQUIRED"

base="/etc/wayones"
tls_dir="$base/hsm-bridge"
[[ -d /etc && ! -L /etc && "$(stat -c '%u:%g:%a' /etc)" == "0:0:755" ]] || fail "ETC_DIRECTORY_TRUST_INVALID"
[[ -d "$base" && ! -L "$base" && "$(stat -c '%u:%g:%a' "$base")" == "0:0:755" ]] || fail "WAYONES_DIRECTORY_TRUST_INVALID"
[[ ! -e "$tls_dir" && ! -L "$tls_dir" ]] || fail "HSM_TLS_DIRECTORY_ALREADY_EXISTS_NO_OVERWRITE"

inputs=("$2" "$3" "$4" "$5")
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
  (( $(stat -c '%s' "$f") > 0 && $(stat -c '%s' "$f") <= 1048576 )) || fail "INPUT_SIZE_INVALID"
done
for f in "${inputs[@]}"; do [[ "$(stat -c '%a' "$f")" == 440 ]] || fail "INPUT_FILES_MUST_BE_MODE_0440"; done

[[ -d /run && ! -L /run && "$(stat -c '%u' /run)" == 0 && "$(stat -c '%a' /run)" == 755 && "$(stat -f -c '%T' /run)" == tmpfs ]] || fail "RUN_TMPFS_REQUIRED"
tmp="$(mktemp -d /run/wayones-policy-hsm-tls.XXXXXX)"
stage="$(mktemp -d "$base/.hsm-bridge-tls.XXXXXX")"
chmod 0700 "$tmp"
cleanup() { rm -rf -- "$tmp" "$stage"; }
trap cleanup EXIT INT TERM

# Split and parse the presented server chain; verify its leaf for serverAuth and exact DNS SAN.
awk -v d="$tmp" '
  /-----BEGIN CERTIFICATE-----/ { n++; f=sprintf("%s/server-%02d.pem",d,n) }
  n > 0 { print > f }
  /-----END CERTIFICATE-----/ { close(f) }
  END { if (n < 1 || n > 8) exit 2 }
' "$2" || fail "SERVER_CERTIFICATE_CHAIN_INVALID"
leaf="$tmp/server-01.pem"
intermediates="$tmp/server-intermediates.pem"
for cert in "$tmp"/server-*.pem; do
  [[ "$cert" == "$leaf" ]] && continue
  cat "$cert" >> "$intermediates"
done
openssl x509 -in "$leaf" -noout -text > "$tmp/server-leaf.txt" 2>/dev/null || fail "SERVER_LEAF_CERT_INVALID"
grep -F 'TLS Web Server Authentication' "$tmp/server-leaf.txt" >/dev/null || fail "SERVER_AUTH_EKU_REQUIRED"
grep -F 'Digital Signature' "$tmp/server-leaf.txt" >/dev/null || fail "SERVER_DIGITAL_SIGNATURE_REQUIRED"
if [[ -s "$intermediates" ]]; then
  openssl verify -CAfile "$3" -untrusted "$intermediates" -purpose sslserver -verify_hostname "$server_dns" "$leaf" >/dev/null 2>&1 || fail "SERVER_CHAIN_PURPOSE_OR_SAN_INVALID"
else
  openssl verify -CAfile "$3" -purpose sslserver -verify_hostname "$server_dns" "$leaf" >/dev/null 2>&1 || fail "SERVER_CHAIN_PURPOSE_OR_SAN_INVALID"
fi

# Validate client-auth trust roots and reject a non-CA or expired CA bundle.
for label in server client; do
  if [[ "$label" == server ]]; then ca="$3"; else ca="$5"; fi
  openssl crl2pkcs7 -nocrl -certfile "$ca" | openssl pkcs7 -print_certs -noout >/dev/null 2>&1 || fail "${label^^}_CA_BUNDLE_INVALID"
  count="$(grep -c -- '-----BEGIN CERTIFICATE-----' "$ca" || true)"
  [[ "$count" -ge 1 && "$count" -le 8 ]] || fail "${label^^}_CA_COUNT_INVALID"
  awk -v d="$tmp" -v p="$label" '
    /-----BEGIN CERTIFICATE-----/ { n++; f=sprintf("%s/%s-ca-%02d.pem",d,p,n) }
    n > 0 { print > f }
    /-----END CERTIFICATE-----/ { close(f) }
    END { if (n == 0) exit 2 }
  ' "$ca" || fail "${label^^}_CA_SPLIT_FAILED"
  for cert in "$tmp/$label"-ca-*.pem; do
    openssl x509 -in "$cert" -noout -text > "$tmp/ca.txt" 2>/dev/null || fail "${label^^}_CA_CERT_INVALID"
    grep -F 'CA:TRUE' "$tmp/ca.txt" >/dev/null || fail "${label^^}_CA_BASIC_CONSTRAINTS_INVALID"
    grep -F 'Certificate Sign' "$tmp/ca.txt" >/dev/null || fail "${label^^}_CA_KEY_USAGE_INVALID"
    openssl verify -CAfile "$ca" "$cert" >/dev/null 2>&1 || fail "${label^^}_CA_CHAIN_OR_EXPIRY_INVALID"
  done
done

# Every certificate in the server and client CA bundles must be independent.
# Checking only the first certificate would miss a shared intermediate/root in a bundle.
assert_distinct_server_client_ca_bundles() {
  local labels=("server" "client") label cert fingerprint
  declare -A seen=()
  for label in "${labels[@]}"; do
    for cert in "$tmp/$label"-ca-*.pem; do
      [[ -f "$cert" ]] || fail "CA_CERTIFICATE_SET_EMPTY"
      fingerprint="$(openssl x509 -in "$cert" -noout -fingerprint -sha256 | sed 's/^[^=]*=//;s/://g' | tr '[:upper:]' '[:lower:]')" || fail "CA_FINGERPRINT_FAILED"
      [[ "$fingerprint" =~ ^[0-9a-f]{64}$ ]] || fail "CA_FINGERPRINT_INVALID"
      [[ ! -v seen[$fingerprint] ]] || fail "SERVER_AND_CLIENT_CA_MUST_BE_DISTINCT"
      seen[$fingerprint]="$label"
    done
  done
}
assert_distinct_server_client_ca_bundles

key_fp="$(openssl pkey -in "$4" -pubout -outform DER 2>/dev/null | sha256sum | awk '{print $1}')" || fail "SERVER_PRIVATE_KEY_PARSE_FAILED"
cert_fp="$(openssl x509 -in "$leaf" -pubkey -noout 2>/dev/null | openssl pkey -pubin -outform DER 2>/dev/null | sha256sum | awk '{print $1}')" || fail "SERVER_CERT_PUBLIC_KEY_PARSE_FAILED"
[[ -n "$key_fp" && "$key_fp" == "$cert_fp" ]] || fail "SERVER_CERTIFICATE_PRIVATE_KEY_MISMATCH"

install -d -o root -g wayones-hsm -m 0750 "$stage"
install -o root -g wayones-hsm -m 0440 "$2" "$stage/server-chain.pem"
install -o root -g wayones-hsm -m 0440 "$3" "$stage/server-ca.pem"
install -o root -g wayones-hsm -m 0440 "$4" "$stage/server-key.pem"
install -o root -g wayones-hsm -m 0440 "$5" "$stage/attestor-client-ca.pem"
chown root:wayones-hsm "$stage"
chmod 0750 "$stage"
mv -T "$stage" "$tls_dir"

printf 'POLICY_HSM_BRIDGE_TLS_INSTALLED_AND_VERIFIED\n'
printf 'WAYONES_POLICY_HSM_BRIDGE_TLS_CERT=%s\n' "$tls_dir/server-chain.pem"
printf 'WAYONES_POLICY_HSM_BRIDGE_TLS_KEY=%s\n' "$tls_dir/server-key.pem"
printf 'WAYONES_POLICY_HSM_BRIDGE_CLIENT_CA=%s\n' "$tls_dir/attestor-client-ca.pem"
printf 'Only verified TLS material was installed. No service was started and no HSM credential was accessed.\n'
