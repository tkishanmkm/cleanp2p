#!/usr/bin/env bash
set -euo pipefail
umask 077

fail() { printf '%s\n' "PEER_TLS_CERT_INSTALL_BLOCKED: $1" >&2; exit 1; }
[[ "$(uname -s)" == "Linux" ]] || fail "LINUX_HOST_REQUIRED"
[[ "$EUID" -eq 0 ]] || fail "ROOT_REQUIRED"
[[ "$#" -eq 2 ]] || fail "USAGE: install-wayones-peer-tls-certificate.sh <peer-1|peer-2|peer-3> <issued-leaf-and-intermediate-chain.pem>"

instance="$1"
case "$instance" in peer-1|peer-2|peer-3) ;; *) fail "INVALID_PEER_INSTANCE" ;; esac
source_chain="$2"
base=/etc/wayones/custody-signer
tls_dir="$base/tls"
env_file="$base/$instance.env"
credentials_dir="$base/$instance-credentials"
private_key="$credentials_dir/tls/peer-tls-key.pem"
ca_file="$tls_dir/peer-server-ca.pem"
target="$tls_dir/$instance-server-chain.pem"
service_group=wayones-signer

script_path="$(realpath -e "$0")"
[[ -f "$script_path" && ! -L "$script_path" && "$(stat -c '%u' "$script_path")" == 0 ]] || fail "INSTALLER_MUST_BE_ROOT_OWNED"
parent="$(dirname "$script_path")"
while [[ "$parent" != "/" ]]; do
  [[ -d "$parent" && ! -L "$parent" && "$(stat -c '%u' "$parent")" == 0 ]] || fail "INSTALLER_PARENT_NOT_ROOT_OWNED"
  parent_mode=$(( 8#$(stat -c '%a' "$parent") ))
  (( (parent_mode & 0022) == 0 )) || fail "INSTALLER_PARENT_GROUP_OTHER_WRITABLE"
  parent="$(dirname "$parent")"
done

for cmd in openssl install awk sha256sum; do command -v "$cmd" >/dev/null 2>&1 || fail "${cmd^^}_REQUIRED"; done
getent group "$service_group" >/dev/null 2>&1 || fail "WAYONES_SIGNER_GROUP_REQUIRED"
group_id="$(getent group "$service_group" | cut -d: -f3)"
[[ -f "$base/peer-host-instance" && ! -L "$base/peer-host-instance" && "$(stat -c '%u:%g:%a' "$base/peer-host-instance")" == "0:0:600" ]] || fail "HOST_ROLE_MARKER_MISSING_OR_INVALID"
[[ "$(<"$base/peer-host-instance")" == "$instance" && "$(wc -l < "$base/peer-host-instance")" -eq 1 ]] || fail "HOST_ALREADY_BOUND_TO_DIFFERENT_PEER"
[[ -d "$tls_dir" && ! -L "$tls_dir" && "$(stat -c '%u:%g:%a' "$tls_dir")" == "0:$group_id:750" ]] || fail "PEER_TLS_DIRECTORY_INVALID"
[[ -d "$credentials_dir" && ! -L "$credentials_dir" && "$(stat -c '%u:%g:%a' "$credentials_dir")" == "0:$group_id:750" ]] || fail "PEER_CREDENTIALS_DIRECTORY_INVALID"
[[ -f "$env_file" && ! -L "$env_file" && "$(stat -c '%u:%a' "$env_file")" == "0:600" ]] || fail "PEER_ENV_FILE_INVALID"
[[ -f "$private_key" && ! -L "$private_key" && "$(stat -c '%u:%a' "$private_key")" == "$(id -u wayones-signer):400" ]] || fail "PEER_TLS_PRIVATE_KEY_INVALID"
[[ -f "$ca_file" && ! -L "$ca_file" && "$(stat -c '%u:%a' "$ca_file")" == "0:644" ]] || fail "PEER_SERVER_CA_INVALID"
[[ ! -e "$target" && ! -L "$target" ]] || fail "PEER_TLS_CERTIFICATE_ALREADY_EXISTS_NO_OVERWRITE"

[[ -f "$source_chain" && ! -L "$source_chain" && "$(stat -c '%u' "$source_chain")" == 0 ]] || fail "INPUT_MUST_BE_ROOT_OWNED_REGULAR_FILE"
[[ "$(realpath -e "$source_chain")" == "$source_chain" ]] || fail "INPUT_PATH_NOT_CANONICAL"
input_parent="$(dirname "$source_chain")"
while [[ "$input_parent" != "/" ]]; do
  [[ -d "$input_parent" && ! -L "$input_parent" && "$(stat -c '%u' "$input_parent")" == 0 ]] || fail "INPUT_PARENT_NOT_ROOT_OWNED"
  input_parent_mode=$(( 8#$(stat -c '%a' "$input_parent") ))
  (( (input_parent_mode & 0022) == 0 )) || fail "INPUT_PARENT_GROUP_OTHER_WRITABLE"
  input_parent="$(dirname "$input_parent")"
done
[[ "$(stat -c '%a' "$source_chain")" == 440 ]] || fail "INPUT_CHAIN_MUST_BE_MODE_0440"
[[ "$(stat -c '%s' "$source_chain")" -gt 0 && "$(stat -c '%s' "$source_chain")" -le 1048576 ]] || fail "INPUT_CHAIN_SIZE_INVALID"

peer_san="$(awk -F= '$1 == "CUSTODY_PEER_PUBLIC_TLS_SAN" { sub(/^[^=]*=/, ""); print }' "$env_file")"
[[ "$peer_san" =~ ^[a-zA-Z0-9]([a-zA-Z0-9.-]{0,251}[a-zA-Z0-9])?$ && "$peer_san" != *".."* && "$peer_san" != *"*"* ]] || fail "PEER_PUBLIC_TLS_SAN_INVALID"

[[ -d /run && ! -L /run && "$(stat -c '%u' /run)" == 0 && "$(stat -f -c '%T' /run)" == tmpfs ]] || fail "RUN_TMPFS_REQUIRED"
tmp="$(mktemp -d /run/wayones-peer-cert-install.XXXXXX)"
stage="$(mktemp -d "$tls_dir/.peer-cert.XXXXXX")"
chmod 0700 "$tmp"
cleanup() { rm -rf -- "$tmp" "$stage"; }
trap cleanup EXIT INT TERM

awk -v leaf="$tmp/leaf.pem" -v rest="$tmp/intermediates.pem" '
  /-----BEGIN CERTIFICATE-----/ { n++; out=(n == 1 ? leaf : rest) }
  n > 0 { print > out }
  /-----END CERTIFICATE-----/ { close(out) }
  END { if (n < 1) exit 2 }
' "$source_chain" || fail "CERTIFICATE_CHAIN_PARSE_FAILED"
[[ -s "$tmp/leaf.pem" ]] || fail "LEAF_CERTIFICATE_MISSING"
openssl x509 -in "$tmp/leaf.pem" -noout -text > "$tmp/leaf.txt" || fail "LEAF_CERTIFICATE_INVALID"
grep -F "DNS:$peer_san" "$tmp/leaf.txt" >/dev/null || fail "LEAF_SAN_MISMATCH"
grep -F "TLS Web Server Authentication" "$tmp/leaf.txt" >/dev/null || fail "LEAF_SERVER_AUTH_EKU_MISSING"
openssl x509 -in "$tmp/leaf.pem" -noout -checkhost "$peer_san" >/dev/null 2>&1 || fail "LEAF_HOSTNAME_MISMATCH"
if [[ -s "$tmp/intermediates.pem" ]]; then
  openssl verify -purpose sslserver -verify_hostname "$peer_san" -CAfile "$ca_file" -untrusted "$tmp/intermediates.pem" "$tmp/leaf.pem" >/dev/null 2>&1 || fail "CERTIFICATE_CHAIN_OR_PURPOSE_INVALID"
else
  openssl verify -purpose sslserver -verify_hostname "$peer_san" -CAfile "$ca_file" "$tmp/leaf.pem" >/dev/null 2>&1 || fail "CERTIFICATE_CHAIN_OR_PURPOSE_INVALID"
fi
cert_hash="$(openssl x509 -in "$tmp/leaf.pem" -pubkey -noout | openssl pkey -pubin -outform DER 2>/dev/null | sha256sum | awk '{print $1}')"
key_hash="$(openssl pkey -in "$private_key" -pubout -outform DER 2>/dev/null | sha256sum | awk '{print $1}')"
[[ -n "$cert_hash" && "$cert_hash" == "$key_hash" ]] || fail "CERTIFICATE_PRIVATE_KEY_MISMATCH"

install -o root -g "$service_group" -m 0640 "$source_chain" "$stage/$instance-server-chain.pem"
mv -T "$stage/$instance-server-chain.pem" "$target"
rmdir "$stage"
printf 'PEER_TLS_CERTIFICATE_INSTALLED_AND_VERIFIED: %s\n' "$instance"
printf 'PEER_TLS_CERTIFICATE_PATH=%s\n' "$target"
printf 'PEER_TLS_CERTIFICATE_SHA256=%s\n' "$(sha256sum "$target" | awk '{print $1}')"
printf '%s\n' "Only the issued public leaf/intermediate chain was installed. The private key remains on this host; no service was started."
