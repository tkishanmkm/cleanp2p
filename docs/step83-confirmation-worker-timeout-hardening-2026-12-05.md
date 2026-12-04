# Step 83 - EVM confirmation provider timeout hardening (2026-12-05)

## Implementation

- Added shared `src/lib/blockchain/provider-timeout.mjs` with a generic Promise deadline that clears its timer on resolve and reject.
- Wrapped the initial EVM RPC batch (receipt, transaction, chain tip, provider chain ID) in a 20-second deadline.
- Wrapped the canonical block lookup in a separate 10-second deadline.
- Added a `finally` cleanup around the EVM provider so `provider.destroy()` runs on success, invalid evidence, RPC error, and timeout.
- Timeout and provider errors return no chain evidence. The existing worker path therefore does not invoke the credit RPC; its per-deposit `finally` releases the unconsumed owner-token lease for retry. The database lease-fenced RPC remains the final authority for credit.

## Verification

Focused regression run: **36/36 PASS** across provider timeout, chain verification, credit response contract, lease migration, HTTP POST/HMAC, approval gates, health and scheduler isolation.

The new provider timeout test executes the actual shared helper against a never-resolving Promise and verifies timeout rejection, then verifies a successful operation passes through. Source-contract checks confirm both EVM deadlines, transport destruction in `finally`, no-credit guard, and lease-release finalizer.

A fresh disposable PostgreSQL 17 cluster was created on loopback port 55434. The Step 82 minimal fixture and exact four reviewed deposit migrations were applied. The new `supabase/tests/deposit_confirmation_timeout_release_step83_rehearsal.sql` passed:
- First worker claims the pending row; simulated provider timeout releases its lease.
- Wallet balance and canonical deposit status remain unchanged; no ledger row is created on the timeout path.
- A second worker successfully reclaims the row.
- Wrong owner token cannot release the second worker's lease.
- Correct owner retry invokes the lease-fenced credit wrapper and credits exactly once.
- Final disposable balance: 51.25 ETH from 50 ETH; exactly one deposit ledger row.
- Result: `STEP83_TIMEOUT_RELEASE_RECLAIM_RETRY_PASS`.

`git diff --check`: PASS. The disposable PostgreSQL cluster was stopped and removed; the pre-existing Windows PostgreSQL service remained running.

Full TypeScript typecheck/build was not run because this clean isolated worktree has no `node_modules`; no dependency installation was performed. No live provider request, deployed HTTP dispatch, or database-backed HMAC replay/expiry test was performed. These remain separate integration evidence requirements.

## Safety and operational state

No production/staging SQL, RPC, Vault, Cron, feature flags, deployment, or financial state was changed. No secrets were read. No real deposit credit was attempted; all financial mutation above occurred only in a disposable local database fixture. Confirmation scheduling and deposit credit remain gated; withdrawals remain disabled and the global kill switch remains active.

## Remaining integration evidence

- Exercise HMAC expiry and duplicate request-ID rejection against the actual verifier RPC in an isolated database with a safe Vault-compatible fixture.
- Verify deployed route dispatch only after explicit operational approval; do not activate Cron or credit flags as part of this test.
- Run TypeScript typecheck/build in an environment with the locked dependencies available.

Step 83 timeout hardening and disposable lease retry rehearsal are complete. Production integration proof and activation remain outstanding.
