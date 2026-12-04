# Step 82 - End-to-end deposit confirmation and lease-fenced credit rehearsal

Review date: 2026-12-05
Source revision: `49543c88` (clean isolated checkout from `origin/main`)
Scope: targeted PostgreSQL 17.12 runtime rehearsal of the canonical deposit-credit function, confirmation claim RPCs, and the full lease-fenced credit wrapper. Test evidence only; not deployment approval.

## Environment and safety boundary

- Created a fresh disposable PostgreSQL 17.12 cluster bound only to `127.0.0.1:55433`, using a separate data directory under the current user's temporary directory.
- The pre-existing PostgreSQL Windows service on port 5432 was left untouched.
- Used a deliberately minimal fixture for the exact tables/columns touched by the reviewed functions, plus a test-only `auth.role()` shim. This is not a full clone of the production schema or all 325 production migrations.
- No production or staging database was written. No credentials, `Paxones.env`, Vault secret values, signing keys, customer wallet material, or provider API keys were read.
- No migration was applied to production/staging; no Cron schedule, worker, feature flag, deposit, withdrawal, balance, deployment, or chain transaction was activated.

## Exact migration sources exercised in the disposable database

1. `20261014032736_harden_process_deposit_atomic_existing_identity.sql` — canonical `process_deposit_atomic` body.
2. `20261123153730_deposit_confirmation_contract.sql` — pending-deposit claim/release RPCs and `process_deposit_atomic_with_lease`.
3. `20261123154441_guard_terminal_deposit_registration_replay.sql` — terminal replay and ledger-integrity guards.
4. `20261123154456_revoke_direct_deposit_credit_rpc_execution.sql` — canonical credit ACL lockdown while retaining the service-role lease wrapper.

The fixture pre-provisioned one ETH wallet asset row. The separate first-deposit initialization candidate was not part of this step.

## Runtime assertions

- **Successful path:** the actual claim RPC assigned the pending row to a worker; the lease wrapper validated the exact pending transaction/output identity; the canonical credit RPC credited 2.5 ETH; the wrapper persisted block number/hash to the on-chain row, canonical deposit row and matching ledger metadata; and it atomically released the lease. Exactly one matching ledger row existed.
- **Payload mismatch:** a changed amount was rejected before credit. Wallet balance and pending deposit state remained unchanged.
- **Expired lease:** the wrapper refused an expired owner lease. Wallet balance remained unchanged.
- **Block identity conflict:** a deliberately conflicting block number/hash was rejected after the canonical RPC path had begun. PostgreSQL rolled back the entire transaction: no wallet credit, no terminal status, and the active lease remained available for a corrected retry. Retrying with the persisted block identity then succeeded.
- **Wrong owner token:** a wrong token was rejected and did not change the lease owner or wallet balance. The actual owner then retried successfully.
- **ACL:** `anon` and `authenticated` could not execute the lease wrapper; `service_role` retained wrapper execution. Direct execution of `process_deposit_atomic` was denied to `service_role`, `anon`, and `authenticated`, and retained for `postgres`.
- **Function security:** the lease wrapper was postgres-owned, `SECURITY DEFINER`, and had an empty `search_path`.

Final fixture result: **STEP82_RUNTIME_ASSERTIONS_PASS** and **STEP82_ACL_AND_WRONG_TOKEN_PASS**. Final fixture balance was 104.75 ETH across three separate test deposits, with exactly three matching ledger rows and two confirmed rows at the first assertion checkpoint (the third confirmation was the valid-owner retry).

## Automated source-contract checks

- `node --test tests/deposit-confirmation-worker-lease-migration.test.ts`: **3/3 PASS**.
- `node --test tests/deposit-credit-worker-response-migration.test.mjs`: **3/3 PASS**.

The reusable SQL assertions are stored in `supabase/tests/deposit_confirmation_lease_credit_step82_rehearsal.sql`. It expects the schema fixture and exact migrations listed above to be installed in a disposable database first.

## Limits and remaining release gates

- This is a targeted fixture, not a complete production-schema clone. It does not prove all production table constraints, triggers, RLS policies, Supabase PostgREST behavior, or production migration ordering.
- It does not exercise live chain-provider evidence, provider quorum/finality, HMAC dispatch with Vault, the deployed HTTP route, Supabase Cron runtime, or an enabled worker.
- It is not a production financial-operation test. Production deposit confirmation/credit remains gated; withdrawals remain disabled and the global kill switch remains active.

## Conclusion

Step 82 passes the targeted end-to-end lease-fenced credit and rollback rehearsal against the reviewed SQL function sources. This is not approval to enable customer deposit processing or apply any migration to production.

## Reproduction artifacts

- Minimal disposable schema and test-only Supabase role shim: `supabase/tests/fixtures/deposit_confirmation_step82_schema.sql`.
- Runtime assertions: `supabase/tests/deposit_confirmation_lease_credit_step82_rehearsal.sql`.
- On a fresh disposable PostgreSQL database, apply the fixture first, then the four migration files listed above in their listed order, then execute the runtime assertions file. The SQL files are not production migrations and must never be run against production or staging.
