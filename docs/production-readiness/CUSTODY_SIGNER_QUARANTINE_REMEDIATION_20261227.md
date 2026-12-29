# Custody Signer Quarantine Remediation - 2026-12-27

## Scope

This remediation closes the peer-side quarantine cleanup gap in the PR #119 custody-signer candidate. It does not approve production custody, provision keys, or authorize funds movement.

## Changes

- `DurableState::record_peer_quarantine` now inserts/validates the immutable incident, persists the permanent key lock, and retires all started signing (`peer_seen_sessions`) and ceremony (`peer_ceremony_sessions`) records for the same key by setting `phase_completed = -1`, all in one SQLite transaction.
- The peer quarantine handler obtains the exclusive operation gate, then acquires all three in-memory session-map mutexes before committing durable quarantine. A poisoned map mutex therefore causes a fail-closed response before the database is changed or an acknowledgement is emitted.
- After the durable transaction succeeds, the handler removes matching signing, DKG, and refresh sessions by each session's `key_id`; unrelated keys remain resident. The peer returns `locked: true` only after these removals.
- Session cleanup is factored through `remove_key_bound_sessions` and covered by a regression test.
- Before map removal, DKG own-fragment scalars are explicitly zeroized and the pinned DKLs23 `DkgSession` is dropped through its `Zeroize`/`Drop` implementation. Refresh own-fragment/correction scalars, refresh session ID, zero-share seeds/salts and multiplication OT seed/nonce/vector/correlation state are explicitly zeroized. Signing `Party`, `SignData` and kept signing state use the pinned DKLs23 zeroize-on-drop implementations.

## Verification on Windows workstation

- `cargo test --locked`: 34 passed, 0 failed after final helper extraction (22 unit, 11 integration, 1 durable-idempotency test; full run 249.25s).
- `cargo test --locked quarantine_cleanup_removes_only_sessions_for_the_locked_key -- --nocapture`: 1 passed after helper extraction.
- `cargo test --locked peer_quarantine_atomically_retires_started_sessions_for_only_the_locked_key -- --nocapture`: 1 passed.
- `cargo clippy --locked --all-targets -- -D warnings`: passed after final helper extraction.
- `cargo fmt --check`: passed.
- `git diff --check`: passed.

## Production status - NOT APPROVED

The peer daemon deliberately refuses production startup with `CUSTODY_PRODUCTION_HSM_KMS_UNPROVISIONED`. `ShareKeyProtectionMode::ExternalKmsOrHsmUnprovisioned` is a fail-closed placeholder; there is no implemented hardware HSM or managed KMS provider that can unwrap peer share KEKs. Do not remove this guard or substitute file/environment KEKs.

Still required before mainnet custody:

1. Implement and independently validate a real per-peer hardware HSM or managed KMS envelope-unsealing provider.
2. Provision three genuinely independent peer hosts, a separated gateway, and a separately controlled policy attestor.
3. Issue production internal CA/leaf certificates and verify mTLS/SAN pinning plus network ACLs across those hosts.
4. Run a fresh 2-of-3 distributed DKG and pairwise testnet signing/refresh/repair/recovery drills on those independent hosts.
5. Complete Supabase migration/source reconciliation, legacy wallet/address/UTXO balance reconciliation, external cryptographic/penetration audit, and KYT approval.
6. Verify backups, key rotation, incident response, monitoring, restore and failover procedures.

No production secrets were read, generated, or changed. The quarantine retirement commit and explicit secret-zeroization refinement are committed and pushed to PR #119; latest commit: `5babe9738f34c7c7e3254a4bbb759723df5ef76a`. No deployment or funds movement was performed.


## Addendum ? 2026-12-29: signed acknowledgements and pinned outbox identities

The PR #119 candidate was advanced with the following additional controls:

- Peer quarantine ACKs use a versioned, domain-separated, length-prefixed binary payload signed with the peer Ed25519 key. Gateway transport and API layers verify the signature, exact request/incident bindings, nonce/session binding, and timestamp freshness before persisting ACKNOWLEDGED.
- A strict durable outbox envelope now stores the original request and the complete recipient roster snapshot. Each snapshot includes the party index, normalized endpoint, Ed25519 and box-key fingerprints, and expected TLS SAN.
- Initial dispatch and restart/periodic reconciliation require exact equality between the persisted snapshot and current peer configuration. Legacy bare-request rows and malformed, incomplete, or drifted snapshots fail closed; the gateway does not adopt current configuration for old rows.
- Tests cover unpinned ACK keys, cross-incident/nonce/session/timestamp binding, endpoint/key/box-key/TLS-SAN drift, malformed or missing snapshots, legacy payload rejection, and immutable outbox replay.

Verification on the Windows workstation after these changes: `cargo test --locked` passed (39 unit, 11 integration, 1 durable-idempotency); `cargo clippy --locked --all-targets -- -D warnings`, `cargo fmt --check`, and `git diff --check` passed. A complete real-peer signed-ACK restart/config-drift acceptance test and cross-language canonical-byte vectors remain open. Mainnet remains NOT APPROVED; the unprovisioned HSM/KMS gate and independent-host/key-ceremony requirements are unchanged.
