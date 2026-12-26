# WAYONES — Stage 7 Database Migration Drift & Rollout Readiness

**Date:** 2026-12-18
**Gate Verdict:** `Gate C (Database Migration Readiness): BLOCKED` | `Gate I (Backup & Disaster Recovery): BLOCKED`
**Production Supabase (`eaiwgfxoiwxepinvcykg`):** PostgreSQL `17.6.1.166`, `tier_free`, **`339` applied migrations**, read-only verified **unchanged**
**Staging Supabase (`tazvjyrdondcrdrkggqe`):** PostgreSQL `17.11.0.003`, **`9` applied migrations** (`incompatible schema baseline`)
**Local Candidate Repository (`7cfead2f`):** **`645` unique valid migration files** (`node scripts/check-migration-versions.mjs` PASS)

---

## 1. Exact Production vs Candidate Verification (`2026-12-18`)

Read-only SQL queries against `eaiwgfxoiwxepinvcykg` confirmed zero unintended changes during Stage 7:
- `applied_migrations`: `339`
- Missing candidate objects in live production (`to_regclass = null`): `public.asset_networks`, `public.onchain_kyt_screenings`, `public.api_rate_limit_buckets`, `public.custody_signer_operations`
- Zero live customer records: `wallets = 0`, `wallet_assets = 0`, `onchain_deposits = 0`, `ledger_entries = 0`
- Financial safety switches locked: `platform_settings.global_kill_switch_active = true`, `withdrawals_enabled = false`, `system_settings` (`prevent_new_ads = true`, `prevent_new_trades = true`, `prevent_transfers = true`, `prevent_withdrawals = true`), and cron jobs `17`, `18`, `19` (`active = false`)

Reconciliation breakdown of the **`306` version delta (`645` local vs `339` production)**:
- **`339`** exact matching versions already in `supabase_migrations.schema_migrations`
- **`107`** pre-bootstrap files (`< 20261011152650`) representing initial Dashboard tables/enums (`PRE-BOOTSTRAP APPLIED`)
- **`47`** MCP-timestamped filename variants (`ALREADY APPLIED BY NAME VARIANT`)
- **`4`** empty `20261118*` zero-byte placeholder files (`20261118140009`, `20261118140125`, `20261118140154`, `20261118140221`) — never execute directly
- **`~132`** Oct–Nov intermediate hardening files requiring per-function schema inspection against `pg_proc`/`pg_class` prior to applying (`20261108*` / `20261118*` missing RPCs identified in `DATABASE_MIGRATION_RECONCILIATION.md`)
- **`16` Dec 2026 forward migrations (`20261216090000` through `20261218130000`)** — all rehearsed on disposable PostgreSQL `17` clusters

*(Do NOT blindly run `supabase db push` across all 306 versions and do NOT blindly overwrite incompatible staging `tazvjyrdondcrdrkggqe`.)*

---

## 2. Rehearsed Sequential Rollout & Rollback Plan (Dec 2026 Pack)

All `16` Dec 2026 forward migrations execute cleanly inside explicit `BEGIN ... COMMIT` transactions:

1. `20261216090000_trade_chat_server_side_security_guards.sql`
2. `20261216091000_atomic_user_block_operation.sql`
3. `20261216092000_feedback_ledger_private_reads.sql`
4. `20261216100000_create_asset_networks_canonical_registry.sql` *(creates `public.asset_networks` with `LTC` disabled)*
5. `20261216101000_archive_legacy_orphaned_deposit_addresses.sql` *(quarantines orphaned null-index rows)*
6. `20261216102000_distributed_api_rate_limiting.sql` *(prereq for GCRA)*
7. `20261216103000_harden_expire_p2p_trade_admin_identity.sql`
8. `20261217090000_p2p_three_active_trade_cap_and_capacity_ads.sql`
9. `20261217091000_p2p_reliability_strikes_cancellations_reputation_appeals.sql`
10. `20261217092000_p2p_ad_spam_guard_and_fraud_evidence_registry.sql`
11. `20261217100000_kyc_identity_fingerprint_minimisation.sql` *(hashes/clears raw `id_document_number` -> `kyc_identity_fingerprints`)*
12. `20261217130000_publicaml_kyt_audit_and_deposit_credit_gate.sql` *(creates `public.onchain_kyt_screenings` + credit interlock)*
13. `20261218100000_gcra_distributed_rate_limiting.sql` *(upgrades `consume_distributed_rate_limit` to GCRA)*
14. `20261218110000_consolidate_permissive_select_policies.sql` *(resolves all 14 `multiple_permissive_policies` warnings)*
15. `20261218120000_supabase_mfa_aal2_rls_and_rpc_guards.sql` *(adds `AS RESTRICTIVE` `aal2` RLS & RPC guards)*
16. `20261218130000_kyt_evidence_audit_and_signer_intent_binding.sql` *(creates `custody_signer_operations` + reorg/freshness triggers)*

**Deployment Ordering Rule:** Migrations `20261216102000` + `20261218100000` (`consume_distributed_rate_limit`) and `20261218120000` **must** land in PostgreSQL before Render deploys PR `#112`, because candidate API routes fail closed when `consume_distributed_rate_limit` is missing (`503`).

---

## 3. Live Supabase Advisors Verification (`eaiwgfxoiwxepinvcykg`, `2026-12-18`)

- **Security Advisors:**
  - `rls_enabled_no_policy` (`INFO`, `1`): `private.production_p2p_release_gate` (by design: deny all `anon`/`authenticated`; `service_role` bypasses).
  - `authenticated_security_definer_function_executable` (`WARN`, `10`): `create_buy_ad_atomic`, `create_sell_ad_atomic`, `enforce_and_list_device_sessions`, `initiate_trade_with_escrow`, `is_admin`, `raise_trade_dispute`, `record_ad_offline_open_attempt`, `revoke_device_session`, `set_my_presence`, `verify_admin_login` (all verified `postgres`-owned, `search_path = ''`, actor-bound via `auth.uid()`/`auth.role()`).
  - `auth_leaked_password_protection` (`WARN`, `1`): **ACCEPTED WARNING PER OWNER POLICY** (intentionally kept disabled).
  - `auth_insufficient_mfa_options` (`WARN`, `1`): Dashboard-only setting (`Authentication -> Multi-Factor Authentication` TOTP factor enablement required by owner).
- **Performance Advisors:**
  - `multiple_permissive_policies` (`WARN`, `14`): Remediated locally in `20261218110000_consolidate_permissive_select_policies.sql` (rehearsed cleanly to `0` warnings in `rehearsal-advisors-policy-consolidation.pg17.mjs`).
  - `unused_index` (`INFO`, `108`): Expected pre-launch at `0` rows; do not drop financial indexes.

---

## 4. Stage 7 Backup, Restore & Ledger Rehearsal (`rehearsal-stage7-backup-restore-and-ledger.pg17.mjs`)

- **Executed:** Fresh PostgreSQL `17` cluster seeded with profiles, wallets, real `execute_internal_transfer` execution (populating `transfers` + double-entry `ledger_entries`), `onchain_deposits`, `onchain_kyt_screenings`, GCRA rate-limit schema, and `custody_signer_operations`.
- **Real Logical Backup & Restore (`pg_dump.exe -Fc` -> `pg_restore.exe --exit-on-error`):** Restored into a separate clean `wayones_restored` database and proved:
  1. Zero data loss across `profiles`, `wallet_assets`, `transfers`, `ledger_entries`, and `onchain_kyt_screenings`, plus exact balance + fee conservation (`SUM(wallet_assets.balance) + SUM(fee_amount) = 250`).
  2. Negative balance `CHECK (balance >= 0)` (`23514`), unique `(sender_id, idempotency_key)` constraint, and KYT reorg trigger (`STAGE6_KYT_BLOCK_HASH_OR_EXPIRY_GATE_FAILED`) remain active after restore.
  3. RLS (`custody_signer_operations`, `onchain_kyt_screenings`, `api_rate_limit_buckets`), `FORCE RLS`, and `anon`/`authenticated` deny grants survive restore identically.
  4. Real PostgreSQL 17 `ILIKE` wildcard escaping (`alice\_1` / `100\%`) rejects `_` and `%` spoofing.

---

## 5. Production Pre-Migration Backup & Recovery Procedure

1. **Upgrade Supabase (`eaiwgfxoiwxepinvcykg`)** off `tier_free` to enable managed backups/PITR (per owner budget sign-off; not auto-enabled).
2. Capture a pre-migration custom dump:
   `pg_dump --format=custom --no-owner --no-privileges --file=pre_rollout_$(date +%F_%H%M).dump "$PRODUCTION_DB_URL"`
3. Restore that dump into an isolated PostgreSQL 17 / staging verification database and verify table counts + constraints before touching `eaiwgfxoiwxepinvcykg`.
4. Maintain emergency lockswitches (`global_kill_switch_active = true`, cron `17/18/19` inactive) while applying reconciled migrations via transactional `supabase migration` / SQL batches; abort and restore from dump on any failed precondition or checksum mismatch.
5. Also run `npm run test:financial-integration` (`scripts/run-financial-integration-tests.mjs --required`) against a dedicated schema-matched disposable hosted Supabase project.
