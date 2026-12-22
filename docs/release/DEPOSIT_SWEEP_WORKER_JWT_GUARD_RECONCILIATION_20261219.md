# Deposit and sweeper worker RPC JWT guard reconciliation

- **Audit date:** 2026-12-19
- **Repository:** `tkishanmkm/cleanp2p`
- **Branch:** `wayones/full-app-production-closure-20261219`
- **Production Supabase project:** `eaiwgfxoiwxepinvcykg`
- **Non-production rehearsal project:** `tazvjyrdondcrdrkggqe`
- **Scope:** current deposit-confirmation, deposit-integrity, sweeper, nonce, signed-transaction persistence, and sweep-finality worker RPC authentication. No production changes.

## Finding and scope

The current worker source in `src/jobs/confirmationsWorker.ts`, `src/jobs/depositIntegrityWorker.ts`, and `src/jobs/sweeperWorker.ts` calls the current RPC signatures listed below. The production catalog inspection found all 30 exact signatures and confirmed that each one is `SECURITY DEFINER`, has an empty `search_path`, grants `EXECUTE` only to `service_role`, and denies `anon` and `authenticated`.

Each selected function used the same two-part check: the signed JWT role via `auth.role()`, or the PostgreSQL session setting `current_setting('role', true)`. The latter is a session setting, not an authentication credential. The current worker clients use the Supabase service-role server client, so the guard should require the signed JWT role claim without accepting a database role GUC as a substitute.

## Exact current worker RPC signatures in scope

1. `allocate_deposit_address_nonce(uuid,text,bigint)`
2. `allocate_gas_funding_nonce(uuid,text,text,text,bigint)`
3. `check_gas_funding_eligibility(text,text,numeric,integer,numeric,integer)`
4. `claim_confirmed_sweep_finality_check(text,integer)`
5. `claim_deposit_integrity_checks(text,integer,integer)`
6. `claim_gas_funding_operation(uuid,text,text,numeric,text)`
7. `claim_next_deposit_sweep(text,integer)`
8. `claim_next_sweep_reconciliation(text,integer)`
9. `claim_or_initialize_resource_delegation(uuid,text,text,text,bigint,bigint)`
10. `claim_pending_deposit_confirmations(text,integer,integer)`
11. `complete_deposit_integrity_check(uuid,text,text,text,text,jsonb,integer)`
12. `confirm_resource_undelegated(uuid,text,text)`
13. `extend_sweep_lease(uuid,text,integer)`
14. `persist_signed_btc_ltc_transaction(uuid,text,text,text,text,jsonb,integer)`
15. `persist_signed_delegation(uuid,text,text,text)`
16. `persist_signed_evm_transaction(uuid,text,text,bigint,text,text,text,text,text,numeric,bigint,integer)`
17. `persist_signed_gas_funding(uuid,text,text,text,bigint,numeric,numeric)`
18. `persist_signed_undelegation(uuid,text,text,text)`
19. `process_deposit_atomic_with_lease(uuid,text,text,text,text,numeric,text,integer,bigint,text,text,integer,text,text)`
20. `record_confirmed_sweep_finality_observation(uuid,text,text,text,text,bigint,integer,text,text,jsonb)`
21. `record_evm_gas_funding_nonce_incident(uuid,text,text,bigint,text,bigint,bigint,text)`
22. `record_evm_gas_funding_receipt(uuid,text,smallint,integer,numeric,numeric,bigint,text)`
23. `record_sweep_recovery_attempt(uuid,text,text)`
24. `release_pending_deposit_confirmation_claim(uuid,text)`
25. `reserve_utxos_for_sweep(uuid,text,text,jsonb,integer)`
26. `update_delegation_status(uuid,text,text,text,text)`
27. `update_gas_funding_operation_status(uuid,text,text,text,text)`
28. `update_sweep_operation_status(uuid,text,text,text,text,numeric,text,integer)`
29. `verify_and_lock_pre_broadcast_cleanup(uuid,text)`
30. `verify_sweep_ownership(uuid,text,text)`

## Legacy overload deliberately excluded

The separate four-argument identity `reserve_utxos_for_sweep(uuid,text,jsonb,integer)` exists in the production catalog but denies `EXECUTE` to `anon`, `authenticated`, and `service_role`. It is not the current worker call; the worker supplies the worker ID to the five-argument overload. The inaccessible legacy overload is not modified or granted access.

## Forward migration

Added `supabase/migrations/20261219205000_harden_deposit_sweep_worker_service_role_jwt.sql`.

The migration:
- Requires every exact target signature to exist.
- Checks that `service_role` execution is already granted and `anon`/`authenticated` execution is denied.
- Checks each target remains `SECURITY DEFINER` with `search_path = ''`.
- Replaces only the exact dual-role guard with `IF auth.role() IS DISTINCT FROM 'service_role' THEN`.
- Allows an idempotent retry only when exactly one JWT-only guard is already present.
- Re-reads every target definition and requires exactly one JWT-only guard and no remaining `current_setting('role', true)` reference.
- Does not change grants, ownership, schemas, tables, triggers, business logic, balances, or queue data.

## Bounded PostgreSQL 17 staging rehearsal

The connected staging project is incomplete and has only nine migration-ledger rows; none of the 30 production worker functions existed there. A temporary transactional fixture created 30 stubs with the exact signatures, `SECURITY DEFINER`, empty search paths, service-role-only grants, and the original dual guard. The migration's exact DO-block logic was run twice in one transaction.

Assertions completed without SQL errors:
- All 30 definitions had exactly one JWT-only guard after the migration.
- No target retained the session-role GUC check.
- Service-role execute grants remained present; anon/authenticated remained denied.
- With the effective SQL role set to `service_role` but JWT role set to `authenticated`, a guarded worker invocation was rejected.
- With the JWT role changed to `service_role`, the guarded invocation was accepted.
- The second application was idempotent.

After rollback, a separate read-only check found zero temporary target functions and the staging migration ledger remained at nine rows.

**Limit:** the fixture stubs did not run actual deposit-credit logic, deposit lease updates, ledger writes, gas funding, signing, chain broadcasts, UTXO reservation, nonce recovery, confirmation proofs, sweep settlement, or refund handling. This is only a bounded authentication/ACL/transaction rollback rehearsal, not a production-equivalent deposit or sweeper integration test.

## Production status

The production inspection was read-only. No production RPC, ACL, migration ledger, deposit, sweep, wallet, ledger entry, setting, secret, worker, or deployment was changed. The global kill switch remains active and withdrawals remain disabled. The migration is branch source only and must not be applied to production until the full migration-history reconciliation, a production-equivalent staging baseline, and the complete worker integration suite are available.

**Classification: 30 current worker RPCs audited; forward JWT-only guard migration authored; bounded staging rehearsal passed and rolled back cleanly; production unchanged; mainnet release remains blocked.**
