# Custody Signer Implementation Progress

## Repository Baseline
- **Working directory:** `C:\Users\theki\cleanp2p-kyt-sweep-guard-20261222`
- **Branch:** `wayones/kyt-sweep-evidence-guard-20261222`
- **HEAD:** `ef9578cbbc16df0d9d64024c9d31e0770b1e10f4`
- **Safety backup:** `C:\Users\theki\WAYONES-SAFETY-BACKUPS\session-20261228-194659` (273 modified/untracked files + `manifest.json`)
- **Toolchain:** `cargo 1.100.1`, `rustc 1.100.1`, `node v24.20.0`, `tsc 5.9.3`, `wrangler 4.177.0`

## Completed Tasks
- [x] Verified repository state, branch, HEAD, and created timestamped safety backup.
- [x] Fixed `test_sealed_share_loader_rejects_windows_reparse_point` (`raw_os_error() == Some(1314)` `ERROR_PRIVILEGE_NOT_HELD` handling) and Windows `ReplaceFileW` transient sharing/removal retry (`32 | 1175 | 1176`) in `atomic_replace_file`.
- [x] Implemented `AuthenticatedPublicPackage` + 3-peer Ed25519 attestations + transcript/package SHA-256 digests + durable file storage (`0o600` on Unix, `sync_all`, no-clobber `hard_link` / `ShareReplacementLock` `atomic_replace_file`, `sync_parent_directory`, `open_share_file_no_follow`) in `services/custody-signer/src/share_store/mod.rs`.
- [x] Implemented durable `peer_public_packages` SQLite receipt table and `reserve_public_package_install`, `commit_public_package_install`, `get_latest_committed_public_package` in `services/custody-signer/src/state/mod.rs`.
- [x] Added `/peer/public-package/attest` and `/peer/public-package/install` RPCs in `peer/mod.rs` and `transport/mod.rs`, and wired automatic 3-peer attestation & distribution into `coordinate_distributed_dkg`, `coordinate_distributed_refresh`, and `coordinate_distributed_repair`.
- [x] Added `publicKeyPackageHex` + peer Ed25519 `peerSignatureHex` phase-4 signing in `services/custody-signer-cloudflare-compat/src/cloudflare_worker.rs` (including `Signer as _` trait import for `wasm32-unknown-unknown`) and verified it in `services/custody-signer/src/transport/cloudflare_dkg_relay.rs`.
- [x] Wired mandatory `verify_local_share_with_authenticated_package` (calling `verify_party_share_against_public_package`) into `handle_round1`, `validate_key_share_preflight`, `handle_refresh_phase1`, and `handle_repair_term`.
- [x] Built machine-readable & Markdown release gate diagnostics (`scripts/custody-release-gate-diagnostics.mjs` + `tests/custody-release-gate-diagnostics.test.mjs`).
- [x] Reconciled `PRODUCTION_RELEASE_GATE.md`, `CLOUDFLARE_SUPABASE_CUSTODY_SIGNER_COMPATIBILITY.md`, `PUBLIC_PACKAGE_AUTHENTICATION.md`, and `SIGNING_SECURITY_BOUNDARY.md`.

## Final Verified Test & Build Results
- `services/custody-signer` (default features):
  - `cargo clippy --locked --all-targets -- -D warnings`: **PASS** (0 warnings)
  - `cargo test --locked`: **86 passed, 0 failed** (`lib`: 43/43, `main`: 6/6, `custody_signer_tests`: 33/33, `public_package_and_signing_boundary_tests`: 4/4)
- `services/custody-signer` (`--features pkcs11-hsm`):
  - `cargo clippy --locked --features pkcs11-hsm --all-targets -- -D warnings`: **PASS** (0 warnings)
  - `cargo test --locked --features pkcs11-hsm --lib`: **57 passed, 0 failed, 1 ignored** (`pkcs11_aes_gcm_roundtrip_and_authentication_fail_closed` requires physical PKCS#11 token)
- `services/custody-signer-cloudflare-compat`:
  - `cargo clippy --locked --all-targets -- -D warnings`: **PASS** (0 warnings)
  - `cargo test --locked`: **60 passed, 0 failed**
  - `cargo clippy --locked --target wasm32-unknown-unknown --all-targets -- -D warnings`: **PASS** (0 warnings)
  - `cargo build --locked --release --target wasm32-unknown-unknown`: **PASS**
  - `wrangler deploy --dry-run` (`services/custody-signer-cloudflare-proxy`): **PASS** (exit 0); (`services/custody-signer-cloudflare-compat`): the initial run hit a missing Cargo-bin PATH entry, which was corrected for the process; final `npx --yes wrangler deploy --dry-run`: **PASS** (exit 0, 1559.12 KiB / 481.18 KiB gzip, Durable Object binding detected)
- TypeScript & Node suites:
  - `npm run typecheck` (`tsc --noEmit`): **PASS** (exit 0)
  - `npm run typecheck:edge-worker`: **PASS** (exit 0)
  - `npx tsx --test` (PKCS11 bridge, Policy Attestor provider/vendor evidence/HTTP/mTLS/deployment): **60 passed, 0 failed**
  - `node --test tests/production-funds-readiness.test.mjs`: **3 passed, 0 failed**
  - `node --test tests/custody*.test.mjs`: **92 passed, 0 failed** (including `tests/custody-release-gate-diagnostics.test.mjs`)
- `git -c core.safecrlf=false diff --check`: **PASS** (exit 0)

## Remaining Owner-Side Production Blockers
- Three independent always-on Linux peer hosts + one isolated Gateway host.
- Genuine hardware PKCS#11 HSM provisioning & `run-pkcs11-hardware-acceptance.sh` on 3 independent Linux peer hosts, plus Policy Attestor Ed25519 HSM + vendor evidence.
- Independent mTLS CAs, peer identities, and owner-controlled witnessed DKG key ceremony (`PRODUCTION_RELEASE_GATE.md`).
- Mainnet staging/testnet rehearsal and independent security sign-off.

## 2026-12-28 Continuation â€” Fresh-State Replacement Recovery

- [x] Reproduced the cross-language E2E failure: after total Peer 2 loss, the replacement used a fresh share directory/state but did not receive the previously committed authenticated public-package receipt. The first recovery fixture that preserved the old receipt path was only partial disk-loss recovery and was not accepted as the final fix.
- [x] Extended the native repair RPC response to carry the helper's committed authenticated public package alongside its target-encrypted DKLs23 repair term.
- [x] The coordinator now requires each helper response to match the expected helper and key, confirms the embedded DKLs23 public package equals the requested ceremony package, and requires both helpers' complete authenticated package evidence to be byte-identical.
- [x] The replacement peer independently validates all three peer Ed25519 package attestations, exact DKLs23 package binding, its reconstructed session/group-key/chain-code binding, and its own `G * poly_point` verifying-share equality before sealing the repaired share.
- [x] Before repair assembly returns success, the replacement installs the authenticated public package through the normal durable package-install path. The package file and committed receipt are therefore present in the replacement's fresh share directory and fresh SQLite state DB before the automatic full-roster refresh preflight.
- [x] Updated `tests/custody-mainnet-signer-rust-e2e.test.ts` to simulate actual total Peer 2 disk loss with a new share directory, new KEK and new state DB (no copying the failed peer's SQLite state or sealed share).
- [x] Updated `services/custody-signer/docs/RECOVERY.md` with the new evidence transfer, package equality, replacement verification and pre-refresh durable-install requirements.
- [x] Verification after the fix: native `cargo test --locked` **86 passed, 0 failed**; native `cargo clippy --locked --all-targets -- -D warnings` passed; optimized `cargo build --locked --release --features pkcs11-hsm` passed; `npm run test:custody-rust-e2e` **1 passed, 0 failed** against the rebuilt release binary. The cross-language E2E covers 3 local OS peer daemons, DKG, refresh, gateway restart/replay, BIP-32 parity, complete fresh-state peer replacement/repair, post-repair signing and one-peer fail-closed behavior.
- [x] Cloudflare compatibility after the repair-protocol change: `cargo test --locked` **60 passed, 0 failed**; `cargo clippy --locked --all-targets -- -D warnings` passed; `worker-build --release` WASM package passed; final Wrangler dry-run passed.

**Production acceptance remains BLOCKED:** this is a local software recovery test using disposable loopback identities, software test KEKs and temporary SQLite databases. It does not replace three independent Linux hosts, three physical PKCS#11 HSMs, production mTLS identities, a witnessed DKG ceremony, independent security acceptance or mainnet operations. All real-funds and release gates stay closed.


## 2026-12-28 Continuation â€” single-peer host isolation

- [x] Reviewed Linux peer identity provisioning, peer TLS CSR provisioning, peer installer, systemd template, read-only host preflight and disposable-token PKCS#11 acceptance runner.
- [x] Identified a filesystem isolation issue: peer instances share the wayones-signer UID, so multiple peer identities placed on the same host would make each instance's service-owned private identity/TLS keys readable by the other instance.
- [x] Added an exclusive tmpfs flock lock and a root-owned root:root mode-0600 /etc/wayones/custody-signer/peer-host-instance marker. Identity provisioning now rejects a different marker and pre-existing state/credential directories for another peer; the marker is created atomically without overwriting an existing file.
- [x] Required the same exact marker in peer TLS CSR provisioning, peer installation and the static host preflight. A host bound to peer-1 cannot be installed/preflighted as peer-2 or peer-3.
- [x] Updated peer identity, TLS CSR, installer and host-preflight contract tests; npm run test:custody-peer-inventory passed 39 tests, 0 failures after the changes.
- [x] git -c core.safecrlf=false diff --check passed.

Verification limitation: Git Bash was located at C:\Program Files\Git\bin\bash.exe and bash -n passed for all seven modified peer/gateway deployment scripts. An actual Linux/systemd/HSM preflight could not be run on this Windows workstation. The contract suite checks the deployment contracts but does not substitute for executing the scripts on each real peer host. The host marker is not cryptographic anti-cloning; physical host/token uniqueness remains an evidence and witnessed-ceremony requirement. No HSM was connected, no peer service was started, and no production release gate was opened.


## 2026-12-28 Continuation â€” gateway/peer host-role separation

- [x] Extended the peer-only host marker into a shared signer-host role marker using the same exclusive tmpfs flock path for peers and gateway.
- [x] Gateway TLS CSR provisioning now claims role `gateway`, rejects pre-existing peer markers/state/credential directories, and uses atomic no-overwrite marker creation.
- [x] Peer identity provisioning rejects a gateway marker and pre-existing gateway credentials; peer TLS CSR, peer installer, peer host preflight and peer trust-root installation require a peer role, while gateway certificate installation requires the gateway role.
- [x] Re-ran `npm run test:custody-peer-inventory`: **39 passed, 0 failed** including peer/gateway CSR and TLS installation contracts.

The marker remains a local installation guard, not proof of four physical hosts; VM cloning, privileged copying and hardware identity require external inventory/vendor evidence and independent witness review. Bash syntax, actual Linux/systemd startup and physical PKCS#11 token acceptance remain unverified in this Windows environment.


## 2026-12-28 Continuation — native gateway Linux service path

- [x] Added `deploy/systemd/wayones-custody-gateway.service` with unprivileged gateway UID/group, dedicated persistent StateDirectory, systemd sandbox, PrivateDevices, and pre-start Rust `gateway --preflight`.
- [x] Added systemd `LoadCredential` bindings for the gateway HMAC secret and gateway Ed25519 seed; no secret is stored in the EnvironmentFile or passed on a command line.
- [x] Added `wayones-gateway-host-preflight.sh`: validates gateway role marker, non-HSM account, root-owned environment/secret source files, exact runtime TLS/mTLS/state paths, systemd directives/effective user, drop-in absence and state-directory permissions. It reads configuration structurally and never sources or prints secret contents.
- [x] Added `install-wayones-custody-gateway.sh`: installs only trusted release artifacts, refuses unknown/different existing artifacts, verifies systemd unit, reloads metadata and runs read-only host checks; it never enables or starts the gateway.
- [x] Added 10 contract tests and registered them in `test:custody-peer-inventory`.
- [x] Git Bash `bash -n` for the gateway installer and POSIX `sh -n` for the gateway host preflight both passed; 10 new gateway deployment contract tests passed.

Limitations: the static unit/preflight cannot be executed against a real systemd host from this Windows workstation. The Rust `gateway --preflight` still needs to be run on the actual gateway with its environment, LoadCredential sources and CA-issued certificates. Firewall/VPC reachability and the actual mTLS handshake also require a real host/network. No unit was enabled or started and no production release gate changed.


- [x] Additional gateway EnvironmentFile hardening: the read-only host preflight rejects malformed lines and duplicate variable assignments before validating pinned values, preventing last-assignment-wins overrides of the production listener, durable DB, TLS trust paths or threshold.
- [x] Re-ran the complete `npm run test:custody-peer-inventory` suite after this hardening: **49 passed, 0 failed, 0 skipped**. Git Bash `bash -n` passed for all eight peer/gateway Bash scripts; POSIX `sh -n` passed for the gateway host preflight; `git diff --check` passed.
- [x] Refreshed safety snapshot at `C:\Users\theki\WAYONES-SAFETY-BACKUPS\full-worktree-snapshot-20261228-232000`: **221 files checked, zero hash mismatches, zero missing files**.
