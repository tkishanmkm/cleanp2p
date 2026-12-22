# WAYONES — Supabase Production Database & Migration Reconciliation

**Document Date:** 2026-12-18  
**Production Supabase Project:** `eaiwgfxoiwxepinvcykg` (`paxonesflows`, PostgreSQL `17.6.1.166`, Free Tier)  
**Staging Project:** `tazvjyrdondcrdrkggqe` (`cleanp2p-staging`, incompatible migration baseline — DO NOT treat as schema-matched rehearsal DB)

---

## 1. Live Production Inspection vs Candidate Repository State

Verified via read-only Supabase MCP tools on `2026-12-18` (zero production DDL changes executed; zero `vault.decrypted_secrets` rows read):

| Item | Live Production (`eaiwgfxoiwxepinvcykg`) | Local Candidate (`wayones/production-hardening-20261215`) | Status / Action |
|---|---:|---:|---|
| Migration Files / Recorded Versions | **339** recorded | **644** valid unique files (`node scripts/check-migration-versions.mjs`) | **305** local-only versions |
| `public.asset_networks` | Absent (`false`) | `20261216100000_create_asset_networks_canonical_registry.sql` | Pending rehearsal rollout |
| `public.onchain_kyt_screenings` | Absent (`false`) | `20261217130000_publicaml_kyt_audit_and_deposit_credit_gate.sql` | Pending rehearsal rollout |
| `public.api_rate_limit_buckets` | Absent (`false`) | `20261216102000` + `20261218100000_gcra_distributed_rate_limiting.sql` | Critical prerequisite before Render candidate deploy |
| `private.production_p2p_release_gate` | Absent (`false` in public/private check) | `20261217110000` / Stage 3 gate | Pending rollout verification |
| Supabase MFA `aal2` RLS & RPC Guards | Absent (`false`) | `20261218120000_supabase_mfa_aal2_rls_and_rpc_guards.sql` | Rehearsed locally on PG 17 (`rehearsal-supabase-mfa-aal2.pg17.mjs`) |

---

## 2. Classification of the 305 Local-Only Migration Versions

*(Never apply blindly and never stamp without verification — see full breakdown in `DATABASE_MIGRATION_RECONCILIATION.md`)*

1. **107 Pre-Bootstrap Baseline Files (`< 20261011152650`):** Objects created in Supabase Dashboard prior to `schema_migrations` tracking (tables/enums already live in `eaiwgfxoiwxepinvcykg`). Classification: **PRE-BOOTSTRAP APPLIED**.
2. **46–47 MCP Execution-Timestamped Files:** DDL already executed via Supabase MCP under execution timestamps rather than repo timestamps. Classification: **ALREADY APPLIED BY NAME VARIANT**.
3. **4 Zero-Byte Placeholders (`20261118140009*`, `20261118140125*`, `20261118140154*`, `20261118140221*`):** Empty placeholders superseded by their populated counterparts (`20261118135340*`..`20261118135402*`). Classification: **EMPTY PLACEHOLDER**.
4. **Pending Nov–Dec 2026 Functional & Security Migrations (`~14` Dec forward migrations + Nov missing RPCs):**
   - **Nov 2026 Missing RPC/Schema Pack (Individual Diff Review Needed Before Rollout):** `20261108041000`, `20261108050000`, `20261108051000`, `20261108052000`, `20261108080000`, `20261108081000`, `20261108082000`, `20261108121644`, `20261108135907`, `20261118135340`, `20261118135356`, `20261118154249`.
   - **Ordered Rehearsed Dec 2026 Sequence (15 Forward Migrations):**
     1. `20261216090000_trade_chat_server_side_security_guards.sql`
     2. `20261216091000_atomic_user_block_operation.sql`
     3. `20261216092000_feedback_ledger_private_reads.sql`
     4. `20261216100000_create_asset_networks_canonical_registry.sql`
     5. `20261216101000_archive_legacy_orphaned_deposit_addresses.sql`
     6. `20261216102000_distributed_api_rate_limiting.sql` *(Prereq for `20261218100000`)*
     7. `20261216103000_harden_expire_p2p_trade_admin_identity.sql`
     8. `20261217090000_p2p_three_active_trade_cap_and_capacity_ads.sql`
     9. `20261217091000_p2p_reliability_strikes_cancellations_reputation_appeals.sql`
     10. `20261217092000_p2p_ad_spam_guard_and_fraud_evidence_registry.sql`
     11. `20261217100000_kyc_identity_fingerprint_minimisation.sql`
     12. `20261217130000_publicaml_kyt_audit_and_deposit_credit_gate.sql`
     13. `20261218100000_gcra_distributed_rate_limiting.sql` *(Requires `20261216102000`)*
     14. `20261218110000_consolidate_permissive_select_policies.sql` *(Consolidates multi-permissive `SELECT` groups while preserving public ads view)*
     15. `20261218120000_supabase_mfa_aal2_rls_and_rpc_guards.sql` *(Adds `AS RESTRICTIVE` `aal2` RLS guards + `assert_current_session_aal2` RPC)*

---

## 3. Live Supabase Advisors Breakdown (Observed `2026-12-18`)

### Security Advisors (`get_advisors(type='security')`)
- **`authenticated_security_definer_function_executable` (`WARN`, count: 10):**
  - `create_buy_ad_atomic`, `create_sell_ad_atomic`, `enforce_and_list_device_sessions`, `initiate_trade_with_escrow`, `is_admin`, `raise_trade_dispute`, `record_ad_offline_open_attempt`, `revoke_device_session`, `set_my_presence`, `verify_admin_login`.
  - **Assessment:** These 10 functions intentionally serve authenticated SSR/browser flows (`auth.uid()` bound inside each function). Blanket revocation would break ad creation, trade initiation, presence, device session management, and admin login verification. Audited individually in `20261218110000` / prior hardening passes; verify caller binding matches `auth.uid()` before future schema changes.
- **`auth_leaked_password_protection` (`WARN`, count: 1):**
  - **ACCEPTED WARNING PER POLICY:** Kept **DISABLED** intentionally per owner direction. Do not claim all Supabase Security Advisor warnings are zero.
- **`auth_insufficient_mfa_options` (`WARN`, count: 1):**
  - **Action Required by Owner:** Enable TOTP (and optionally additional supported MFA factors) in Supabase Dashboard **Authentication → Multi-Factor Authentication**, keeping leaked-password protection unchanged. Code-side UI + API + `aal2` RLS enforcement is complete (`20261218120000`).
- **`rls_enabled_no_policy` (`INFO`, count: 1):**
  - Table `private.production_p2p_release_gate` has RLS enabled with zero policies by design (`service_role` bypass / intentional deny-all for `anon` & `authenticated`).

### Performance Advisors (`get_advisors(type='performance')`)
- **`multiple_permissive_policies` (`WARN`, count: 14):**
  - Remediated in candidate forward migration `20261218110000_consolidate_permissive_select_policies.sql` (rehearsed locally on PG 17 in `tests/rehearsal-advisors-policy-consolidation.pg17.mjs`, not yet applied to live `eaiwgfxoiwxepinvcykg`).
- **`unused_index` (`INFO`, count: 108):**
  - Retained intentionally because zero-volume pre-launch DB (`wallets=0`, `trades=0`, `ledger_entries=0`) naturally reports `0` scans on financial/hot-path indexes. Never drop financial/foreign-key indexes without live traffic `EXPLAIN` evidence.

---

## 4. Production Rollout Safety Preconditions

Production remains on `tier_free` without automatic PITR snapshots. No migration may be applied to `eaiwgfxoiwxepinvcykg` until:
1. Full logical backup (`pg_dump --format=custom --schema=public --schema=private --schema=auth`) is captured and restore-verified in disposable PostgreSQL 17.
2. `20261216102000` + `20261218100000` (and prerequisite Nov/Dec migrations) are applied inside verified transaction rehearsal BEFORE Render candidate deployment (since distributed rate limiting fails closed on missing RPCs).
3. Financial kill switches (`global_kill_switch_active`, `prevent_withdrawals`, `prevent_transfers`, `prevent_new_trades`, `prevent_new_ads`) remain closed throughout schema rollout and verification.


## Live refresh — 2026-12-21

- Project status: ACTIVE_HEALTHY; PostgreSQL 17.6.1.166.
- Production migration ledger: 402 entries, latest `20261221162457`.
- Financial safety controls remain closed: global kill switch active; withdrawals disabled; UTXO withdrawals disabled; deposit and withdrawal flags disabled on the reviewed asset networks; Litecoin remains disabled.
- The 17 SECURITY DEFINER advisor findings were reviewed read-only. All 17 functions have an empty `search_path`, deny `anon` execution, and reference the authenticated actor. Their function bodies and caller contracts still require ongoing regression coverage; the generic advisor warning is not a reason to revoke required RPC grants blindly.
- Eight RLS-enabled tables with no browser policies are intentionally private/service-only. They remain inaccessible to `anon` and `authenticated` roles by design.
- Auth advisor warnings remain: leaked-password protection is disabled and the project exposes only the configured MFA option(s). The documented leaked-password-protection control requires a paid Supabase plan; no paid upgrade or SMS factor was enabled under the free-tier-only constraint.
- One unindexed foreign key was identified on `kyc_session_initiation_reservations.actor_id`; it is a performance follow-up, not an authorization bypass. Do not apply a new index migration until migration source reconciliation and rehearsal are complete.
- The staging project currently has only 9 recorded migrations and is not a schema-equivalent rehearsal target. Continue using disposable PostgreSQL 17 for migration rehearsal; do not promote staging results as production parity.

No production SQL, Auth settings, cron schedules, secrets, or deployment configuration were changed by this refresh.
