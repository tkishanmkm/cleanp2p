# Withdrawal worker RPC ACL and JWT guard reconciliation

- **Audit date:** 2026-12-19
- **Repository:** `tkishanmkm/cleanp2p`
- **Branch:** `wayones/full-app-production-closure-20261219`
- **Production Supabase project:** `eaiwgfxoiwxepinvcykg`
- **Non-production rehearsal project:** `tazvjyrdondcrdrkggqe`
- **Scope:** withdrawal worker function catalog/ACL review, current worker source verification, forward migration, bounded PostgreSQL 17.11 rehearsal. No production changes.

## Decision

**Do not apply the historical migration `20261020170000_restrict_withdrawal_queue_claim_rpc.sql` as written.**

That file grants service-role execution on the one-argument legacy overload:

`public.claim_pending_withdrawals(integer)`

The production function catalog currently denies execution on that overload to anon, authenticated, service_role, and PUBLIC. A newer worker-owned overload exists:

`public.claim_pending_withdrawals(integer,text)`

The current application worker calls the newer two-argument overload, passing both `p_limit` and a unique `p_worker_id`. The newer function applies withdrawal pause controls, emergency mode, the global kill switch, network/asset feature gates, worker lease ownership, signed-payload/broadcast recovery state, nonce-reservation identity, and paired ledger/mirror queue consistency. The legacy one-argument overload does not implement this complete current worker fencing/recovery path.

Granting service_role on the old one-argument function would reopen an obsolete queue-claim entry point and bypass the current worker identity and dispatch safety model. Keep the one-argument overload inaccessible. Do not apply or mark the historical migration semantically satisfied as a whole.

## Production queue-claim overloads

| Function | anon | authenticated | service_role | Search path | Assessment |
|---|---:|---:|---:|---|---|
| `claim_pending_withdrawals(integer)` | Denied | Denied | Denied | Empty | Legacy overload; keep inaccessible |
| `claim_pending_withdrawals(integer,text)` | Denied | Denied | Allowed | Empty | Current worker-owned queue claim |
| `claim_pending_withdrawal_confirmations(text,integer,integer)` | Denied | Denied | Allowed | Empty | Confirmation queue with worker lease |
| `claim_next_pending_withdrawal()` | Denied | Denied | Denied | Empty | Legacy claim helper; keep inaccessible |

The current two-argument queue claim additionally requires a nonblank worker ID and rechecks the pause-control records under transaction locks. It rejects dispatch when withdrawals are disabled, the kill switch is active, emergency mode is enabled, or a required control is missing/invalid. It only selects supported asset/network combinations, checks nonce reservations for stale processing rows, requires immutable persisted signed transaction data for recovery paths, claims the work with an expiring lease, updates the broadcast worker ownership, and atomically synchronizes the user-facing withdrawal mirror.

## Application worker path

Current branch source:
`src/jobs/withdrawalWorker.ts`

The worker calls:
- `claim_pending_withdrawals({ p_limit: 1, p_worker_id: workerId })`
- `claim_pending_withdrawal_confirmations({ p_worker_id: confirmationWorkerId, p_limit: 10, p_lease_seconds: 300 })`
- `record_onchain_withdrawal_broadcast` with the worker ID
- lease-specific confirmation, receipt proof, ambiguous-broadcast, and refund/settlement RPCs with the exact worker or confirmation lease identity.

It uses the server-side Supabase service-role client. The current source does **not** call the one-argument legacy queue claim overload.

## Current callable withdrawal worker RPC ACLs

Read-only production inspection identified **14** currently service-role-executable withdrawal worker RPCs with the same session-role fallback pattern. All are owned by `postgres`, are SECURITY DEFINER, have an empty `search_path`, allow service_role execution, and deny anon/authenticated execution.

1. `claim_pending_withdrawal_confirmations(text,integer,integer)`
2. `claim_pending_withdrawals(integer,text)`
3. `complete_onchain_withdrawal_with_confirmation_lease(uuid,text,numeric,text,text)`
4. `invalidate_evm_withdrawal_receipt_proof_with_confirmation_lease(uuid,text,text,text,text)`
5. `invalidate_tron_withdrawal_receipt_proof_lease(uuid,text,text,text)`
6. `invalidate_utxo_withdrawal_receipt_proof_lease(uuid,text,text,text,text)`
7. `mark_withdrawal_ambiguous_broadcast(uuid,text,text,text)`
8. `process_failed_withdrawal_with_confirmation_lease(uuid,text,text,numeric,text,boolean,text)`
9. `process_failed_withdrawal_with_dispatch_lease(uuid,text,text,numeric,text,boolean)`
10. `record_evm_withdrawal_nonce_incident_with_confirmation_lease(uuid,text,text,bigint,text,bigint,bigint,text,text)`
11. `record_evm_withdrawal_receipt_proof_with_confirmation_lease(uuid,text,text,smallint,integer,bigint,text,bigint,text,integer,numeric,numeric,text,text,text,text,numeric,text,integer)`
12. `record_onchain_withdrawal_broadcast(uuid,text,text)`
13. `record_tron_withdrawal_receipt_proof_with_confirmation_lease(uuid,text,text,bigint,text,integer,numeric,text,integer,text,text,text,text,numeric,text,text)`
14. `record_utxo_withdrawal_receipt_proof_lease(uuid,text,text,bigint,text,integer,text,integer,numeric,numeric,text,text,text,jsonb,integer)`

Each of the 14 exact definitions contains exactly one copy of the same guard:
`auth.role() IS DISTINCT FROM 'service_role' AND current_setting('role', true) IS DISTINCT FROM 'service_role'`.

The alternate session-role setting is unnecessary for these current RPCs: their grants are service_role-only and current worker code uses the Supabase service-role JWT. The forward correction removes that alternate authentication signal while leaving the actual signed service-role JWT check intact.

## New forward migration

Added:
`supabase/migrations/20261219203000_harden_withdrawal_worker_service_role_jwt.sql`

For exactly the 14 signatures above, it:
- Requires every function to exist.
- Requires the service-role execute grant to exist and anon/authenticated execute grants to be absent.
- Requires SECURITY DEFINER and `search_path = ''`.
- Requires exactly one whitespace-tolerant legacy guard occurrence, or exactly one already-hardened guard for idempotent retry.
- Replaces only the legacy guard with `IF auth.role() IS DISTINCT FROM 'service_role' THEN`.
- Re-reads each installed definition and verifies exactly one JWT-only guard remains and no `current_setting('role', true)` reference remains.
- Makes no GRANT, REVOKE, owner, table, trigger, or data changes.

The migration explicitly does not target the inaccessible one-argument `claim_pending_withdrawals(integer)`, the inaccessible no-argument `claim_next_pending_withdrawal()`, or other old overloads without service-role execute permission.

## PostgreSQL 17.11 transactional rehearsal

The connected non-production project does not have the production withdrawal worker functions. A bounded test created 14 temporary SECURITY DEFINER function stubs with the exact target signatures, empty search paths, and the production worker-only execute ACL shape. The exact committed migration body was executed twice inside one explicit transaction.

Assertions passed:
- All 14 current worker signatures were rewritten to the JWT-only service-role guard.
- No target function retained a `current_setting('role', true)` check.
- Service-role execute permission remained; anon and authenticated remained denied.
- A call with effective database role `service_role` but JWT role `authenticated` was rejected.
- A call with a genuine service-role JWT was accepted for the worker queue claim.
- The second migration application was idempotent.
- The staging migration ledger remained nine rows.

**Rehearsal result: PASS.** This is a bounded function guard/ACL test. The stubs do not execute the full withdrawal business logic, chain broadcast, nonce recovery, receipt validation, settlement, or refund transaction. It is not a production-equivalent withdrawal integration rehearsal.

### Post-rollback verification

A separate read-only query after rollback found:
- Staging migration ledger: **9** rows, latest `20261216072848 optimize_wallet_rls_initplans`.
- Temporary target worker functions remaining: **0**.
- Staging `onchain_withdrawals` rows: **0**.
- Staging `withdrawals` mirror rows: **0**.

## Production release status

No production RPC, ACL, migration record, withdrawal row, setting, secret, or worker configuration was changed. Production still has the old overloads and the 14 current service-role-only RPCs with their previous dual guard; the new migration is branch source only.

Do not use raw production SQL, migration repair, or bulk `db push` to apply this or other unmatched migrations. Apply only through the reviewed forward-only migration release process after full migration-history reconciliation and a production-equivalent staging rehearsal. After any later deployment, verify exact function ACLs, search paths, guard bodies, worker IDs/leases, pause controls, idempotency, immutable signed payload recovery, confirmation and refund proofs, and application worker tests.

**Classification: historical one-argument queue-claim grant migration = unsafe to replay; new 14-function JWT-only migration = bounded rehearsal PASS; production deployment BLOCKED; withdrawals remain disabled; mainnet NOT READY.**
