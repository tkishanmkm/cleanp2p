# Live RPC gaps and migration dependency order â€” 2026-11-29

## Scope and method

Repository: `tkishanmkm/cleanp2p`, `main`; production Supabase: `paxonesflow` (`eaiwgfxoiwxepinvcykg`). A TypeScript compiler-API scan inspected 622 `src/` TypeScript/TSX files and found 202 `.rpc(...)` call sites, 119 unique literal RPC names, and zero dynamic-name RPC calls (after removal of the unused legacy singleton-withdrawal-lease helper). The machine-readable call inventory is `docs/audits/wayones-rpc-caller-ast-20261129.json`. A read-only production `pg_proc` catalog comparison checked every name, all overload signatures, return types, owner/security-definer/search_path and role execute flags.

## Confirmed missing or incompatible production contracts

### Custodial sweep/finality (release blockers)

| RPC | Caller | Live catalog | Local candidate / finding |
|---|---|---|---|
| `persist_signed_tron_sweep_transaction_with_amount` | `src/jobs/sweeperWorker.ts` | Missing; underlying `persist_signed_tron_sweep_transaction(uuid,text,text,text,text,integer)` exists | `20261121210000_persist_tron_sweep_amount_with_signed_payload.sql`; adds exact six-decimal amount binding in the same transaction as durable signed payload persistence. |
| `record_utxo_sweep_finality_proof` | `src/jobs/sweeperWorker.ts` | Missing; proof table also absent | `20261105150000_require_utxo_finality_proof.sql`; installs two-source BTC/LTC finality proof table and worker-lease-fenced RPC. |
| `claim_confirmed_sweep_finality_check` | `src/jobs/sweeperWorker.ts` | Missing; monitor table absent | `20261128130000_confirmed_sweep_finality_monitor.sql`. |
| `record_confirmed_sweep_finality_observation` | `src/jobs/sweeperWorker.ts` | Missing; monitor table absent | Same `20261128130000` candidate. |
| `seed_sweep_finality_baseline_before_confirmation` | `src/jobs/sweeperWorker.ts` | Missing; monitor table absent | Same `20261128130000` candidate. |

Read-only production checks: `sweep_operations` exists but currently contains zero rows; `utxo_sweep_finality_proofs` and `confirmed_sweep_finality_monitor` do not exist; the three finality monitor RPCs and the UTXO proof RPC are absent. The underlying TRON signed-persistence RPC exists. The finality monitor migration has an explicit prerequisite on the UTXO proof table/function and rejects existing confirmed operations without the required baselines/proofs. With zero sweep rows today, the existing-operation guards have no rows to process, but this is not a substitute for executing the full migration preflight after the dependency is installed.

**Required migration dependency order:** install/review `20261105150000_require_utxo_finality_proof.sql` first; independently install/review `20261121210000_persist_tron_sweep_amount_with_signed_payload.sql`; only then install/review `20261128130000_confirmed_sweep_finality_monitor.sql` (it depends on the UTXO proof contract). Each must be preflighted against the then-current schema, grants, trigger bodies and data counts. Do not replay by filename alone.

### Auth / wallet provisioning

- `issue_registration_proof(text,text,text,date)` is called by `/api/auth/validate-registration` but is absent in production; `registration_proofs` table is also absent. Local candidate `20261105240000_enforce_verified_registration.sql` both creates the short-lived proof store/RPC and alters the `handle_new_user()` trigger. The route fails closed with HTTP 503 if proof issuance fails; public signup is therefore not verified operationally until the migration is installed and the complete auth trigger contract is validated.
- `assign_missing_profile_wallet_indexes()` is called by `/api/admin/wallet-index/assign` but absent in production. Its definition is in older local candidate `20261108080000_unify_wallet_index_allocation.sql`; production already has later migration `20261119174139_step_06_unify_wallet_index_allocator`. Do not replay the older candidate until the later canonical allocator and maintenance route are reconciled. Current route fails closed on a missing RPC.

### Admin/support/ads deployment gaps

- `configure_support_admin` and `activate_support_admin_emergency` are absent; the support-admin tables are also absent. Local candidate `20261108033000_restore_support_admin_emergency_contracts.sql` is not in the production migration ledger.
- `admin_bulk_ads_action_atomic`, `set_ad_status_atomic_authorized`, and `update_ad_content_atomic_authorized` are absent. Local candidates are `20261108121644_atomic_bulk_ad_controls.sql`, `20261108082000_atomic_ad_status_mirror_updates.sql`, and `20261108135907_atomic_ad_content_mirror_updates.sql`. A read-only subset check found the selected table/column dependencies with matching types, but the complete candidate-specific preflight and function body review remains required.
- `admin_resolve_trade_dispute_atomic` is absent; its local candidate `20261108043000_restore_atomic_admin_dispute_settlement.sql` depends on the live `resolve_trade_dispute` contract and verified full-admin predicate. The predicate and `trade_system_events` protections pass read-only checks, but no wrapper is installed or called. The app must not be remapped to the lower-level resolver because the wrapper also writes audit/event/notification records and has a different return contract.

## RPC inventory status

The earlier literal scan reported 82 unique names. The AST scan initially reported 122; after deletion of the unused legacy lease module it reports 119 unique active names and 202 call sites. The canonical production catalog has been compared at name/overload level; a full per-call named-argument and response-shape comparison remains open. The unused `src/jobs/withdrawalWorkerLease.ts` helper and its three obsolete lease RPC calls were removed; the stale database-writing blockchain integration test was replaced by deterministic per-row worker-contract tests.

## Release constraints

- These findings were gathered read-only. No production migration, DDL/DML, balance change, provider broadcast, key access, commit, push or deployment occurred.
- Production withdrawals remain disabled and the global kill switch remains active.
- The Windows PC lacks Docker, Supabase CLI, PostgreSQL client and local Supabase config. The existing staging project is structurally incomplete and has security-advisor errors. A safe schema-matched disposable DB is still unavailable, so DB-backed financial integration tests remain blocked.
- The migration list above is a dependency/review plan, not deployment authorization. The production migration set, Render secret provisioning, and deployment remain behind the explicit release approval gate.
## 2026-11-29 continuation — confirmed sweep migration preflight

Read-only production evidence: `sweep_operations` exists with `id`, `network`, `status`, `worker_id`, `lease_expires_at`, `sweep_tx_hash`, `amount_swept`, and the signed intent columns required by the candidate worker flows. Its live row count is zero. The status constraint includes `PENDING`, `CLAIMED`, `GAS_FUNDING`, `GAS_FUNDED`, `READY_TO_BROADCAST`, `BROADCASTED`, `CONFIRMED`, `FAILED`, and `RECOVERY_REQUIRED`.

The production catalog does not yet contain the UTXO proof table/RPC, the TRON amount-bound signed-payload wrapper, or confirmed-sweep finality monitor objects. The live migration ledger does not list candidate versions `20261105150000`, `20261121210000`, or `20261128130000`. The monitor migration explicitly requires the UTXO proof table and exact proof RPC signature, so the prerequisite UTXO proof migration must precede it. The TRON wrapper calls the already-applied `persist_signed_tron_sweep_transaction(uuid,text,text,text,text,integer)` RPC and binds `amount_swept` in the same transaction.

A code-path gap was closed in the local (not deployed) `20261128130000` migration: the worker previously seeded EVM/TRON baseline evidence before confirmation, but the database did not independently reject a direct CONFIRMED transition lacking that baseline. Added a postgres-only, SECURITY DEFINER, empty-search-path BEFORE INSERT/UPDATE trigger guard requiring the exact sweep id/network/tx hash and persisted block hash/height with `SUCCESS` execution status. The guard does not modify financial state. Static regression test added. Finality and wallet/deposit logging tests pass 19/19.

Release remains blocked: no isolated database-backed migration execution, provider-backed finality evidence, or live lifecycle tests have been completed. No production migration or data write was run.

### TRON signed-sweep amount wrapper ACL and tests

Production default privileges for functions created by `postgres` in `public` currently expose EXECUTE only to `postgres`. The candidate wrapper nevertheless explicitly revokes from `PUBLIC`, `anon`, `authenticated`, and `supabase_auth_admin`, then grants only `service_role` (with owner execution retained). Added static migration contract coverage for its SECURITY DEFINER/empty-search-path boundary, finite positive six-decimal USDT amount validation, and same-lease/same-hash amount persistence. Combined related tests pass 22/22. This is not a live SQL execution or a substitute for isolated database/provider integration.


## 2026-11-30 production ledger and schema recheck (read-only)

The production migration ledger confirms the prerequisites are not all missing: the durable TRON signed-transaction base migration is applied as `20261102204103_durable_tron_sweep_and_safe_retry`, and the UTXO reservation chain is represented by the canonical applied migrations `20261129091927_protect_signed_utxo_reservations`, `20261129091931_proven_utxo_conflict_resolution`, and `20261129091935_bind_reserved_utxo_values`. These are ledger entries, not proof that the new finality migration has run.

The live catalog recheck confirms `sweep_operations` and the worker lease/hash/amount columns exist, along with `utxo_reservations`. The exact UTXO finality proof table and recorder, BTC/LTC finality guard trigger, TRON amount wrapper, and confirmed-sweep finality monitor tables/RPCs are still absent. The existing production triggers include signed UTXO intent/lease protections, but no `require_utxo_sweep_finality_before_confirmation` trigger.

Therefore the candidate dependency order is: (1) verify the applied canonical UTXO reservation and durable TRON base migrations by exact SQL hash/provenance; (2) apply `20261105150000_require_utxo_finality_proof.sql` to create the proof table/recorder and confirmation guard; (3) apply `20261121210000_persist_tron_sweep_amount_with_signed_payload.sql` after its base-RPC and amount-column preflight; (4) apply `20261128130000_confirmed_sweep_finality_monitor.sql` after its exact UTXO recorder preflight. This order is still a candidate only: migration execution and SQL semantics must first be validated on a disposable, schema-matched PostgreSQL database. Do not replay the older 20261105130000/140000/160000 drafts merely because their local timestamps precede the canonical applied versions.

Production remains unchanged by this recheck. No DDL/DML was executed.

## 2026-11-30 isolated PostgreSQL execution and candidate correction

A disposable PostgreSQL 17.12 cluster was created on loopback port 55432; only a purpose-built scratch database was changed. The existing local PostgreSQL service and both Supabase projects were untouched. 20261105150000_require_utxo_finality_proof.sql, the corrected 20261121210000_persist_tron_sweep_amount_with_signed_payload.sql, 20261121220000_freeze_persisted_sweep_amount.sql, and 20261128130000_confirmed_sweep_finality_monitor.sql all executed in dependency order against the scratch fixture.

The scratch run found and corrected a candidate wrapper defect: live sweep_operations.amount_swept defaults to numeric 0, while the original wrapper accepted only NULL or the identical amount. A new row using the actual live default would therefore fail to persist a positive TRON amount. The local wrapper now accepts amount_swept IS NULL OR amount_swept = 0 OR amount_swept = p_amount_swept; the first positive write is allowed, while a different already-positive amount is rejected. The existing amount-immutability trigger was also executed in scratch and rejected mutation after the positive amount was stored.

Database assertions passed for BTC/LTC proof leases and 6/12-confirmation thresholds, insert/update confirmation bypass rejection, TRON 6-decimal amount binding and exact replay, positive amount immutability, monitor queue leases, canonical observations, observation-only reorg incidents, EVM 12-confirmation baseline before confirmation, and TRON 19-confirmation baseline before confirmation. The monitor explicitly returned financial_state_changed=false. Detailed synthetic-fixture evidence is in docs/audits/wayones-wallet-scratch-postgres-verification-20261130.md.

The live production check still shows these objects absent: UTXO proof table/recorder/guard, TRON amount wrapper, amount immutability function/trigger, and confirmed-sweep monitor tables/RPCs. The corrected migrations are local candidates only. The required candidate set must include 20261121220000_freeze_persisted_sweep_amount.sql in addition to the proof, wrapper and monitor migrations. Reconcile exact file provenance, run the complete migration set against a full schema-matched disposable DB, recheck current production data/locks and review rollback before any production approval.

No production DDL/DML or financial operation occurred. Withdrawals remain disabled; no provider broadcasts, key/secret access or changes, commit, push or deployment occurred. This targeted scratch test does not close the broader deposit/withdrawal/escrow lifecycle, provider-backed chain, RPC inventory, secret-provisioning or release gates.