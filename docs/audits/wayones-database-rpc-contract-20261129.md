# Step 91 Ã¢â‚¬â€ canonical database/RPC contract audit (2026-11-29)

## Scope and method

Read-only comparison of local Supabase RPC call sites in `src/` against the live `public` function catalog in Supabase project `paxonesflow` (`eaiwgfxoiwxepinvcykg`). The repository is `tkishanmkm/cleanp2p`, branch `main`. No database writes, migrations, source edits, commits, pushes, or deployments were performed for this audit.

The refreshed AST scan on 2026-11-29 found 202 `.rpc(` call occurrences across 621 TS/TSX/JS source files, 119 unique literal RPC names, and zero dynamic RPC names. All call sites include source file, line, and literal argument-key set in `wayones-rpc-caller-ast-20261129.json`. The live catalog comparison recorded identity arguments, named arguments/defaults, result type, owner, `SECURITY DEFINER`, function `search_path`, and `EXECUTE` privilege for `anon`, `authenticated`, and `service_role`.

## Custodial wallet / worker contract findings

The active withdrawal worker contract is present for the core fenced processing path:

- `claim_pending_withdrawals(p_limit integer, p_worker_id text)` exists and is executable by `service_role`; the older one-argument overload exists but is not executable by `service_role`.
- `allocate_onchain_withdrawal_nonce`, `persist_signed_onchain_withdrawal`, `record_onchain_withdrawal_broadcast` (worker-id overload), `process_failed_withdrawal_with_dispatch_lease`, `mark_withdrawal_ambiguous_broadcast` (worker-id overload), confirmation claim/proof/settlement RPCs, and the EVM/TRON proof invalidation RPCs exist with service-role-only execution.
- The EVM/UTXO sweep path includes service-role-only nonce, claim, signed-payload persistence, lease ownership, status-transition, receipt, and UTXO reservation functions. Several old overloads remain present but are not executable by `service_role`; callers must use the worker-fenced signatures.
- `get_wallet_ledger_reconciliation(p_asset_symbol text)` exists, returns the expected table columns for wallet/ledger reconciliation, and is executable by `service_role` only.
- The reviewed worker functions are owned by `postgres`, use `SECURITY DEFINER`, and set an empty `search_path` (`search_path=""`) unless explicitly noted. The `reserve_utxos_for_sweep` worker overload is the empty-search-path, worker-id overload; an older overload remains but has no service-role execution.

## Confirmed contract gaps / unresolved callers

The literal-name comparison found these local names without a same-named live `public` function:

| Local RPC name | Local caller | Audit disposition |
|---|---|---|
| `acquire_withdrawal_worker_lease` | `src/jobs/withdrawalWorkerLease.ts` | REMOVED IN WORKTREE (2026-11-29): unused legacy module deleted after repo-wide reference review; current worker uses per-withdrawal fencing. |
| `renew_withdrawal_worker_lease` | `src/jobs/withdrawalWorkerLease.ts` | REMOVED IN WORKTREE (2026-11-29): only present in the deleted legacy helper. |
| `release_withdrawal_worker_lease` | `src/jobs/withdrawalWorkerLease.ts` | REMOVED IN WORKTREE (2026-11-29): only present in the deleted legacy helper. |
| `admin_adjust_balance_atomic` | `src/lib/admin-balance-adjustment.ts` | RESOLVED IN WORKTREE (2026-11-29): caller now targets the live `admin_adjust_wallet_asset_balance` signature, exact argument names, `admin_balance_adjust:<request UUID>` key and actual return shape. Feature gate remains default-off pending isolated PostgreSQL replay and row-backed verification. |
| `admin_resolve_trade_dispute_atomic` | `src/lib/admin-dispute-settlement.ts` | NOT DEPLOYED; local `20261108043000_restore_atomic_admin_dispute_settlement.sql` provides the full-admin wrapper over live `resolve_trade_dispute`, with audit/event/notification contract. Preflight prerequisites were rechecked read-only and are present; migration is not in production ledger, wrapper absent, and runtime feature gate remains default-off. Do not call the lower-level resolver as a substitute. |
| `admin_bulk_ads_action_atomic` | `src/lib/platform-bulk-actions.ts` | Local function name absent from live catalog; migration source exists locally. Verify migration application and current replacement before release. |
| `activate_support_admin_emergency` | `src/app/api/admin/support-admins/emergency/activate/route.ts` | Local migration source exists; live catalog lacks exact function. Check applied migration state and repair safely before admin emergency workflow release. |
| `set_ad_status_atomic_authorized` | `src/lib/ad-status.ts` and ads toggle route | Local migration source exists; exact function absent from live catalog. Ads workflow contract unresolved. |
| `update_ad_content_atomic_authorized` | `src/lib/ad-content.ts` | Local migration source exists; exact function absent from live catalog. Ads workflow contract unresolved. |

The first three names were confined to the deprecated helper and were removed from the working tree; a static contract test now asserts the per-withdrawal worker fencing path. The admin balance caller is now aligned with the live canonical RPC in the working tree. Five local application call paths remain unresolved for production rollout: the migration-backed dispute wrapper, support-admin emergency activation, bulk ads, ad status and ad content. They are not wallet RPCs, but they prevent marking the whole Step 91 inventory complete.

## Safety and permission observations

- No anon/authenticated execute grant was found on the reviewed custodial worker RPCs.
- Worker-id/lease-token overloads are the service-role-enabled forms for the reviewed withdrawal and sweep RPCs. Legacy overloads that omit worker fencing must not be selected by callers.
- The `service_role` execute check is material: presence of a same-named function alone is insufficient; overloaded RPC resolution and named-argument matching must select the intended worker-fenced signature.
- The initial catalog also contains legacy admin balance/dispute helpers with inconsistent or revoked execute grants. Treat these as retired; do not revive them to satisfy a caller.

## Limitations / next actions

1. Step 91 remains **OPEN**. The scan has not completed AST-level extraction of all 205 invocations, every multiline/dynamic RPC name, every argument-key set, or every return-shape expectation.
2. Resolve the five remaining non-wallet rollout gaps above by checking their exact migration tracker versions, source signatures, live function definitions, grants, and caller payloads. The admin balance caller is aligned locally but remains feature-gated pending isolated transaction tests. The dispute wrapper has a reviewed local migration candidate whose prerequisite checks currently pass, but it is not applied. Do not apply migrations until the Step 99 production approval gate is satisfied and the complete set is reviewed.
3. Complete argument-name and result-shape comparison for every active caller, especially withdrawal reservation/replay, broadcast persistence, confirmation proofs, and sweep status transitions.
4. Run typecheck, targeted tests, and migration preflight after any source/DB repair. Do not treat static catalog presence as proof of successful runtime invocation.
5. Withdrawals remain disabled and the global kill switch remains active. This audit does not authorize enabling either control.

## Result

The core worker-fenced wallet RPC contracts reviewed here are present, but the global RPC contract audit is incomplete and active non-wallet callers have unresolved missing functions. No changes to live data were made. No commit, push, or deployment was made.

## Refreshed AST-to-live-catalog comparison (2026-11-29 22:xx IST)

- AST inventory: 621 source files, 202 RPC invocations, 119 unique literal function names, zero dynamic names. This supersedes the earlier 205-call / 82-name preliminary scan above.
- Live `public.pg_proc` query returned 104 overload rows across 100 of the 119 local names. Nineteen local RPC names have no same-named live function. Among the 100 matched names, every call-site argument-key set is compatible with at least one live named-argument signature (including omitted parameters only where PostgreSQL declares defaults); zero argument-key mismatches and zero ambiguous selected overloads were found.
- For server/worker call sites, every selected matching signature is executable by `service_role`. Selected `SECURITY DEFINER` signatures are postgres-owned and use an empty `search_path`. `reserve_utxos_for_sweep` has a legacy non-worker overload with `search_path=public, pg_temp`, but it is not the selected caller signature and is not executable by service_role; the local worker supplies `p_worker_id` and resolves to the fenced empty-search-path overload.

### Missing local RPC names and migration status

| Missing local RPC | Local migration source | Live ledger |
|---|---|---|
| `issue_registration_proof` | `20261105240000_enforce_verified_registration.sql` | Not applied |
| `activate_support_admin_emergency`, `configure_support_admin` | `20261108033000_restore_support_admin_emergency_contracts.sql` | Not applied |
| `admin_freeze_user_authorized`, `admin_unfreeze_user_authorized`, `admin_update_user_role_authorized`, `admin_update_user_status_authorized` | `20261108041000_restore_admin_user_action_contracts.sql` | Not applied |
| `admin_resolve_trade_dispute_atomic` | `20261108043000_restore_atomic_admin_dispute_settlement.sql` | Not applied |
| `assign_missing_profile_wallet_indexes` | `20261108080000_unify_wallet_index_allocation.sql` | Not applied; legacy application caller retired from the admin route on 2026-11-29; no live profile rows require backfill |
| `admin_set_user_withdrawal_lock_authorized`, `admin_update_user_kyc_authorized` | `20261108081000_restore_admin_kyc_action_contracts.sql` | Not applied |
| `set_ad_status_atomic_authorized` | `20261108082000_atomic_ad_status_mirror_updates.sql` | Not applied |
| `admin_bulk_ads_action_atomic` | `20261108121644_atomic_bulk_ad_controls.sql` | Not applied |
| `update_ad_content_atomic_authorized` | `20261108135907_atomic_ad_content_mirror_updates.sql` | Not applied |
| `persist_signed_tron_sweep_transaction_with_amount` | `20261121210000_persist_tron_sweep_amount_with_signed_payload.sql` | Not applied |
| `claim_confirmed_sweep_finality_check`, `record_confirmed_sweep_finality_observation`, `record_utxo_sweep_finality_proof`, `seed_sweep_finality_baseline_before_confirmation` | `20261128130000_confirmed_sweep_finality_monitor.sql` (also `record_utxo_sweep_finality_proof` in `20261105150000_require_utxo_finality_proof.sql`) | Not applied |

### Wallet-specific release blockers confirmed by live catalog

- `persist_signed_tron_sweep_transaction_with_amount` is called by the TRON sweep path before broadcast but is absent in production. Its underlying `persist_signed_tron_sweep_transaction` worker-fenced RPC is present (postgres-owned, `SECURITY DEFINER`, empty search_path, service_role execute), and `sweep_operations.amount_swept numeric` exists. The missing wrapper migration is therefore a concrete TRON sweep availability gap; the current call fails closed before broadcast.
- `record_utxo_sweep_finality_proof` and `seed_sweep_finality_baseline_before_confirmation` are called in the active sweep-confirmation reconciliation path, but are absent. The corresponding finality migration `20261128130000` is not in the live migration ledger, and its `confirmed_sweep_finality_monitor` / `confirmed_sweep_finality_incidents` tables are absent. BTC/LTC finality-proof persistence and the confirmed-baseline persistence path cannot complete until the approved migration is applied or the caller is safely redesigned; do not bypass these proof gates.
- `claim_confirmed_sweep_finality_check` and `record_confirmed_sweep_finality_observation` belong to exported `runConfirmedSweepFinalityMonitor`; repository search found no caller beyond its own export, so that observation-only monitor is dormant. It still must not be enabled until its migration and tables are deployed and verified.
- `assign_missing_profile_wallet_indexes` is absent and its legacy admin-route caller has now been retired. The endpoint performs read-only integrity counts and fails closed if a gap is ever detected; the newer unified allocator migration is applied. Production currently has zero profile rows, so no backfill is needed.

### Step 91 disposition

Step 91 remains OPEN. The refreshed AST and live-catalog comparison is materially more complete, but the 19 missing names require caller-by-caller replacement/retirement or a migration candidate with exact live-schema preflight, and expected result-shape behavior still needs targeted source/contract review. No migration was applied and no production RPC was invoked for a financial mutation. Withdrawals remain disabled and the global kill switch remains active.

### Wallet-index legacy batch caller retired from application code

The production `claim_next_wallet_index()` and `handle_new_user_wallet_init()` functions are postgres-owned SECURITY DEFINER routines with empty search paths; the profile BEFORE INSERT trigger uses the shared `user_wallet_index_seq`. `handle_new_user()` also allocates from that same sequence. Production currently has zero profiles and zero missing/non-positive wallet indexes. The old `assign_missing_profile_wallet_indexes()` RPC is absent, and its old migration draft references the retired allocator sequence.

The admin wallet-index endpoint no longer invokes that missing RPC. It now performs read-only NULL/non-positive checks, returns no-op success when there are no legacy gaps, and fails closed when a repair is actually needed. The admin UI now labels this as verification rather than allocation. Static route/UI contract tests pass. The refreshed AST/RPC inventory must be regenerated after this caller removal; Step 91 remains open for the remaining mismatches.

### 2026-11-29 refresh after retiring wallet-index legacy RPC

A reusable AST scanner (`scripts/audit-all-rpc-calls.mjs`) now regenerates this inventory. Current count: 621 source files, 201 `.rpc()` call occurrences, 118 unique literal RPC names, zero dynamic RPC names. The removed `assign_missing_profile_wallet_indexes` route call is no longer present. The wallet-index UI was corrected to consume integrity counts rather than stale allocation result fields and no longer claims indexes were allocated. Targeted wallet-index/TRON/finality/logging tests pass 25/25; typecheck and targeted ESLint pass. Step 91 remains open for full live function signature, grants and return-shape reconciliation of the remaining names.


### 2026-11-29 wallet finality migration hardening follow-up

- Closed a database guard gap in the local BTC/LTC finality migration: the `require_utxo_sweep_finality_before_confirmation()` trigger now fires on both INSERT and UPDATE OF status. A row cannot be inserted directly as CONFIRMED to bypass the persisted two-source proof requirement.
- Added a fail-closed migration preflight for `20261105150000_require_utxo_finality_proof.sql` requiring the canonical `sweep_operations` table and its worker lease, status, network and transaction-hash columns before DDL is installed.
- Added a preflight to `20261121210000_persist_tron_sweep_amount_with_signed_payload.sql` requiring the durable base TRON persistence RPC and `amount_swept` column. The monitor migration already checks the UTXO proof table and exact recorder signature before creating its tables/functions.
- Added `tests/sweep-finality-migration-order.test.mjs` covering these prerequisites, the INSERT/UPDATE guard, lease/hash/source binding and dependency order. The finality, TRON wrapper and migration-order suite passes 24/24. Combined wallet-index, finality, TRON and sensitive-logging contract suite passes 30/30.
- Re-ran `npm run typecheck` (PASS), `npm run build:worker` (PASS; 412.6 KB bundle), `git diff --check` (PASS; line-ending notices only), and the RPC AST scanner (621 source files, 201 call sites, 118 literal RPC names, zero dynamic names, zero retired wallet-index callers).
- A fresh read-only production catalog query still confirms all seven new UTXO/TRON/finality tables and RPCs are absent. This is expected: no migration was applied. No Docker, `psql` or `pg_ctl` executable is available on the connected Windows workspace, and the staging database is not a disposable schema-matched target. Therefore PostgreSQL execution/integration testing remains blocked; static contract tests do not replace it.
- No production DDL/DML, financial operations, provider broadcasts, key access, secrets changes, commit, push, deployment or withdrawal enablement. Branch remains `main` at `2e58902b`; the pre-existing worktree changes remain uncommitted. Withdrawals remain disabled and the global kill switch remains active.
- Steps 91, 92, 96 and 98 remain OPEN/PARTIAL; Steps 99?100 remain blocked pending exact migration provenance/approval, disposable DB-backed lifecycle tests, provider-backed evidence and explicit release approval.
