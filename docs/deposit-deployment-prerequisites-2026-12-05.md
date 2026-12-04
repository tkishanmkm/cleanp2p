# Deposit deployment prerequisites and staging parity

Review date: 2026-12-05
Scope: read-only verification of the first-deposit wallet-asset candidate and the deposit-ingestion/confirmation/credit dependency chain. This is an audit record, not deployment approval.

## Executive result

- The first-deposit candidate's exact replacement anchor matches the current production `process_deposit_atomic` function exactly once. The current production function still contains the old `WALLET_ASSET_NOT_PROVISIONED` branch; the candidate has not been applied.
- Production's wallet/ledger schema supports the reviewed candidate: `wallet_assets` has `UNIQUE (user_id, asset_symbol)`, non-key zero defaults for the reserve buckets, and `ledger_entries` has both `asset` and `crypto` columns. Production currently has zero `wallet_assets` rows, zero ledger rows, and zero invalid wallet balances.
- The staging project is not schema-matched to production or to the current migration lineage. It has five recorded migrations and an older wallet model; it cannot be used to rehearse the current first-deposit candidate or confirmation worker.
- Production has the pending-deposit registration and lease-fenced credit RPCs, but it does not have the current HMAC dispatch verifier/health migrations, the Vault app-origin secret, or an active confirmation dispatch job. The HMAC route in current application source therefore fails closed against the current production database until its prerequisite migration is installed.
- No production or staging writes, RPC calls, migrations, Vault reads of secret values, schedule activation, financial processing, or deployments were performed.

## Production versus staging

| Check | Production `eaiwgfxoiwxepinvcykg` | Staging `tazvjyrdondcrdrkggqe` |
|---|---|---|
| Recorded migration versions | 325; latest `20261203115634` | 5; latest `20261129030108` |
| `wallet_assets` model | `user_id`, `asset_symbol`, `balance`, `reserved_balance`, `ad_reserved_balance` | `wallet_id`, `asset_code`, `available`, `locked_escrow`, `locked_withdrawal` |
| `ledger_entries` model | Includes `asset` and `crypto` | Uses `asset_code`, `delta_available`, `delta_locked`, `available_after`, `locked_after`; no `asset`/`crypto` columns |
| Canonical `process_deposit_atomic` | Present with the reviewed signature | Missing |
| `register_pending_deposit` and lease RPCs | Present | Missing |
| Confirmation dispatch verifier | Missing | Missing |
| Wallet custody readiness/probe RPCs | Present | Missing |

Staging does contain two older postgres-owned `process_confirmed_deposit` overloads with `SECURITY DEFINER` and `search_path=public`. Those are not substitutes for the current canonical credit RPC or its lease-fenced wrapper, and they do not provide the production privilege/search-path contract. Do not apply the first-deposit candidate to staging: its target function and wallet/ledger shape do not satisfy the migration's preconditions.

## First-deposit candidate preflight

The candidate is `supabase/migrations/20261203144955_initialize_wallet_asset_on_first_deposit.sql` and remains candidate-only.

Production read-only catalog checks confirmed:

- Exact target signature: `process_deposit_atomic(text,text,text,numeric,text,integer,bigint,text,text,integer,text)`.
- Owner `postgres`, `SECURITY DEFINER`, `search_path=pg_catalog`; the raw inner function is not directly executable by `anon`, `authenticated`, or `service_role`. The service-role entrypoint is `process_deposit_atomic_with_lease`.
- The complete old wallet-asset lookup/corruption-guard block in the candidate occurs exactly once in the live function. The new reconciliation marker and safe insert are absent, confirming the candidate has not already been applied.
- `wallet_assets` has the exact unique key `(user_id, asset_symbol)`. `reserved_balance` and `ad_reserved_balance` both default to zero. `ledger_entries.asset` and `ledger_entries.crypto` exist for the historical-activity guard.
- Enabled asset codes observed: `BNB`, `BTC`, `ETH`, `LTC`, `TRX`, `USDT`. Counts: zero `wallet_assets`, zero `ledger_entries`, zero invalid wallet balances.

The candidate's purpose remains narrow: initialize a zero-value asset row only when no prior ledger activity exists for that user/asset; otherwise fail with `WALLET_ASSET_REQUIRES_RECONCILIATION`. It preserves the existing advisory lock, unique-key conflict handling, row lock, credit logic, and inner-RPC privilege boundary. Its prior disposable PostgreSQL 17 rehearsal is recorded in Step 79. This does not authorize production application or enable customer deposits.

## Deposit pipeline dependency chain

1. **Ingress and candidate registration.** Current scanner/webhook source paths call `register_pending_deposit` and set confirmations to zero. The ingestion module registers pending candidates; it does not call the balance-credit primitive. The compatibility listener route requires `DEPOSIT_WORKER_SECRET`; `/api/workers/deposit-worker` and `/api/cron/indexer` also expose compatibility ingestion entrypoints. Their success responses now explicitly report `credited=false` and `creditedCount=0` with no-store headers so operators cannot confuse scan registration with wallet credit. The checked-in standalone daemon starts ingestion only when `RUN_STANDALONE_WORKER=true` and `WAYONES_WORKER_ENABLE_DEPOSIT_INGESTION=true`.
2. **Database claim.** Production has `claim_pending_deposit_confirmations(text,integer,integer)` and `release_pending_deposit_confirmation_claim(uuid,text)`, both postgres-owned `SECURITY DEFINER` functions with empty `search_path`, executable by `service_role` only. The application worker claims a bounded batch with an owner token and releases unconsumed leases.
3. **Independent chain evidence.** `src/jobs/confirmationsWorker.ts` independently checks EVM chain ID, canonical receipt/block hash, token contract, recipient, amount and event index; BTC/LTC output index and value; and TRON solidified inclusion plus the exact USDT event. It refuses unsupported or mismatched stored confirmation thresholds. Ingress-supplied confirmations do not authorize credit.
4. **Lease-fenced credit.** The worker invokes `process_deposit_atomic_with_lease`, not the raw inner RPC. Production confirms the wrapper is `service_role`-executable while `process_deposit_atomic(...)` remains non-executable by application roles. The worker accepts only exact `CONFIRMED` or `ALREADY_CREDITED` result shapes.
5. **Dispatch authentication and approval.** Current `/api/workers/confirmations` accepts signed POST only and calls `verify_deposit_confirmation_worker_signature` before checking both `WAYONES_WORKER_ENABLE_DEPOSIT_CONFIRMATIONS` and `WAYONES_WORKER_DEPOSIT_CREDIT_APPROVED`. Production does not yet have that verifier RPC because migration `20261204180000_secure_deposit_confirmation_worker_dispatch.sql` is absent from production migration history. The endpoint therefore fails closed against the present production schema.
6. **Scheduled dispatch and health.** The dispatch migration creates a dedicated Vault HMAC credential and installs `wayones-deposit-confirmation-worker` inactive. It also requires the `wayones_app_base_url` Vault secret before scheduling. The required `wayones_app_base_url` secret is missing from production Vault metadata. The dedicated worker token is generated and stored by the dispatch migration itself; its absence is expected while that migration remains unapplied. Health migration `20261204190000_deposit_confirmation_worker_health.sql` is also unapplied. The production `cron.job` inventory has five active jobs; none dispatches `/api/workers/confirmations` or invokes the deposit listener. The only wallet job is `wayones-wallet-readonly-reconciliation` every five minutes, which remains observation-only.

Production controls observed during this read-only audit: `prevent_withdrawals=true`, `withdrawals_enabled=false`, `global_kill_switch_active=true`, and `utxo_withdrawals_enabled=false`. These were not changed. Runtime deployment environment flags were not inspected; their live values are not asserted here.

## Release gates and required next work

- Keep the first-deposit migration candidate unapplied until a disposable schema-matched PostgreSQL rehearsal is repeatable against the exact production signature and grants, then obtain a separate production migration approval.
- Do not use the current staging project as migration proof. Before using it, restore a reviewed migration lineage and reconcile the current wallet/ledger schema; alternatively, use a disposable database built from the reviewed production schema without copying customer data or secrets.
- Restore/verify the HMAC dispatch verifier and health migration source against production catalog state, provision the approved HTTPS app-origin configuration through the controlled Vault process, and deploy the matching application route before any schedule activation is considered.
- Establish an explicitly approved, observable pending-only scanner trigger. Confirm the running scanner's worker flag and authentication path without exposing secrets; verify it only registers pending candidates.
- Keep both deposit-confirmation feature flags false during dispatch/auth smoke tests. Require a harmless signed request to return the expected disabled response, then perform separate lease/replay/finality/credit integration rehearsals before any credit approval.
- Require explicit operational approval before applying deployment migrations, enabling a worker, scheduling customer deposit scans, or authorizing any deposit credit.

## Verification evidence

- Production and staging migration history: read-only listings only.
- Production function owner/security/grants, target anchor count, wallet schema/defaults/counts, system/withdrawal controls, Vault secret-name presence, and Cron job metadata: read-only catalog queries only; no SQL function invocation.
- Confirmation dispatch and compatibility-ingress safety suite: 22/22 passed.
- Deposit pipeline contract tests: 9/9 pending registration; 11/11 lifecycle/lease/credit; 7/7 chain verification; 4/4 migration threshold preflight; 6/6 ingress confirmation trust; 2/2 no direct credit.
- `bun run typecheck`: PASS. `git diff --check`: PASS.
- Static/source tests do not replace a schema-matched, multi-session database rehearsal or a live deployment/scheduled-dispatch test.
