# WAYONES — Supabase RLS, Grants, RPC & Schema Security Audit

**Audit Date:** 2026-12-16  
**Production Target:** `eaiwgfxoiwxepinvcykg` (`paxonesflows`, PostgreSQL 17.6.1.166, 338 migrations applied)  
**Staging Target:** `tazvjyrdondcrdrkggqe` (`cleanp2p-staging`, 9 migrations applied)

---

## 1. Live Production Security Advisor State (`2026-12-16T09:47Z`)

Observed via `supabase_mcp` `get_advisors`:
- **0 ERROR / CRITICAL advisories.**
- **3 WARN groups:**
  1. `authenticated_security_definer_function_executable` (10 functions): `create_buy_ad_atomic`, `create_sell_ad_atomic`, `enforce_and_list_device_sessions`, `initiate_trade_with_escrow`, `is_admin`, `raise_trade_dispute`, `record_ad_offline_open_attempt`, `revoke_device_session`, `set_my_presence`, `verify_admin_login`. Previously reviewed & verified `postgres`-owned, `search_path=""`, deny `anon`, and bind `auth.uid()`.
  2. `auth_leaked_password_protection` (Disabled): Owner must enable HaveIBeenPwned check in Supabase Auth Dashboard.
  3. `auth_insufficient_mfa_options`: Application enforces encrypted custom TOTP (`USER_2FA_ENCRYPTION_KEY` / `ADMIN_2FA_ENCRYPTION_KEY`) in addition to Supabase Auth.
- `public.check_is_admin(uuid,uuid)`: Verified `authenticated EXECUTE = false` on live `eaiwgfxoiwxepinvcykg`.
- Edge Function `exec-sql` v9: Still listed as `ACTIVE` (410 retired stub); owner should remove the deployed function from Supabase Dashboard/CLI.

---

## 2. Migration Lineage & `20261216` Candidate Repair + Live RPC Verification

- `node scripts/check-migration-versions.mjs` -> **635 migration files**, 635 unique valid version prefixes -> **PASS** (`338` remote-matched in prod `eaiwgfxoiwxepinvcykg`, `107` pre-CLI `< 20261011`, `183` interleaved `20261011..20261215`, plus `7` post-`20261215` candidates `2026121609*` & `2026121610*`).
- **Live RPC Security Inspection (`pg_proc` on `eaiwgfxoiwxepinvcykg`):**
  - `release_trade_escrow` & `cancel_p2p_trade`: Verified `search_path=""`, `{postgres=X/postgres,service_role=X/postgres}`, zero `raw_user_meta_data` / `raw_app_meta_data`.
  - **Confirmed Live Defect Fixed in Source:** Live `expire_p2p_trade(uuid)` still contains stale `raw_app_meta_data->>'role' = 'admin'`. Prepared `supabase/migrations/20261216103000_harden_expire_p2p_trade_admin_identity.sql`.
  - **Four Orphan Legacy `deposit_addresses`:** Verified all 4 belong to nonexistent `user_id = 8925fed8-c8bf-44a3-97fa-bd806aade05a`, `derivation_index = 327`, `xpub_fingerprint = null`, `status = 'orphaned'`, `is_active = false`, `0` ledger/deposit records (`LTC`, `USDT TRC20`, `ETH`, `BTC`).
- **7 Local Unapplied Production Candidates (`2026121609*` & `2026121610*`):**
  1. `20261216090000_trade_chat_server_side_security_guards.sql`:
     - **Critical Bug Fixed in Audit:** Removed undeclared `AND NOT v_is_elevated` from `public.guard_trade_messages_sender()` (`42703` runtime crash). Enforces sender identity, active account flags, participant check, length `<= 1000`, `is_moderator = false`, dispute-only `moderator_only`, off-platform filtering, B2 media scoping, and advisory-locked 100-message quota.
  2. `20261216091000_atomic_user_block_operation.sql`: `set_user_block_atomic(uuid, text)` synchronizes `public.user_blocks` and `profiles.blocked_users` atomically.
  3. `20261216092000_feedback_ledger_private_reads.sql`: Restricts `public.feedbacks`/`feedback` to participant reads and revokes `anon`.
  4. `20261216100000_create_asset_networks_canonical_registry.sql`: Creates canonical `public.asset_networks` with RLS + 6 mainnet asset/network rows matching `withdrawal-validation.ts`/`providers.ts`/`tron.ts`.
  5. `20261216101000_archive_legacy_orphaned_deposit_addresses.sql`: Archives the 4 orphaned rows into `public.legacy_quarantined_deposit_addresses`, installs `trg_deposit_addresses_quarantine_lock` preventing reactivation/reassignment, and adds `record_legacy_quarantined_deposit_event` (`service_role` only).
  6. `20261216102000_distributed_api_rate_limiting.sql`: PostgreSQL-backed atomic multi-instance rate-limit buckets (`public.api_rate_limit_buckets`, `public.consume_distributed_rate_limit`, paired with `src/lib/security/distributed-rate-limit.ts`).
  7. `20261216103000_harden_expire_p2p_trade_admin_identity.sql`: Replaces stale `raw_app_meta_data` trust in `expire_p2p_trade(uuid)` with `public.is_active_admin_identity`, `search_path=""`, and `service_role`-only execution.

---

## 3. Disposable PostgreSQL 17 Verification Results (No Admin Account Needed)

All **10 local PG 17 rehearsals PASSED** (`0` failures, `0` skipped):
- `tests/rehearsal-20261216-migrations.pg17.mjs` (**PASS 1/1**, 11 scenarios across `20261216090000`, `20261216091000`, `20261216092000`)
- `tests/rehearsal-20261216-infra-migrations.pg17.mjs` (**PASS 1/1**, `20261216100000` `asset_networks`, `20261216101000` orphan quarantine & trigger lock, `20261216102000` distributed rate limit)
- `tests/rehearsal-escrow-dispute-adversarial.pg17.mjs` (**PASS 1/1**, concurrent release race, release vs cancel race, dispute lock, `20261216103000` `expire_p2p_trade` stale admin rejection, conservation invariant)
- `tests/rehearsal-financial-concurrency.pg17.mjs` (**PASS 1/1**, double-spend race, 5x replay race, conflict, bilateral deadlock stress, conservation)
- `tests/rehearsal-internal-rls.pg17.mjs` (**PASS**)
- `tests/rehearsal-legacy-postgres-only-secdef-search-path.pg17.mjs` (**PASS**)
- `tests/rehearsal-private-service-table-deny-policy.pg17.mjs` (**PASS**)
- `tests/rehearsal-trade-admin-identity-account-hold.pg17.mjs` (**PASS**)
- `tests/rehearsal-withdrawal-admin-review-forward-hardening.pg17.mjs` (**PASS**)
- `scripts/rehearse-custody-vault-migration.mjs` (**PASS**)

---

## 4. Open Database & Migration Gaps (Why Gate 2 Remains Blocked)

1. `eaiwgfxoiwxepinvcykg` is on Supabase `tier_free` (org `Paxones`) with no PITR or verified snapshot/restore capability; per release policy, the 7 verified `20261216*` migrations (`090000..103000`) are held locally rather than mutating live production without a verified backup/recovery point and owner approval.
2. `cleanp2p-staging` (`tazvjyrdondcrdrkggqe`) has only 9 migrations and 18 `auth_rls_initplan` / 2 SECDEF / 1 `extension_in_public` warnings; do NOT replay `supabase/migrations/` onto staging. Provision a separate disposable schema-matched Supabase DB to run `bun run test:financial-integration`.
3. `system_settings` currently has `prevent_transfers = false` and `prevent_new_trades = false` in live production DB while deployed Render `main` (`445458fd`) predates local release interlocks. Enable both pauses via authenticated admin UI before further rollout.
4. `exec-sql` v9 remains listed on `eaiwgfxoiwxepinvcykg` (`supabase_mcp` lacks an Edge Function delete tool; confirmed 13-line 410 stub with zero repo references — owner must remove via Dashboard/Supabase CLI).
5. Keep `supabase/staging-migrations/` isolated from `supabase/migrations/` (verified by `tests/staging-migrations-isolation.test.mjs` PASS).
