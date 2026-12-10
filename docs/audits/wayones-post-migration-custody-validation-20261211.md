# WAYONES Post-Migration Custody Validation — 2026-12-11

Project: production Supabase `paxonesflow` (`eaiwgfxoiwxepinvcykg`)
Repository: `tkishanmkm/cleanp2p`
Branch: `main`
HEAD: `9c13541d7a7397b5b1153b8e98a479a8b580333b`

## Production schema
The chain-aware `hot_wallet_config` migration is applied and present in production migration history.
- Configuration rows: 0.
- Unique key: `(network, asset_symbol)`.
- Supported network/asset and threshold CHECK constraints are present.
- New rows default to inactive.
- RLS remains enabled with the deny-all policy; browser/public grants remain absent.
- Existing financial switches remain safe: withdrawals false, global kill switch true, UTXO withdrawals false.
- Only the read-only wallet reconciliation cron is scheduled, active every five minutes.

## Local validation
- `npm run typecheck`: PASS.
- `npm run build`: PASS; production build compiled and generated all 33 static pages. Next.js emitted repository-wide lint warnings, no build errors.
- `npm run test:all`: PASS.
- Targeted custody regression set: 35/35 tests PASS (chain-aware config, worker approval gates, UTXO quorum, provider contracts, migration candidate guards).
- Targeted ESLint: 0 errors; one existing warning in `src/jobs/worker-config.ts` for generic object injection.
- `git diff --check`: PASS; only Git line-ending normalization notices.
- The Deno key-attestation test could not be rerun locally because Deno is not installed/on PATH on the connected Windows device. The already-deployed wallet-cron-runner v13 previously completed its scheduled read-only attestation with EVM, TRON, BTC and LTC all PASS.

## Live deployment and working tree
- Render `wayones` remains live at commit `9c13541d7a7397b5b1153b8e98a479a8b580333b`, the current local HEAD.
- The custody monitor, worker-gate, quorum and migration changes in the local worktree are not in that deployed commit.
- The worktree contains unrelated user changes. No reset, stash, stage, commit, push or Render deployment was performed.

## Production readiness RPC result
State remains `blocked`; blockers:
1. `NO_CUSTODIAL_WALLET_FIXTURES`
2. `NO_ACTIVE_OWNED_DEPOSIT_ADDRESSES`
3. `NO_ACTIVE_HOT_WALLET_CONFIG`
4. `MISSING_SUPABASE_FINANCIAL_WORKER_CRON_DISPATCH`
5. `BTC_LTC_UTXO_WITHDRAWALS_RELEASE_INTERLOCK_DISABLED`

All provider endpoint secret names and all custody key/address secret names are present in Vault. No secret values were read.

## Financial worker dispatch review
- `pg_cron` and `net.http_post` are available.
- The only active wallet cron is `wayones-wallet-readonly-reconciliation`.
- The deposit sweeper endpoint accepts `CRON_SECRET_KEY`, `CRON_SECRET` or the legacy `WORKER_SECRET` and independently requires both sweeper enablement and broadcast approval flags.
- The withdrawal endpoint accepts `WITHDRAWAL_WORKER_SECRET` or `WORKER_SECRET`; its shared worker boundary requires the three independent withdrawal flags and the database circuit breakers before any queue claim.
- The Render service-level variable list did not include `CRON_SECRET_KEY`, `CRON_SECRET`, `WITHDRAWAL_WORKER_SECRET` or `WORKER_SECRET`. Render's listing omits variables inherited from linked Environment Groups, so those group values remain unverified.
- Supabase Vault currently exposes only the dedicated read-only wallet Cron authentication names among the worker/Cron-related secrets. The existing `wayones_wallet_cron_token` is explicitly scoped to the read-only Edge Function and must not be reused for financial worker routes.

## Safety outcome
No wallet was activated, no customer wallet/address fixture was created, no financial cron was scheduled, no deposit/withdrawal/sweep/broadcast ran, and no release interlock was enabled. Antigravity was not required.


## Follow-up finding: dedicated financial worker credentials absent
User confirmed on 2026-12-11 that both `CRON_SECRET_KEY` / `CRON_SECRET` and `WITHDRAWAL_WORKER_SECRET` are absent from Render service configuration. The Render service-level listing also omitted them; inherited Environment Group variables were checked with the user and confirmed absent.

Supabase Vault currently contains only the dedicated read-only wallet Cron credential names among worker/Cron-related secrets. The existing read-only `wayones_wallet_cron_token` is not reusable for financial endpoints.

### Critical deployment safety finding
The currently deployed Render commit is `9c13541d7a7397b5b1153b8e98a479a8b580333b`.
At that deployed HEAD:
- `/api/cron/sweeper` does not yet enforce the separate `depositSweeper` approval flags.
- `runAutomatedSweeperJob()` does not yet enforce those flags before reconciliation/queue claims.
- The local worktree contains both fail-closed checks, and `tests/deposit-sweeper-worker-approval-gate.test.mjs` verifies they run before any sweep work.
- The withdrawal shared worker does enforce its independent feature flags and database circuit breakers at deployed HEAD.

Therefore do not create or activate a financial sweeper Cron schedule against the current deployed app commit. First publish and deploy the reviewed sweeper route/shared-worker gate. Do not schedule either financial route until both separate endpoint credentials exist and the updated deployed routes have been verified.

No credentials were created, no environment variables were changed, and no financial cron was scheduled in this audit.


## Credential provisioning approved and completed
User approved creation of two dedicated worker credentials in Vault and Render with **no deployment**.

Created independently in Supabase Vault using 32 cryptographically random bytes each (64 lowercase hexadecimal characters):
- Vault name: `wayones_deposit_sweeper_worker_token`
- Vault name: `wayones_withdrawal_worker_token`
- Both values were verified in Vault to be 64-character hex strings and distinct.
- No secret values are included in this report.

Configured on Render service `srv-dc1eip942hec73a581n0` using a merge update with `deploy=false`:
- `DEPOSIT_SWEEPER_CRON_SECRET`
- `WITHDRAWAL_WORKER_SECRET`

The deposit credential uses the purpose-scoped `DEPOSIT_SWEEPER_CRON_SECRET`, not generic `CRON_SECRET_KEY`, because the latter is accepted by multiple unrelated cron/admin routes. The local `/api/cron/sweeper` route now accepts the dedicated variable while retaining existing legacy fallbacks. Its two explicit sweep approvals remain mandatory before price refresh or sweep dispatch.

### Verification
- Vault names present; both values have expected length/format and are distinct.
- Render environment listing confirms both variable names are saved.
- Render update explicitly returned: no deploy triggered.
- Latest Render deploy remains live at commit `9c13541d7a7397b5b1153b8e98a479a8b580333b`; no new deployment was created.
- Dedicated-credential/sweep approval regression suite: 14/14 passed.
- Targeted ESLint and `git diff --check`: exit code 0.
- `npm run typecheck`: PASS.

### Activation boundary
The currently live Render process does not load the new variables until a future deployment. The local route change is also not yet deployed. No Cron schedule was created, no financial worker was invoked, and no worker enablement/broadcast approval flags were set. This is credentials provisioning only.
