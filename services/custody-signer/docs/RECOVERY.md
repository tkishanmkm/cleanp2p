# WAYONES 2-of-3 Custody Signer — Distributed Share Refresh, Loss Recovery & Revocation Runbook

---

## 1. Interrupted Cloudflare DKG Share Import (Durable Receipt Recovery)

**Fail-closed rule:** a DKG share import receipt in `RESERVED` is never resumed automatically. The reservation is permanent for that `session_id` + `key_id` + party tuple. The importer must not overwrite an existing output, infer success from a file's presence, or convert a reservation to `COMMITTED` without completing the original verified import and durable-write path.

If the import process exits, the host loses power, or the result is ambiguous:

1. Stop further DKG/import activity for the affected peer. Do not rerun the same import command and do not reuse its session, key ID, party index, or output path.
2. Preserve the peer state database, configured share directory, any output file (including partial or apparently complete sealed files), service logs, Cloudflare envelope reference, and host evidence. Do not delete, rename, replace, chmod, copy over, or manually edit any of them.
3. Record the exact peer/party, session ID, key ID, envelope digest, configured output path, process exit/error, and incident time in the controlled incident record. Do not place plaintext shares, PINs, KEKs, private keys, or secret environment values in that record.
4. Treat an existing output with a `RESERVED` receipt as ambiguous secret-bearing evidence. Keep the host isolated from signing and preserve the file for witnessed offline forensic review. Do not promote it to `COMMITTED` or load it into a signing session.
5. If the output is absent but the receipt remains `RESERVED`, the reservation still blocks retry. Do not delete the receipt or edit SQLite to release it.
6. The operator and an independent witness must determine whether the host/state can be trusted. For an unresolved or compromised import, provision a clean peer host with fresh state and KEK, revoke/retire the affected ceremony identifiers under the ceremony procedure, and perform a brand-new distributed DKG with a new `key_id` and fresh session. Revalidate all three peers and the public package before enabling signing.
7. Preserve the old database and artifacts under the incident evidence-retention policy until independent review and disposition are documented.

A `COMMITTED` receipt is different: the importer permits only an exact binding replay and verifies the existing sealed regular file's owner, permissions, size, and SHA-256 against the committed receipt. Any missing file, changed digest, path conflict, or unsafe file type is an incident; never repair it by editing the receipt.

### Public Package and Imported Share Consistency (Mandatory Release Gate)

- **Current software path:** the Cloudflare phase-4 response now carries the serialized canonical DKLs23 `PublicKeyPackage` plus a peer Ed25519 attestation; the native retrieval/import path validates the peer/session/key/party/group-key/chain-code bindings and re-seals the imported share through the configured local `ShareProtectionProvider`. The native peer then performs the mandatory public-package/share verification described below. These are source-level controls only until exercised on the actual three production peer hosts.
- **Import-only checks are insufficient:** envelope digest, party/session/key bindings, successful decryption, and a readable sealed file alone do **not** establish that the decrypted `poly_point` matches that party's `verifying_share`. Only the subsequently wired `verify_local_share_with_authenticated_package` boundary performs the canonical package and local-share check. Do not describe import-only success as cryptographic share/package verification.
- Before enabling signing for a new or repaired key, obtain the canonical public package through the approved ceremony output and independently verify on each peer that: (1) package `key_id`, threshold `2`, and share count `3` are exact; (2) the peer's decrypted Party index is its configured index; (3) `G * poly_point` equals that party's `verifying_share` in the package; (4) each peer's group public key equals the package verifying key; and (5) chain code and derived public addresses match the approved ceremony manifest.
- **Source implementation status (2026-12-28):** the peer-side verification is now wired into `validate_key_share_preflight`, `handle_round1` (before derivation, reservation, and DKLs23 signing), `handle_refresh_phase1`, and `handle_repair_term` in `services/custody-signer/src/peer/mod.rs`. It requires a durably committed authenticated package, verifies the three distinct peer Ed25519 attestations, checks the 2-of-3/3-share parameters and party index, and verifies the local `G * poly_point` against the corresponding canonical verifying share. The authenticated package and signing-boundary behavior are documented in `PUBLIC_PACKAGE_AUTHENTICATION.md` and `SIGNING_SECURITY_BOUNDARY.md`; the new Rust boundary suite contains four tests.
- **Acceptance boundary:** this closes the prior source-level implementation gap, but it does not prove a real deployment. The current report records local tests using disposable keys; no three independent production peers, physical tokens, witnessed mainnet DKG ceremony, or live customer-fund signing have been accepted. Keep all production signing and financial release gates closed until the real peer/HSM ceremony, package installation, share verification, recovery drills, and independent review pass on the actual hosts.
- **Cloudflare compatibility boundary:** the Cloudflare Worker/Durable Object DKG branch is a separate compatibility path. Its Worker secret-wrapped share envelope is software-held key protection, not a hardware HSM. A Cloudflare phase-4 completion or a successful native test harness does not substitute for each native peer's hardware-backed local share protection and live deployment acceptance.
- Never reconstruct missing verifying shares from a single peer response, edit the package to fit a local share, or accept a match based only on the group public key.

### Partial Cloudflare DKG Phase-4 Completion (Durable Gateway Receipts)

- The gateway stores one immutable phase-4 completion receipt per `(session_id, party_index)`, including `key_id`, normalized group public key, and SHA-256 of the exact peer response. The receipt is committed to the gateway SQLite WAL database before the peer is counted as complete.
- The ceremony is globally complete only when receipts exist for all three distinct parties and all three agree on both `key_id` and public key. A mismatch or conflicting replay is a hard stop; never edit or delete receipts to make the barrier pass.
- If the coordinator stops after one or two peers complete, preserve the gateway DB and restart the coordinator against the **same session ID**. It re-queries each peer's phase-4 execute endpoint; a peer with an atomically committed phase-4 record returns its exact committed response, which can then be recorded/reconciled locally. The gateway's existing identical receipt is accepted idempotently.
- Do not mark the ceremony globally complete based on a subset of receipts, and do not import shares or enable signing until the three-peer durable barrier and independent public-package/share checks pass.
- If a peer reports an indeterminate phase-4 transition (its DKLs23 state was consumed but its atomic share/journal/outbox commit cannot be confirmed), do not retry or clear its write-ahead reservation. Quarantine that peer/session and preserve its Durable Object state and logs. Independent operators must determine whether a clean three-peer replacement ceremony with a new `key_id` and session is required. Never infer completion from a public key returned by another peer.

---

## 2. Routine Proactive Distributed Share Refresh (`RefreshComplete`)

**When to run:** Quarterly rotation, after any staff access change, or after repairing a lost peer.

```bash
wayones-custody-signer distributed-refresh <key_id> <public_package_json>
```

- Uses DKLs23 `refresh_complete_phase1..4` across all `n = 3` peer daemons with `SealedPeerMessage` E2E encryption.
- Properties:
  - Updates polynomial shares (`poly_point`), OT multiplication gadgets (`mul_senders` / `mul_receivers`), and `zero_share` seeds on each peer independently.
  - Merges updated `verifying_shares` into `<key_id>.public_package.json`.
  - Preserves the group public key (`pk`), `chain_code`, exported `accountXpub`/`accountZpub`, and **all existing deposit & hot-wallet addresses** (zero address migration required).
  - Invalidates any previously compromised single share from before the refresh epoch.
  - The sealed-share store serializes refresh replacement with a persistent per-share OS lock and rechecks the exact phase-1 envelope digest while holding it; a concurrent stale refresh fails closed instead of overwriting the newer share. Preserve the service-owned share directory and never remove active `.replace.lock` sidecars.

---

## 3. Single Peer Loss Recovery (`distributed-repair` + Automatic `RefreshComplete`)

If Peer `k` (`1`, `2`, or `3`) experiences unrecoverable hardware failure or suspected isolated single-share compromise:

1. Immediately revoke Peer `k`'s mTLS client certificate and update Peer `k`'s replacement Ed25519 / ECDH box public keys in `CUSTODY_PEER_DIRECTORY` on `{i, j}` and `CUSTODY_PEER_ENDPOINTS` on Gateway (no shared secret rotation needed because each peer holds an independent keypair).
2. On a clean replacement host for Peer `k`, provision a fresh OS disk, fresh `CUSTODY_PEER_KEK_FILE`, fresh mTLS cert, and fresh SQLite state DB, and boot `wayones-custody-signer peer` for `CUSTODY_PEER_INDEX=k`. Do not copy the failed peer's SQLite DB or sealed share onto the replacement.
3. Execute the distributed repair command from the Gateway/coordinator host:

```bash
wayones-custody-signer distributed-repair <key_id> <k> <i,j> <public_package_json>
```

   - Each healthy helper `{i, j}` first verifies its own sealed share against its committed, three-peer-Ed25519-attested canonical public package. Its repair response carries that authenticated public package alongside the DKLs23 `repair_term` encrypted strictly to replacement Peer `k`'s `box_pubkey_hex` (`SealedPeerMessage`).
   - The coordinator requires both helpers to identify the expected party and return byte-identical authenticated package evidence whose embedded DKLs23 public package matches the requested ceremony package. Helper disagreement, missing attestations, invalid signatures or package mismatch fails closed before assembly.
   - Replacement Peer `k` validates all three peer Ed25519 attestations, checks that the supplied DKLs23 package matches the authenticated package, decrypts/assembles its hollow share, verifies `G * poly_point` against its own verifying share and checks the session, group public key and chain-code bindings.
   - The replacement seals the reconstructed share with its new `KEK_k` and durably installs the authenticated public-package file + receipt into its fresh local share directory and fresh SQLite state DB. No manual DB editing, unsigned package copy, or reuse of the failed peer's state is permitted.
   - Only after the package/share verification and durable receipt commit does the replacement report assembly complete. The coordinator **automatically immediately triggers** `coordinate_distributed_refresh` (`RefreshComplete`) across `{1, 2, 3}` to populate fresh OT/zero-share seeds, rotate the shares, and install the new epoch's three-peer-attested package on all peers. Refresh preflight remains fail-closed if any package receipt or share binding is absent.
4. Re-verify `pk` and chain code remain unchanged, confirm the new epoch and package receipt on all three peers, and run a testnet smoke test across `{1,2}`, `{1,3}`, `{2,3}`. Do not restore signing permission before an independent witness verifies the replacement evidence and the release checklist is complete.

---

## 4. Compromised Gateway / Attestor / Quorum Incidents

### Compromised Gateway Host
- **What an attacker can/cannot do:** Gateway holds **zero key shares** (`KEK` absent) and **cannot mint `SignedPolicyAuthorization` attestations**. Peers reject tampered destinations, amounts, or unsigned intents even from an authenticated Gateway.
- **Response:** Revoke `gateway.custody.internal` mTLS cert and `CUSTODY_TRUSTED_GATEWAY_PUBKEY_HEX` on all 3 peers; provision fresh Gateway Ed25519 key + mTLS cert + HMAC secret.

### Compromised Policy Attestor Key
- **Response:** Remove old `attestorKeyId` from `CUSTODY_TRUSTED_ATTESTOR_PUBKEYS` on both Gateway and all 3 Peers immediately; revoke any suspicious `attestationId`s via `CUSTODY_REVOKED_ATTESTATIONS`; issue fresh HSM/external Ed25519 attestor keypair.

### Interrupted Signing or Ceremony Session After Crash / Restart
- Each peer atomically consumes the attested task index in its durable `signed_task_mask` before entering DKLs23 phase 1. This is deliberately at-most-once: a crash, lost response, later phase error, or duplicate-session rejection after reservation may leave the task index permanently consumed even if no signature was completed.
- Never retry the same `attestationId` + `taskIndex` after an ambiguous peer failure. First reconcile the gateway operation, peer audit/phase records, and chain broadcast state. If no exact signed envelope was durably completed and no transaction was broadcast, retire the incomplete operation and obtain a fresh policy authorization/attestation and new operation/session identifiers before retrying. Do not clear `signed_task_mask`, edit peer SQLite rows, or reuse an attestation to force a retry.
- On peer restart, `DurableState::open()` executes `retire_interrupted_sessions_on_startup()`, permanently retiring all in-flight `peer_seen_sessions` (`phase_completed BETWEEN 1 AND 3`) and `peer_ceremony_sessions` (`phase_completed BETWEEN 1 AND 3`) to `phase_completed = -1` (`CUSTODY_PEER_SESSION_INTERRUPTED_RETIRED`). In-flight protocol sessions are never resumed across restarts.
- In PostgreSQL, `retire_interrupted_custody_signer_operations()` transitions expired incomplete `RESERVED`/`SIGNING` rows to `'EXPIRED'`, while preserving `'SIGNED'`/`'BROADCASTED'`/`'CONFIRMED'` rows for exact-byte idempotent recovery without minting a second transaction.

### Compromised Threshold (`>= 2` Shares Compromised)
1. Activate WAYONES `global_kill_switch_active = true` (`npm run emergency:halt`), disabling all withdrawals, sweeps, transfers, and new deposit allocations.
2. Execute emergency key-ID revocation on Gateway & Peers (`CUSTODY_ALLOWED_KEY_IDS` removes compromised `key_id`).
3. Perform a brand-new distributed 2-of-3 DKG under new `key_id` + fresh KEKs on clean hosts.
4. Sweep remaining unaffected assets to the newly ceremony-derived hot wallets before re-enabling operations under audit sign-off.

---

## 5. Legacy Exportable Vault Key Decommissioning

Do NOT delete legacy Render/Vault private-key or mnemonic variables until:
1. Full balance and historical deposit address inventory completes against on-chain UTXO/account state.
2. All funds on legacy derived addresses are swept to new threshold-controlled wallets or explicitly reconciled.
3. Archived encrypted emergency recovery record is verified offline.
