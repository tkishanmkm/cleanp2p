#!/usr/bin/env bash
set -euo pipefail
umask 077

fail() {
  printf '%s\n' "PEER_IDENTITY_PROVISION_BLOCKED: $1" >&2
  exit 1
}

[[ "$(uname -s)" == "Linux" ]] || fail "LINUX_HOST_REQUIRED"
[[ "$EUID" -eq 0 ]] || fail "ROOT_REQUIRED"
[[ "$#" -eq 1 ]] || fail "USAGE: provision-wayones-peer-identity.sh <peer-1|peer-2|peer-3>"

instance="$1"
case "$instance" in
  peer-1|peer-2|peer-3) ;;
  *) fail "INVALID_PEER_INSTANCE" ;;
esac

script_path="$(realpath -e "${BASH_SOURCE[0]}")"
[[ -f "$script_path" && ! -L "$script_path" && "$(stat -c '%u' "$script_path")" == "0" ]] || fail "PROVISIONER_MUST_BE_ROOT_OWNED"
parent="$(dirname "$script_path")"
while [[ "$parent" != "/" ]]; do
  [[ -d "$parent" && ! -L "$parent" && "$(stat -c '%u' "$parent")" == "0" ]] || fail "PROVISIONER_PARENT_NOT_ROOT_OWNED"
  parent_mode_value=$(( 8#$(stat -c '%a' "$parent") ))
  (( (parent_mode_value & 0022) == 0 )) || fail "PROVISIONER_PARENT_GROUP_OTHER_WRITABLE"
  parent="$(dirname "$parent")"
done

command -v openssl >/dev/null 2>&1 || fail "OPENSSL_REQUIRED"
command -v od >/dev/null 2>&1 || fail "OD_REQUIRED"
command -v sha256sum >/dev/null 2>&1 || fail "SHA256SUM_REQUIRED"
openssl version | grep -Eq 'OpenSSL (1\.1\.[1-9]|1\.[2-9]\.|[2-9]\.)' || fail "OPENSSL_1_1_1_OR_NEWER_REQUIRED"

getent group wayones-signer >/dev/null 2>&1 || groupadd --system wayones-signer
getent group wayones-hsm >/dev/null 2>&1 || groupadd --system wayones-hsm
state_dir="/var/lib/wayones-peer-$instance"
credentials_dir="/etc/wayones/custody-signer/$instance-credentials"
gateway_credentials_dir="/etc/wayones/custody-signer/gateway-credentials"
if ! id wayones-signer >/dev/null 2>&1; then
  useradd --system --no-create-home --home-dir "$state_dir" --shell /usr/sbin/nologin --gid wayones-signer --groups wayones-hsm wayones-signer
else
  [[ "$(id -gn wayones-signer)" == "wayones-signer" ]] || fail "EXISTING_SIGNER_PRIMARY_GROUP_MISMATCH"
  [[ "$(getent passwd wayones-signer | cut -d: -f7)" == "/usr/sbin/nologin" ]] || fail "EXISTING_SIGNER_LOGIN_SHELL_NOT_LOCKED"
  id -nG wayones-signer | tr ' ' '\n' | grep -Fxq wayones-hsm || fail "EXISTING_SIGNER_HSM_GROUP_MISSING"
fi

ensure_directory() {
  local path="$1" owner="$2" group="$3" mode="$4"
  if [[ -e "$path" || -L "$path" ]]; then
    [[ -d "$path" && ! -L "$path" ]] || fail "DIRECTORY_INVALID"
    [[ "$(stat -c '%u' "$path")" == "$(id -u "$owner")" ]] || fail "DIRECTORY_OWNER_MISMATCH"
    [[ "$(stat -c '%g' "$path")" == "$(getent group "$group" | cut -d: -f3)" ]] || fail "DIRECTORY_GROUP_MISMATCH"
    [[ "$(stat -c '%a' "$path")" == "$mode" ]] || fail "DIRECTORY_MODE_MISMATCH"
  else
    install -d -o "$owner" -g "$group" -m "$mode" "$path"
  fi
}
ensure_directory /var root root 755
ensure_directory /var/lib root root 755
ensure_directory /etc root root 755
ensure_directory /etc/wayones root root 755
ensure_directory /etc/wayones/custody-signer root wayones-signer 750
[[ -d /run && ! -L /run && "$(stat -c '%u' /run)" == "0" && "$(stat -c '%a' /run)" == "755" ]] || fail "RUN_DIRECTORY_TRUST_INVALID"
[[ "$(stat -f -c '%T' /run)" == "tmpfs" ]] || fail "RUN_TMPFS_REQUIRED"
[[ ! -e "$credentials_dir" && ! -L "$credentials_dir" ]] || fail "IDENTITY_KEYS_ALREADY_EXIST_NO_OVERWRITE"
[[ ! -e "$gateway_credentials_dir" && ! -L "$gateway_credentials_dir" ]] || fail "HOST_ALREADY_BOUND_TO_GATEWAY_ROLE"
for existing_instance in peer-1 peer-2 peer-3; do
  [[ "$existing_instance" == "$instance" ]] && continue
  other_state_dir="/var/lib/wayones-peer-$existing_instance"
  other_credentials_dir="/etc/wayones/custody-signer/$existing_instance-credentials"
  [[ ! -e "$other_state_dir" && ! -L "$other_state_dir" ]] || fail "HOST_ALREADY_BOUND_TO_DIFFERENT_PEER"
  [[ ! -e "$other_credentials_dir" && ! -L "$other_credentials_dir" ]] || fail "HOST_ALREADY_BOUND_TO_DIFFERENT_PEER"
done
command -v flock >/dev/null 2>&1 || fail "FLOCK_REQUIRED_FOR_HOST_ROLE_BINDING"
host_identity_marker="/etc/wayones/custody-signer/peer-host-instance"
host_identity_lock="/run/wayones-signer-host-role.lock"
if [[ -e "$host_identity_lock" || -L "$host_identity_lock" ]]; then
  [[ -f "$host_identity_lock" && ! -L "$host_identity_lock" && "$(stat -c '%u:%g:%a' "$host_identity_lock")" == "0:0:600" ]] || fail "HOST_IDENTITY_LOCK_FILE_INVALID"
fi
exec 9>>"$host_identity_lock"
flock -x 9 || fail "HOST_IDENTITY_LOCK_UNAVAILABLE"
if [[ -e "$host_identity_marker" || -L "$host_identity_marker" ]]; then
  [[ -f "$host_identity_marker" && ! -L "$host_identity_marker" && "$(stat -c '%u:%g:%a' "$host_identity_marker")" == "0:0:600" ]] || fail "HOST_PEER_IDENTITY_MARKER_INVALID"
  marker_instance="$(<"$host_identity_marker")"
  [[ "$marker_instance" == "$instance" && "$(wc -l < "$host_identity_marker")" -eq 1 ]] || fail "HOST_ALREADY_BOUND_TO_DIFFERENT_PEER"
else
  marker_stage="$(mktemp "/etc/wayones/custody-signer/.peer-host-instance.XXXXXX")"
  printf '%s\n' "$instance" > "$marker_stage"
  chown root:root "$marker_stage"
  chmod 0600 "$marker_stage"
  ln "$marker_stage" "$host_identity_marker" || { rm -f -- "$marker_stage"; fail "HOST_PEER_IDENTITY_MARKER_CREATE_FAILED"; }
  rm -f -- "$marker_stage"
fi
ensure_directory "$state_dir" wayones-signer wayones-signer 700

staged_credentials="$(mktemp -d "/etc/wayones/custody-signer/.$instance-credentials.XXXXXX")"
chmod 0700 "$staged_credentials"
tmp_dir=""
cleanup() {
  [[ -z "$tmp_dir" ]] || rm -rf -- "$tmp_dir"
  [[ -z "$staged_credentials" ]] || rm -rf -- "$staged_credentials"
}
trap cleanup EXIT INT TERM
tmp_dir="$(mktemp -d /run/wayones-peer-identity.XXXXXX)"
chmod 0700 "$tmp_dir"

ed_key="$staged_credentials/peer-ed25519.hex"
box_key="$staged_credentials/peer-box-private.hex"

openssl genpkey -algorithm ED25519 -out "$tmp_dir/ed25519.pem" 2>/dev/null || fail "ED25519_KEYGEN_FAILED"
openssl ecparam -name secp256k1 -genkey -noout -out "$tmp_dir/secp256k1.pem" 2>/dev/null || fail "SECP256K1_KEYGEN_FAILED"

openssl pkey -in "$tmp_dir/ed25519.pem" -outform DER 2>/dev/null | tail -c 32 | od -An -vtx1 | tr -d ' \n' > "$tmp_dir/ed25519.seed.hex"
openssl ec -in "$tmp_dir/secp256k1.pem" -no_public -outform DER 2>/dev/null | tail -c 32 | od -An -vtx1 | tr -d ' \n' > "$tmp_dir/secp256k1.private.hex"
openssl pkey -in "$tmp_dir/ed25519.pem" -pubout -outform DER 2>/dev/null | tail -c 32 > "$tmp_dir/ed25519.public.bin"
openssl ec -in "$tmp_dir/secp256k1.pem" -pubout -conv_form compressed -outform DER 2>/dev/null | tail -c 33 > "$tmp_dir/secp256k1.public.bin"
od -An -vtx1 "$tmp_dir/ed25519.public.bin" | tr -d ' \n' > "$tmp_dir/ed25519.public.hex"
od -An -vtx1 "$tmp_dir/secp256k1.public.bin" | tr -d ' \n' > "$tmp_dir/secp256k1.public.hex"

for file in "$tmp_dir/ed25519.seed.hex" "$tmp_dir/secp256k1.private.hex" "$tmp_dir/ed25519.public.hex" "$tmp_dir/secp256k1.public.hex"; do
  [[ "$(wc -c < "$file")" -eq 64 ]] || fail "GENERATED_KEY_LENGTH_INVALID"
  value="$(cat "$file")"
  [[ "$value" =~ ^[0-9a-f]{64}$ ]] || fail "GENERATED_KEY_ENCODING_INVALID"
done
[[ "$(wc -c < "$tmp_dir/secp256k1.public.bin")" -eq 33 ]] || fail "SECP256K1_COMPRESSED_PUBLIC_KEY_LENGTH_INVALID"
public_prefix="$(od -An -N1 -tu1 "$tmp_dir/secp256k1.public.bin" | tr -d ' ')"
[[ "$public_prefix" == "2" || "$public_prefix" == "3" ]] || fail "SECP256K1_COMPRESSED_PUBLIC_KEY_PREFIX_INVALID"

install -o wayones-signer -g wayones-signer -m 0400 "$tmp_dir/ed25519.seed.hex" "$ed_key"
install -o wayones-signer -g wayones-signer -m 0400 "$tmp_dir/secp256k1.private.hex" "$box_key"
chown root:wayones-signer "$staged_credentials"
chmod 0750 "$staged_credentials"
mv -T "$staged_credentials" "$credentials_dir"
staged_credentials=""

ed_public="$(cat "$tmp_dir/ed25519.public.hex")"
box_public="$(cat "$tmp_dir/secp256k1.public.hex")"
ed_fingerprint="$(sha256sum "$tmp_dir/ed25519.public.bin" | awk '{print $1}')"
box_fingerprint="$(sha256sum "$tmp_dir/secp256k1.public.bin" | awk '{print $1}')"

printf 'PEER_IDENTITY_PROVISIONED: %s\n' "$instance"
printf 'ED25519_PUBLIC_KEY_HEX=%s\n' "$ed_public"
printf 'ED25519_PUBLIC_KEY_SHA256=%s\n' "$ed_fingerprint"
printf 'SECP256K1_COMPRESSED_PUBLIC_KEY_HEX=%s\n' "$box_public"
printf 'SECP256K1_PUBLIC_KEY_SHA256=%s\n' "$box_fingerprint"
printf '%s\n' "Private identity keys remain on this host, mode 0400; no DKLs23 share or HSM object was created."
