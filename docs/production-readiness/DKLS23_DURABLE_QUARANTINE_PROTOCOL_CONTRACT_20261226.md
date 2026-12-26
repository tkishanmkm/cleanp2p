# DKLs23 Durable Quarantine Protocol Contract

**Status:** implementation in progress; NOT a production approval  
**Updated:** 2026-12-26  
**Applies to:** pinned DKLs23 v0.6.2 at `beb6d3b066f870421e1707a22bd400b735e300d7`

## Security invariant

If any participant returns `AbortKind::BanCounterparty(p)`, the affected key must not be used by signing, DKG, refresh, repair, recovery, or share-maintenance operations until an explicit, audited recovery ceremony completes. Party indexes must be interpreted using the authenticated DKLs23 roster, never inferred from HTTP order.

A recoverable abort is not a ban. A malformed, missing, unauthenticated, or unparseable abort must fail closed for the affected operation.

## Implementation now present in the PR branch

The current branch source contains the following mechanisms. Their presence is not equivalent to successful compilation or runtime verification.

1. **Peer durable lock:** SQLite tables `peer_quarantine_incidents` and `peer_quarantined_keys` persist immutable incident records and a permanent per-key lock.
2. **Peer quarantine RPC:** a dedicated peer endpoint validates the authenticated gateway identity, request signature, timestamp, nonce replay protection, incident digest, and configured party roster before persisting the lock and acknowledging.
3. **Peer operation fencing:** peer-wide read/write operation gating is used to drain in-flight peer operations before the quarantine endpoint commits and acknowledges. Durable key checks are present in selected signing/ceremony state transitions and operation entrypoints; full route coverage remains an acceptance requirement.
4. **Gateway reservation fencing:** gateway intent reservation and completion transactions check the durable key lock. A gateway operation read/write gate drains in-flight signing requests when a BanCounterparty is handled.
5. **Atomic gateway outbox:** the gateway now writes the incident, permanent key lock, and complete immutable peer fan-out plan in one SQLite transaction. The stored request is bound to incident ID, key ID, and incident digest; retry attempts with a changed roster or payload are rejected.
6. **Restart reconciliation:** the gateway starts a background reconciler before serving requests. It scans pending outbox incidents immediately and every 30 seconds, validates the stored request binding/digest, contacts only the exact configured party indexes still marked PENDING, checks the returned incident/key/digest/party/locked fields, and persists each acknowledgement. Failures leave the key locked and pending; there is no automatic unlock.

## Important limits and unresolved gates

- **No successful Rust verification yet:** the current head has no reported GitHub check run or commit status. Formatting, compilation, tests, and runtime behavior are unverified.
- **CI workflow:** a narrow pull-request workflow for `cargo fmt --check` and `cargo test --locked --all-targets` has been added. It has not produced a run for the current head.
- **Atomicity and recovery tests:** file-backed restart tests and binding-mismatch rollback tests have been added, but have not been executed. Multi-connection concurrency tests and end-to-end restart/retry tests using a fake peer transport are still required.
- **Coordinator coverage:** gateway-facing DKG and RefreshComplete wrappers now run under the gateway operation fence and escalate parsed typed BanCounterparty errors through the same durable cluster-wide quarantine outbox. The raw lower-level coordinator functions remain available inside the crate; callers must use the gateway wrappers. Distributed repair still needs a gateway wrapper and typed-abort normalization for repair-term/assemble failures.
- **Acknowledgement assurance:** the current response is bound to incident/key/digest/party/locked and transported over authenticated TLS. An independent application-level signature over the acknowledgement and explicit negative tests for peer identity substitution remain to be demonstrated.
- **Complete peer coverage:** peer signing rounds 2–4, DKG phases 2–4, and refresh phases 2–4 now re-check the durable key quarantine before mutating ceremony state. Phase-1 and repair entrypoints already check the lock. This needs compilation and adversarial tests, and all share-unseal, recovery, export, and maintenance paths still require a complete audit.
- **Operational observability:** pending incident counts and per-peer retry status need a safe, authenticated operator visibility path. Do not expose abort payloads or sensitive incident details publicly.

## Recovery policy

There is no automatic unban, timeout, TTL, or administrative boolean override. Recovery requires an operator-reviewed incident, peer credential/host investigation, revocation or replacement of the affected peer identity, a separately authorized share-repair or DKG/refresh ceremony, address/public-key invariance verification, and two-person approval. Recovery must be recorded in the tamper-evident audit chain and acknowledged by every peer.

## Required acceptance tests before merge

- Serialize/deserialize the pinned DKLs23 Abort and preserve all fields, party indexes, and reason.
- Valid BanCounterparty incident locks the key on gateway and every peer.
- Restart gateway and every peer; locks and pending fan-out survive.
- Reconciler retries only unacknowledged peers with the exact original request and never unlocks.
- A peer that does not acknowledge keeps the gateway key locked and blocks signing.
- Replayed identical incidents are idempotent; conflicting incident, digest, payload, or roster is rejected.
- Forged, stale, replayed, wrong-roster, wrong-key, wrong-session, and wrong-digest requests are rejected.
- A Recoverable abort does not create a permanent ban; malformed aborts stop the operation fail-closed.
- Concurrent signing reservation/completion and quarantine cannot return a signature after quarantine wins.
- Every peer signing, DKG, refresh, repair, recovery, and maintenance route rejects a quarantined key before share access.
- DKG/refresh typed aborts are propagated through the same gateway quarantine path; direct callers must be prevented from bypassing the gateway wrappers.
- Authenticated peer identity and acknowledgement substitution tests pass.
- Full locked Rust test suite and CI pass on the exact PR head.

## Release gate

Keep mainnet signing, deposits-to-sweep, sweeps, and withdrawals disabled until all acceptance tests pass, independent security review is complete, the signer is deployed consistently to all peers, and production peer identity and key-ceremony evidence are verified. No production database, credentials, key material, deployment, or customer funds are changed by this branch work.
