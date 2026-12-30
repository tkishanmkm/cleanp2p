#!/usr/bin/env bash
set -euo pipefail

fail() {
  printf '%s\n' "PEER_RELEASE_BUILD_BLOCKED:$1" >&2
  exit 1
}

[[ "$(uname -s)" == "Linux" ]] || fail "LINUX_BUILD_HOST_REQUIRED"
[[ "$(uname -m)" == "x86_64" ]] || fail "X86_64_BUILD_HOST_REQUIRED"
[[ "$#" -le 1 ]] || fail "USAGE: build-wayones-custody-peer-release.sh [output-directory]"

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
crate_dir="$(cd -- "$script_dir/../.." && pwd -P)"
repo_root="$(git -C "$crate_dir" rev-parse --show-toplevel 2>/dev/null)" || fail "GIT_REPOSITORY_REQUIRED"
[[ -f "$crate_dir/Cargo.toml" && -f "$crate_dir/Cargo.lock" ]] || fail "LOCKED_CARGO_PACKAGE_REQUIRED"

# A release artifact must be traceable to one committed source tree. Do not
# silently package the large, possibly mixed working tree as a production build.
if [[ -n "$(git -C "$repo_root" status --porcelain --untracked-files=all)" ]]; then
  fail "SOURCE_TREE_MUST_BE_CLEAN_AND_COMMITTED"
fi

output_dir="${1:-$repo_root/release-artifacts/custody-peer-linux-x86_64}"
case "$output_dir" in /*) ;; *) output_dir="$repo_root/$output_dir" ;; esac
[[ ! -L "$output_dir" ]] || fail "OUTPUT_DIRECTORY_SYMLINK_FORBIDDEN"
[[ ! -e "$output_dir" ]] || fail "OUTPUT_DIRECTORY_ALREADY_EXISTS"
output_parent="$(dirname -- "$output_dir")"
output_name="$(basename -- "$output_dir")"
mkdir -p -- "$output_parent"
output_parent="$(cd -- "$output_parent" && pwd -P)"
output_dir="$output_parent/$output_name"
[[ "$output_dir" != "$crate_dir" && "$output_dir" != "$repo_root" ]] || fail "OUTPUT_DIRECTORY_MUST_BE_SEPARATE"

command -v cargo >/dev/null 2>&1 || fail "CARGO_REQUIRED"
command -v rustc >/dev/null 2>&1 || fail "RUSTC_REQUIRED"
command -v file >/dev/null 2>&1 || fail "FILE_UTILITY_REQUIRED"
command -v readelf >/dev/null 2>&1 || fail "READELF_REQUIRED"
command -v sha256sum >/dev/null 2>&1 || fail "SHA256SUM_REQUIRED"

target="x86_64-unknown-linux-gnu"
commit="$(git -C "$repo_root" rev-parse --verify HEAD)"
version="$(sed -n 's/^version[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' "$crate_dir/Cargo.toml" | head -n 1)"
[[ -n "$version" ]] || fail "PACKAGE_VERSION_UNREADABLE"

(
  cd -- "$crate_dir"
  cargo build --locked --release --target "$target" --features pkcs11-hsm --bin wayones-custody-signer
)

binary="$crate_dir/target/$target/release/wayones-custody-signer"
[[ -f "$binary" && ! -L "$binary" && -x "$binary" ]] || fail "RELEASE_BINARY_MISSING_OR_NOT_EXECUTABLE"
file_description="$(file -b -- "$binary")"
case "$file_description" in *ELF*64-bit*x86-64*Linux*) ;; *) fail "RELEASE_BINARY_NOT_LINUX_X86_64_ELF" ;; esac
readelf -h "$binary" | grep -Eq 'Class:[[:space:]]+ELF64' || fail "RELEASE_BINARY_ELF_CLASS_INVALID"
readelf -h "$binary" | grep -Eq 'Machine:[[:space:]]+Advanced Micro Devices X86-64' || fail "RELEASE_BINARY_ELF_MACHINE_INVALID"

staging_dir="$(mktemp -d -- "$output_parent/.${output_name}.staging.XXXXXXXX")" || fail "STAGING_DIRECTORY_CREATE_FAILED"
trap 'rm -rf -- "$staging_dir"' EXIT INT TERM
install -m 0750 -- "$binary" "$staging_dir/wayones-custody-signer"
binary_sha="$(sha256sum "$staging_dir/wayones-custody-signer" | awk '{print $1}')"
[[ "$binary_sha" =~ ^[a-f0-9]{64}$ ]] || fail "BINARY_SHA256_INVALID"

{
  printf 'artifact=wayones-custody-signer\n'
  printf 'package_version=%s\n' "$version"
  printf 'target=%s\n' "$target"
  printf 'source_commit=%s\n' "$commit"
  printf 'rustc=%s\n' "$(rustc --version)"
  printf 'cargo=%s\n' "$(cargo --version)"
  printf 'features=pkcs11-hsm\n'
  printf 'binary_sha256=%s\n' "$binary_sha"
  printf 'elf=%s\n' "$file_description"
  printf 'source_tree=clean\n'
  printf 'production_signing_enabled=false\n'
} > "$staging_dir/wayones-custody-signer.manifest"

# Publish the complete binary+manifest bundle with one same-filesystem rename.
# The final directory must not exist; a competing publisher therefore fails closed.
[[ ! -e "$output_dir" && ! -L "$output_dir" ]] || fail "OUTPUT_DIRECTORY_ALREADY_EXISTS"
mv -T --no-clobber -- "$staging_dir" "$output_dir" || fail "ATOMIC_RELEASE_PUBLISH_FAILED"
# GNU mv can return success when --no-clobber skips a concurrent destination.
# Confirm the staging path moved and the complete bundle is present before success.
[[ ! -e "$staging_dir" && -d "$output_dir" && -f "$output_dir/wayones-custody-signer" && -f "$output_dir/wayones-custody-signer.manifest" ]] || fail "ATOMIC_RELEASE_PUBLISH_NOT_CONFIRMED"
trap - EXIT INT TERM
printf 'PEER_RELEASE_BUILD_OK target=%s sha256=%s\n' "$target" "$binary_sha"
printf 'ARTIFACT=%s\n' "$output_dir/wayones-custody-signer"
printf 'MANIFEST=%s\n' "$output_dir/wayones-custody-signer.manifest"
printf '%s\n' 'NEXT: verify the artifact and manifest on the receiving Linux host; this build does not authorize service activation or key ceremony.'
