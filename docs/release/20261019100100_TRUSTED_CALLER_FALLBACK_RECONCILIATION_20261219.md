# Trusted-caller fallback reconciliation and JWT-only hardening

- **Audit date:** 2026-12-19
- **Repository:** `tkishanmkm/cleanp2p`
- **Branch:** `wayones/full-app-production-closure-20261219`
- **Production Supabase project:** `eaiwgfxoiwxepinvcykg`
- **Non-production rehearsal project:** `tazvjyrdondcrdrkggqe`
- **Scope:** read-only production function/grant inspection; new forward migration; bounded transactional PostgreSQL 17.11 rehearsal. No production changes.

## Decision

The historical local-only migration `20261019100100_restrict_trusted_caller_id_fallback_to_service_role.sql` does not match the currently deployed function layout. It searches for an `ELSE IF p_caller_id IS NULL` or `ELSE IF p_user_id IS NULL` anchor, but the live functions have a separate service-role guard before the null-caller check. It would therefore fail its exact-one-anchor precondition rather than safely harden the current function definitions.

The live functions still accept either a signed `auth.role() = 'service_role'` claim **or** a `current_setting('role') = 'service_role'` session setting when `auth.uid()` is null. The current database role membership catalog says the `authenticated` and `anon` roles do not have SET membership in `service_role`. The SQL audit connector itself runs as `session_user = postgres`; therefore a successful session-setting probe in that privileged connection is not proof that an ordinary REST API user can set the role GUC. No direct client exploit has been established.

The alternate session-setting check is nevertheless unnecessary as an authentication source and weakens the trust boundary. A new forward migration now removes that alternative and permits the fallback caller ID only when the signed Supabase JWT role claim is `service_role`.

## Production function and grant baseline

All four targets exist in production as SECURITY DEFINER functions owned by `postgres`, each with `search_path = ''`.

| Function | anon execute | authenticated execute | service_role execute |
|---|---:|---:|---:|
| `initiate_trade_with_escrow(..., p_caller_id uuid)` | No | Yes | Yes |
| `mark_p2p_trade_paid(uuid, uuid, text)` | No | No | Yes |
| `cancel_p2p_trade(uuid, uuid, text)` | No | No | Yes |
| `raise_trade_dispute(uuid, uuid, text)` | No | Yes | Yes |

The exact legacy service-role guard occurs once in each function. The exact hardened JWT-only guard does not occur in any of them yet.

Two of these functions (`initiate_trade_with_escrow` and `raise_trade_dispute`) are directly executable by authenticated users, which makes keeping the no-UID fallback strict particularly important. The other two remain service-role-only.

## Forward migration

Added:

`supabase/migrations/20261219200000_harden_trade_rpc_service_role_jwt_fallback.sql`

It targets only the four signatures above. For each function it:
1. Requires the function to exist.
2. Requires exactly one occurrence of the precise legacy guard and no hardened guard, or exactly one hardened guard for an idempotent retry.
3. Replaces only the service-role fallback condition, changing it from a JWT-or-session-role test to a JWT-only test.
4. Re-reads the installed definition and verifies exactly one hardened guard remains and no `current_setting('role', true)` reference remains.
5. Fails the migration if any target definition has drifted or an unexpected pattern count is found.

The migration uses `CREATE OR REPLACE` with the existing function definitions, so it does not issue privilege changes or replace function bodies other than the exact guard text. Existing owner, SECURITY DEFINER mode, search path and function ACLs are intended to remain unchanged; the rehearsal checked the relevant execute grants.

The historical `20261019100100` file is not modified, replayed, or marked applied. It remains a historical unmatched migration whose patch anchor is incompatible with the current function definitions. The new migration is a separate forward-only correction.

## PostgreSQL 17.11 transactional rehearsal

The connected non-production database has only nine migration-ledger rows and does not contain these four trade RPCs. A bounded rehearsal was run in one explicit transaction using temporary function stand-ins with the exact legacy guard text and the production grant shape. The exact committed migration body was fetched from the branch and executed twice inside that transaction.

Assertions passed:
- All four function definitions contain the JWT-only guard exactly once.
- No target function retains a `current_setting('role', true)` reference.
- Existing execute grants were preserved: anon denied; authenticated allowed only on initiate/dispute; service role allowed on all four.
- With JWT role set to `authenticated` and subject absent, setting the test session role GUC to `service_role` did not satisfy the new guard for either authenticated-callable RPC.
- With JWT role set to `service_role` and subject absent, all four server-side trusted-caller fallbacks succeeded.
- Reapplying the migration body was idempotent.

**Rehearsal result: PASS.** The final query reported all four guards hardened and nine unchanged migration-ledger entries.

The session role GUC spoof test was performed in the connected SQL execution environment, not through a real PostgREST client token. It tests the new function condition under the simulated claim/GUC combination; it does not prove what an ordinary API user can set through the hosted REST interface.

### Post-rollback verification

A read-only query after the rehearsal returned:
- Staging ledger: **9 rows**, latest `20261216072848 optimize_wallet_rls_initplans`.
- Temporary trade RPCs: **0**.
- Trade rows: **0**.

This is a bounded function-body and grant rehearsal, not a production-equivalent schema integration test. The complete trigger graph, application RPC calls, RLS policies and production migration release process remain to be tested against a restored production-equivalent staging database.

## Production deployment status

No production function, ACL, policy, migration row, secret, flag or application setting was changed.

Do not manually run this migration in production or repair migration history. Apply it only after the full migration-history reconciliation and a production-equivalent rehearsal through the reviewed forward-only migration release process. After release, independently verify the exact four function definitions and ACLs, and run the P2P application and PostgreSQL regression suites.

**Classification: new JWT-only forward migration source + bounded rehearsal PASS; production deployment BLOCKED; mainnet NOT READY.** Keep all P2P, ad, transfer, deposit-credit, withdrawal, and signer operations locked until the entire release gate passes.
