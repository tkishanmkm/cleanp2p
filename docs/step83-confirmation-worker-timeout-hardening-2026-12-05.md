# Step 83 - EVM confirmation provider timeout hardening (2026-12-05)

## Implementation

- Added shared `src/lib/blockchain/provider-timeout.mjs` with a generic Promise deadline that clears its timer on both resolve and reject.
- Wrapped the initial EVM RPC batch (receipt, transaction, chain tip, provider chain ID) in a 20-second deadline.
- Wrapped the canonical block lookup in a separate 10-second deadline.
- Added a `finally` cleanup around the EVM provider so `provider.destroy()` runs on success, invalid evidence, RPC error, and timeout.
- Timeout and provider errors return no chain evidence. The existing worker path therefore does not invoke the credit RPC; its per-deposit `finally` releases the unconsumed owner-token lease for retry. The database lease-fenced RPC remains the final authority for credit.

## Verification

Focused regression run: **36/36 PASS** across provider timeout, chain verification, credit response contract, lease migration, HTTP POST/HMAC, approval gates, health and scheduler isolation.

The new provider timeout test executes the actual shared helper against a never-resolving Promise and verifies the timeout rejection, then verifies a successful operation passes through. Source-contract checks confirm both EVM deadlines, transport destruction in `finally`, no-credit guard, and lease-release finalizer.

`git diff --check`: PASS.

Full TypeScript typecheck/build was not run because this clean isolated worktree has no `node_modules`; no dependency installation was performed. No live provider request, deployed HTTP dispatch, database-backed HMAC replay test, or schema-matched multi-session lease retry rehearsal was performed. These remain separate integration evidence requirements.

## Safety and operational state

No production/staging SQL, RPC, Vault, Cron, feature flags, deployment, or financial state was changed. No secrets were read. No real deposit credit was attempted. Confirmation scheduling and deposit credit remain gated; withdrawals remain disabled and the global kill switch remains active.

## Remaining Step 83 integration evidence

- Run provider failure/recovery against a deterministic mocked JSON-RPC transport and assert the transport is destroyed after timeout.
- Rehearse timeout -> no credit -> lease release -> reclaim/retry in the schema-matched disposable database.
- Exercise HMAC expiry and duplicate request-ID rejection against the actual verifier RPC in an isolated database.
- Verify deployed route dispatch only after explicit operational approval; do not activate Cron or credit flags as part of this test.

Step 83 code hardening is implemented; production integration proof and activation remain outstanding.
