# Stage LXXXVII — exact PG17 pass and 41 migration dependency preflight

Date: 2026-12-20

## Exact hosted PostgreSQL 17 verification

- Run 28: `50573367523`, commit `8781d1a712a603ca18714c41ab17d6e775d182e1`.
- PostgreSQL 17.12 full matrix: **34 tests, 34 passed, 0 failed, 0 skipped**.
- 685 migration files scanned; 685 unique valid version prefixes.
- Custody approval/lock-order contracts: 14/14.
- Standalone custody migration rehearsal: 1/1.
- Zero log errors or failed tests. This confirms the exact cleaned committed fixture.

## Production ledger reconciliation

- Live Supabase: 370 migration records through `20261218122210`.
- Local files newer than ledger: 41.
- 2 verified semantic matches; 39 local-only requiring classification.
- 4 production-only unmapped records still remain.

### Verified semantic match 1

Local `20261218130000_kyt_evidence_audit_and_signer_intent_binding.sql` → production `20261218121716` of the same migration name.

- Exact MD5 match for local/live bodies of `guard_onchain_deposit_credit_stage6_reorg_and_expiry()` (`6658b1447c9a4a5c4f581940c2bb0aac`) and `guard_custody_signer_operation_requires_fresh_approved_kyt()` (`47aa9ec9993d94afe0b7c4e5858965ae`).
- Live enabled triggers: `trg_guard_onchain_deposit_credit_stage6_reorg`, `trg_guard_deposits_credit_stage6_reorg`, `trg_guard_custody_signer_ops_fresh_approved_kyt`.
- Four Stage 6 indexes exist; block_hash and all expected KYT evidence columns are present; canonical outcome check exists.
- Signer operations RLS+FORCE RLS, service-role-only policy and service-role SELECT/INSERT/UPDATE/no-delete grants match this migration.

### Verified semantic match 2

Local `20261219211000_use_aal2_session_helper_in_rls.sql` → production `20261218122210` of the same migration name.

- Six live policies across `internal_transfers` and `trades` are RESTRICTIVE, authenticated-only, and have the exact expected `assert_current_session_aal2(false)` expressions for INSERT, UPDATE and DELETE.
- `withdrawal_requests` does not exist in production and the local migration only creates policies when that table exists.

These are semantic crosswalk mappings, not a migration repair. The production ledger was not modified or replayed.

## Dependencies and production drift

- Base dependencies present: onchain deposits, deposits, withdrawals, canonical asset networks, platform/system settings, P2P, media and dispute tables, support-admin grants, account-deletion queue, internal wallet cron auth, Cron, Vault, pg_net and pgcrypto.
- Custody audit, approvals, durable attestor request, durable policy attestation tables are absent. `custody_signer_operations` is present but still defaults `SIGNED`, its status check excludes RESERVED/SIGNING/EXPIRED/RETIRED, and service_role can directly SELECT/INSERT/UPDATE.
- Account-deletion queue lacks the four lease/retry columns and `claim_account_deletion_cleanup_batch(integer,integer)`; selected WayOnes Cron jobs remain inactive/absent.
- `internal.wallet_cron_requests` is absent; the base `internal.wallet_cron_auth` exists.
- Strict custody recovery readiness reports not-ready until the later `custody_operation_approvals` table is created; its migration does not abort solely on that staged dependency.

No production database, migration ledger, ACL, policy, trigger, index, cron, secret, Render or Didit setting changed. Financial release controls remain closed; mainnet remains NOT READY.