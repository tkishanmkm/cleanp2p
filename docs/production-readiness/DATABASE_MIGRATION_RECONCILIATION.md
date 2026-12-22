# WAYONES - Database & Migration Reconciliation Report (Phase 11)

## Current live status — 2026-12-20 (supersedes older snapshots below)

The production Supabase project `eaiwgfxoiwxepinvcykg` now has **377 applied migrations**. The preceding production migration head was `20261218122210`; seven separately applied, individually rehearsed security migrations were recorded by Supabase's migration service:

- `20261220053225 / deny_exportable_custody_vault_secret_reads` — blocks the deposit HD mnemonic and four hot-wallet private-key names through the exposed service-role custody Vault RPC.
- `20261220054417 / harden_p2p_appeal_reference_ownership` — scopes appeals to the authenticated user, validates restriction/event/trade ownership and links, restricts evidence payload size, and removes service-role/anon EXECUTE from the appeal RPC.
- `20261220070217 / fail_closed_active_trade_count_rpc` — rejects authenticated requests with missing subjects, permits counterparty evaluation only from a trusted trigger context, and revokes direct authenticated/anon execution while preserving trusted server/trigger execution.
- `20261220073514 / fail_closed_p2p_capacity_rpc` — makes capacity lookup fail closed for missing authenticated subjects and permits reputation counterparty evaluation only while a trusted database trigger is on-stack.
- `20261220073702 / prevent_duplicate_pending_p2p_appeals` — adds three partial unique indexes enforcing one pending appeal per user/restriction, user/event, and user/trade.
- `20261220073725 / restrict_p2p_helper_rpc_acl` — independently verifies the reviewed helper call graph and enforces backend-only execution for all three P2P helper functions.
- `20261220074816 / harden_mfa_security_definer_search_path` — sets the MFA AAL2 and TOTP SECURITY DEFINER helpers to an empty `search_path` without changing their authenticated/service-role grants.

All seven migrations were individually rehearsed on hosted disposable PostgreSQL 17 before application and independently verified against the live production ledger/function definitions. The appeal table contained zero rows; no existing appeal data was rewritten. The three pending-appeal unique indexes are present. All three backend-only P2P helper RPCs remain postgres-owned SECURITY DEFINER routines with empty search_path; authenticated/anon EXECUTE is false, service_role/postgres EXECUTE is true, and the three expected postgres-owned trigger callers remain intact. Both MFA helpers are postgres-owned SECURITY DEFINER routines with empty search_path; their authenticated/service-role grants are preserved and anon remains denied.

The local filenames and regression-test paths now match these exact service-generated ledger versions. **Do not run `supabase db push`**: the wider local/production migration history remains semantically unreconciled, with many unrelated pending migrations. Continue only with individually preflighted, rehearsed, isolated migrations until the complete migration graph and backup/restore path are reconciled.

Production fund-moving controls remain closed: `global_kill_switch_active=true`, `withdrawals_enabled=false`, `prevent_withdrawals=true`; deposit sweeper, withdrawal worker and deposit-confirmation cron jobs remain inactive. Wallets, wallet assets, ledger entries, on-chain deposits/withdrawals remain zero in the last verified snapshot. Render production remains on `main` SHA `445458fd1e053df2b6eb1213ad93d636576ac539`; no application candidate was deployed. Commercial mainnet remains NOT READY.

---

**Review Date:** 2026-12-18
**Production Supabase Project:** `eaiwgfxoiwxepinvcykg` (`paxonesflows`, PG `17.6.1.166`, `tier_free`)
**Staging Supabase Project:** `tazvjyrdondcrdrkggqe` (`cleanp2p-staging`, PG `17.11.0.003`, `9` migrations - NOT schema-compatible)

---

## 1. Exact Migration Version Inventory Comparison

| Metric | Count | Verification Method |
|---|---:|---|
| Local timestamped `.sql` files (`supabase/migrations/`) | **641** | `node scripts/check-migration-versions.mjs` (all 641 prefixes unique & valid) |
| Production `supabase_migrations.schema_migrations` rows | **339** | Live read-only `execute_sql` against `eaiwgfxoiwxepinvcykg` |
| Production versions absent from local repo | **0** | Automated comparison |
| Local versions absent from production `schema_migrations` | **302** | Automated comparison |
| Breakdown of 302 local-only files by month | Aug: 4 ┬╖ Sep: 67 ┬╖ Oct: 107 ┬╖ Nov: 112 ┬╖ Dec: 12 | Local vs prod `schema_migrations` |

### Why 302 Local Migrations Are Not Recorded in Production `schema_migrations`

1. **107 Pre-Bootstrap Files (`< 20261011152650`):** Production migration history tracking begins at `20261011152650_wallet_rpc_execute_restrictions`. Earlier base tables, enums (`ad_type`, `blockchain_network`, `kyc_status_enum`, `trade_status`, `user_status_enum`, etc.), and core functions ALREADY exist in `eaiwgfxoiwxepinvcykg` (`113` public/private tables, `368` functions, `298` `SECURITY DEFINER`, `0` RLS-disabled tables). Replaying from `20260831000000_init_schema.sql` onto an empty local PostgreSQL instance confirms this: `201/641` pass and `440/641` fail because `20260831000000_init_schema.sql` lacks original Supabase Dashboard-created columns/tables (`trades.firestore_trade_id`, `p2p_ads`, `disputes`, `user_status_enum`, `supabase_auth_admin` role) and defines a conflicting legacy `asset_networks` schema without `is_deposit_enabled`.
2. **47 Post-Bootstrap Files Already Applied Under MCP Execution Timestamps:** Compare migration names (`20261108*`, `20261121*`, `20261122*`, `20261129*`, `20261217110000`): Supabase MCP assigned execution-time version numbers (e.g. `20261217080216` for `20261217110000_database_p2p_production_release_interlocks`), leaving the timestamped repo filename outside `schema_migrations` even though the DDL is live.
3. **4 Zero-Byte Placeholder Files (`20261118*`):**
   - `20261118140009_secure_dispute_resolution_audit.sql` (0 bytes; real SQL in `20261118135340_*`)
   - `20261118140125_harden_cancel_trade_admin_identity.sql` (0 bytes; real SQL in `20261118135344_*`)
   - `20261118140154_admin_trade_intervention_atomic.sql` (0 bytes; real SQL in `20261118135356_*`)
   - `20261118140221_harden_mark_paid_admin_boundary.sql` (0 bytes; real SQL in `20261118135402_*`)
4. **1 Historical Syntax Defect Discovered in Replay:**
   - `20261201105427_admin_atomic_support_dispute_split_settlement.sql` is missing a terminating semicolon at line 369 (`$function$` instead of `$function$;`) before `REVOKE ALL...`, causing PostgreSQL error `42601`. Production `schema_migrations` ALREADY records `20261201105427` (and `20261201105609` recreated the function), so historical files are left immutable.

---

## 2. Live Runtime Schema Gaps vs `src/` Expectations

Cross-checking every `.rpc()` and `.from()` call in `src/` against live `eaiwgfxoiwxepinvcykg` `pg_proc` and `pg_class` confirmed the following **genuinely missing** tables and RPCs in production:

### Missing Production Tables (Confirmed `null` / Absent in `eaiwgfxoiwxepinvcykg`)
- `public.asset_networks` (`20261216100000`) - required by `withdrawalService.ts`
- `public.onchain_kyt_screenings` (`20261217130000`) - required by `confirmationsWorker.ts`, `withdrawalWorker.ts`, `sweeperWorker.ts`
- `public.api_rate_limit_buckets` (`20261216102000`) - required by `enforceApiRateLimit`
- `public.legacy_quarantined_deposit_addresses` & `public.legacy_quarantined_deposit_events` (`20261216101000`)
- `public.p2p_policy_config`, `p2p_responsibility_events`, `p2p_user_restrictions`, `p2p_appeals`, `p2p_enforcement_audit_logs`, `p2p_payment_reference_claims` (`20261217091000`, `20261217092000`)
- `public.account_deletion_cleanup_queue` (`20261108052000`), `public.crypto_deposit_addresses` (`20261108051000`), `public.trade_chat_limit_requests` (`20261108050000`), `public.wallet_provisioning` (`src/app/api/internal/provision/route.ts` queue branch - route degrades to HTTP `503` while direct provisioning remains available)
- `public.asset_networks` (`20261216100000`) ΓÇö required by `withdrawalService.ts`
- `public.onchain_kyt_screenings` (`20261217130000`) ΓÇö required by `confirmationsWorker.ts`, `withdrawalWorker.ts`, `sweeperWorker.ts`
- `public.api_rate_limit_buckets` (`20261216102000`) ΓÇö required by `enforceApiRateLimit`
- `public.legacy_quarantined_deposit_addresses` & `public.legacy_quarantined_deposit_events` (`20261216101000`)
- `public.p2p_policy_config`, `p2p_responsibility_events`, `p2p_user_restrictions`, `p2p_appeals`, `p2p_enforcement_audit_logs`, `p2p_payment_reference_claims` (`20261217091000`, `20261217092000`)
- `public.account_deletion_cleanup_queue` (`20261108052000`), `public.crypto_deposit_addresses` (`20261108051000`), `public.trade_chat_limit_requests` (`20261108050000`), `public.wallet_provisioning` (`src/app/api/internal/provision/route.ts` queue branch ΓÇö route degrades to HTTP `503` while direct provisioning remains available)

### Missing Production RPCs (Confirmed Absent in `eaiwgfxoiwxepinvcykg` `pg_proc`)
- **December 2026 pending RPCs:** `consume_distributed_rate_limit`, `set_user_block_atomic`, `get_user_p2p_trade_capacity`, `compute_user_p2p_30d_reputation`, `record_p2p_responsibility_event`, `record_p2p_payment_proof_claim`, `guard_onchain_deposit_credit_requires_kyt`.
- **November 2026 unapplied RPCs actively referenced by `src/`:**
  - `admin_bulk_ads_action_atomic` (`20261108121644`, `src/lib/platform-bulk-actions.ts`)
  - `set_ad_status_atomic_authorized` (`20261108082000`, `src/app/api/ads/[adId]/toggle/route.ts`)
  - `update_ad_content_atomic_authorized` (`20261108135907`, `src/lib/ad-content.ts`)
  - `admin_update_user_kyc_authorized` & `admin_set_user_withdrawal_lock_authorized` (`20261108081000`)
  - `admin_freeze_user_authorized` & `admin_unfreeze_user_authorized` (`20261108041000`)
  - `resolve_trade_dispute_with_audit` (`20261118135340`) & `admin_intervene_trade_escrow` (`20261118135356`)
  - `guard_profile_wallet_identity` & `assign_missing_profile_wallet_indexes` (`20261108080000`, `20261118154249`)

**CRITICAL DEPLOYMENT ORDERING RULE:** Do **not** deploy `wayones/production-hardening-20261215` to Render before applying at least `20261216102000_distributed_api_rate_limiting.sql` (and the prerequisite Nov/Dec migrations), because routes calling `enforceApiRateLimit` fail closed with HTTP `503 RATE_LIMIT_UNAVAILABLE` if `consume_distributed_rate_limit` does not exist.

---

## 3. Recommended Production Rollout & Recovery Plan (Not Executed)

1. **Preconditions:**
   - Capture an external logical backup (`pg_dump --format=custom --schema=public --schema=private --schema=auth`) of `eaiwgfxoiwxepinvcykg` (since `tier_free` lacks Supabase PITR) and verify restore into a clean PG 17 instance.
   - Confirm `wallet_assets=0`, `wallets=0`, `ledger_entries=0`, `trades=0`, and all `system_settings`/`platform_settings` locks active (`prevent_withdrawals=true`, `global_kill_switch_active=true`).
2. **Phase A - Pending Nov 2026 Missing Contracts (Individual Diff Review):**
   - Review `20261108041000`, `20261108050000`, `20261108051000`, `20261108052000`, `20261108080000`, `20261108081000`, `20261108082000`, `20261108121644`, `20261108135907`, `20261118135340`, `20261118135356`, `20261118154249` against existing production signatures (`verify_admin_login`, `is_active_admin_identity`) before applying via forward-only transaction scripts.
3. **Phase B - Rehearsed 12 Pending Dec 16-17 Migrations (Strict Chronological Order):**
   - Verified sequentially on disposable PostgreSQL `17.12` in `tests/rehearsal-migration-reconciliation.pg17.mjs`:
     1. `20261216090000_trade_chat_server_side_security_guards.sql`
     2. `20261216091000_atomic_user_block_operation.sql`
     3. `20261216092000_feedback_ledger_private_reads.sql`
     4. `20261216100000_create_asset_networks_canonical_registry.sql`
     5. `20261216101000_archive_legacy_orphaned_deposit_addresses.sql`
     6. `20261216102000_distributed_api_rate_limiting.sql`
     7. `20261216103000_harden_expire_p2p_trade_admin_identity.sql`
     8. `20261217090000_p2p_three_active_trade_cap_and_capacity_ads.sql`
     9. `20261217091000_p2p_reliability_strikes_cancellations_reputation_appeals.sql`
     10. `20261217092000_p2p_ad_spam_guard_and_fraud_evidence_registry.sql`
     11. `20261217100000_kyc_identity_fingerprint_minimisation.sql` (confirms `id_document_number` cleared; current count `0`)
     12. `20261217130000_publicaml_kyt_audit_and_deposit_credit_gate.sql` (keeps LTC disabled)
4. **Postconditions & Rollback:** Verify all expected tables/RPCs, RLS on all tables, anon/authenticated privilege revocation, and 4 archived orphaned addresses. Never run destructive `DROP`s on production; restore from verified snapshot or issue forward-only corrective migrations if an invariant check fails.

---

## 4. Stage 2 Migration Addendum (2026-12-18)

- **Updated Local Count:** **642** migration files scanned (`node scripts/check-migration-versions.mjs` -> `642` unique valid prefixes, `0` conflicts).
- **New Forward-Only Migration Added:** `supabase/migrations/20261218100000_gcra_distributed_rate_limiting.sql`
  - **Dependency:** Requires `20261216102000_distributed_api_rate_limiting.sql` (must be applied sequentially after `20261216102000`).
  - **Changes:** Adds `tat timestamptz` column + `idx_api_rate_limit_buckets_tat` to `public.api_rate_limit_buckets`, upgrades `consume_distributed_rate_limit` to row-locked GCRA anti-boundary-burst accounting with `SKIP LOCKED` 50-row bounded pruning, and adds `purge_expired_api_rate_limit_buckets(integer)` (`service_role` only, empty `search_path = ''`).
  - **PG 17 Verification:** Verified sequentially on disposable PostgreSQL `17.12` in `tests/rehearsal-gcra-rate-limit.pg17.mjs`. Production `eaiwgfxoiwxepinvcykg` remains untouched.

---

## 5. Stage 3 Exact Migration Set Reconciliation & Rollout Matrix (2026-12-18)

- **Machine-Verified Set Comparison (`643` local `.sql` files vs `339` `schema_migrations` rows on `eaiwgfxoiwxepinvcykg`):**
  - `339`: exact version match.
  - `107`: pre-bootstrap `< 20261011152650` (already materialized in baseline DB before migration history began).
  - `46`: post-bootstrap MCP-execution-timestamped name matches.
  - `4`: zero-byte placeholders (`20261118140009`, `20261118140125`, `20261118140154`, `20261118140221`).
  - `133`: Oct-Nov hardening/bridge files requiring per-function verification against `eaiwgfxoiwxepinvcykg` (`admin_bulk_ads_action_atomic`, `set_ad_status_atomic_authorized`, `update_ad_content_atomic_authorized`, etc. previously flagged absent in `pg_proc`).
  - `14`: pending Dec 16-18 forward sequence (`20261216090000` .. `20261217130000` + `20261218100000_gcra_distributed_rate_limiting.sql` + `20261218110000_consolidate_permissive_select_policies.sql`).

### Pending December Sequence Safety & Dependency Classification
1. `20261216090000`-`20261216103000` (7 files): Idempotent (`IF NOT EXISTS` / `CREATE OR REPLACE` / `DROP TRIGGER IF EXISTS`); requires external PG dump backup prior to execution; archives `4` orphaned `deposit_addresses` non-destructively into `legacy_quarantined_deposit_addresses`; required before candidate web deployment calling `consume_distributed_rate_limit`.
2. `20261217090000`-`20261217130000` (5 files): Idempotent policy/KYT/KYC tables & triggers (`kyc_identity_fingerprints`, `onchain_kyt_screenings`); keeps LTC `is_enabled=false`; required prior to enabling Didit or any deposit/P2P gate.

3. `20261218100000_gcra_distributed_rate_limiting.sql`: Depends strictly on `20261216102000`; idempotent (`ADD COLUMN IF NOT EXISTS tat`, `CREATE OR REPLACE FUNCTION`); adds bounded `SKIP LOCKED` cleanup and `purge_expired_api_rate_limit_buckets`.
4. `20261218110000_consolidate_permissive_select_policies.sql`: Consolidates all 14 live `multiple_permissive_policies` groups into single `TO authenticated` / `TO service_role` / `TO anon` policies; rehearsed **2x idempotently** in `tests/rehearsal-advisors-policy-consolidation.pg17.mjs`.

---

## 6. Stage 5 Reconciliation & Supabase MFA AAL2 Guards (2026-12-18)

- **Updated Local Count:** **644** unique valid `.sql` migration files (`node scripts/check-migration-versions.mjs` -> `PREFLIGHT PASSED`), adding `supabase/migrations/20261218120000_supabase_mfa_aal2_rls_and_rpc_guards.sql`.
- **Reconciled Reports:** [SUPABASE_PRODUCTION_RECONCILIATION.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/SUPABASE_PRODUCTION_RECONCILIATION.md) & [VAULT_AND_RENDER_ENV_INVENTORY.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/VAULT_AND_RENDER_ENV_INVENTORY.md).
- **Live Advisor State (`eaiwgfxoiwxepinvcykg`, read-only verified 2026-12-18):** Security (`authenticated_security_definer_function_executable` x10, `auth_leaked_password_protection` x1 accepted per owner policy, `auth_insufficient_mfa_options` x1, `rls_enabled_no_policy` x1 on `private.production_p2p_release_gate`); Performance (`multiple_permissive_policies` x14 addressed in `20261218110000`, `unused_index` x108 retained).
- **PG 17 Verification:** `tests/rehearsal-supabase-mfa-aal2.pg17.mjs` verified `AS RESTRICTIVE` `aal2` mutation policies, `assert_current_session_aal2`, cross-user factor query protection, and migration idempotency on disposable PG `17.12`.

---

## 7. Live Production Refresh and Staging Rehearsal (2026-12-19; production read-only)

This addendum supersedes the 2026-12-18 live-state observations above where they conflict. No persistent SQL writes, production migration applications, privilege changes, storage changes, or cron changes were made; the isolated staging SQL rehearsal was explicitly rolled back and its absence of residual objects/rows was verified.

- **Local migration inventory:** `node scripts/check-migration-versions.mjs` scanned `657` files; all `657` version prefixes are unique and valid. Preflight passed.
- **Previously reported missing production tables now present:** `asset_networks`, `onchain_kyt_screenings`, `api_rate_limit_buckets`, both legacy quarantine tables, the P2P policy/responsibility/restriction/appeal/payment-reference tables, `account_deletion_cleanup_queue`, `crypto_deposit_addresses`, `trade_chat_limit_requests`, and `custody_signer_operations`. `wallet_provisioning` remains absent; the current direct provisioning path must not be confused with the optional queue branch.
- **Previously reported missing production RPCs now present:** `consume_distributed_rate_limit`, `set_user_block_atomic`, `get_user_p2p_trade_capacity`, `compute_user_p2p_30d_reputation`, `record_p2p_responsibility_event`, `record_p2p_payment_proof_claim`, `guard_onchain_deposit_credit_requires_kyt`, the listed admin ad/KYC/withdrawal/dispute RPCs, `guard_profile_wallet_identity`, and `assign_missing_profile_wallet_indexes`. This verifies object presence and signatures only; it is not a substitute for function-body, ACL, or application-contract review.
- **Production release locks:** `platform_settings.global_kill_switch_active=true`, `withdrawals_enabled=false`, `utxo_withdrawals_enabled=false`; `system_settings.prevent_new_ads`, `prevent_new_trades`, `prevent_transfers`, and `prevent_withdrawals` are all `true`. `wallets`, `wallet_assets`, `ledger_entries`, `onchain_deposits`, and `custody_signer_operations` each contain `0` rows.
- **Production cron:** jobs `17` (deposit sweeper), `18` (withdrawal worker), and `19` (deposit confirmation) remain inactive. Existing non-financial jobs `1`, `13`, `14`, `15`, and `16` remain active.
- **Storage:** `public-assets` is public and `trade-attachments` is private; `storage.objects` has `0` RLS policies. The current trade attachment implementation stores binary evidence in Backblaze B2 and serves it through an authenticated proxy, not through the Supabase `trade-attachments` bucket. Do not add broad Storage policies merely to silence the advisor.
- **Current Security Advisors (refreshed after all seven isolated security migrations):** `authenticated_security_definer_function_executable` x15; `rls_enabled_no_policy` x4 (`private.production_p2p_release_gate`, `public.account_deletion_cleanup_queue`, `public.onchain_kyt_screenings`, `public.trade_chat_limit_requests`); leaked-password protection disabled x1; insufficient MFA options x1. All 15 warned authenticated SECURITY DEFINER functions deny `anon` execution, reference `auth.uid()` in their source, and now have `search_path=""`. MFA helper path hardening was applied as `20261220074816_harden_mfa_security_definer_search_path.sql`; the remaining authenticated-execute warnings are individually body-reviewed user-facing/self-service functions whose authenticated grants are intentional. Do not blanket-revoke. The four `rls_enabled_no_policy` tables are not directly accessible to `anon` or `authenticated`: `account_deletion_cleanup_queue` and `trade_chat_limit_requests` grant service-role-only CRUD, `onchain_kyt_screenings` grants service-role SELECT/INSERT only, and the private release-gate table has no direct grants and is intended for controlled definer-function access. Performance advisor reports `unused_index` x135; health advisor returned no lints.
- **SECURITY DEFINER body review (current 15-warning set; originally 18):** all 18 functions from the initial advisor set were inspected for identity binding, role checks, definer owner, ACL, and search-path configuration. Three P2P helpers have since been removed from the authenticated-executable warning through the applied migrations `20261220070217`, `20261220073514`, and `20261220073725`. The reviewed functions are `assert_current_session_aal2`, `compute_user_p2p_30d_reputation`, `count_user_active_trades`, `create_buy_ad_atomic`, `create_sell_ad_atomic`, `enforce_and_list_device_sessions`, `get_user_p2p_trade_capacity`, `initiate_trade_with_escrow`, `is_active_full_admin_for_current_user`, `is_admin`, `raise_trade_dispute`, `record_ad_offline_open_attempt`, `revoke_device_session`, `set_my_presence`, `set_user_block_atomic`, `submit_p2p_appeal`, `user_has_verified_supabase_totp`, and `verify_admin_login`. Findings resolved in production: (1) appeal-reference ownership/linkage (`20261220054417`); (2) active-trade count missing-subject and direct RPC access (`20261220070217`); (3) capacity missing-subject, reputation trigger-only counterparty boundary, and browser RPC execution (`20261220073514`); and (4) least-privilege helper ACL plus call-graph allowlist (`20261220073725`). The three helper RPCs are postgres-owned SECURITY DEFINER routines with empty search_path; authenticated/anon EXECUTE is false; service_role and postgres execution remain; the three reviewed postgres-owned SECDEF trigger callers remain installed. The MFA helper path-hardening gap was closed by production migration `20261220074816`; the current 15 warning-level authenticated-executable functions retain only their individually reviewed, intentional user-facing grants.
- **Active-trade count RPC hardening (applied to production):** Supabase recorded migration `20261220070217_fail_closed_active_trade_count_rpc.sql`. The live `count_user_active_trades(uuid)` now rejects missing-UID authenticated execution, denies direct authenticated/anon grants, retains service_role access, and allows cross-participant evaluation only while a trusted database trigger is executing. Postflight verifies postgres ownership, SECURITY DEFINER, empty search_path, authenticated/anon EXECUTE false, service_role/postgres EXECUTE true. The postgres-owned `enforce_p2p_ad_spam_and_pair_limits()` trigger remains installed and can still call the helper. Hosted PG17 run 51/52 passed the P2P safety suite and full migration matrix.
- **P2P capacity/reputation trigger-context hardening (applied):** Supabase recorded `20261220073514_fail_closed_p2p_capacity_rpc.sql`. The live `get_user_p2p_trade_capacity` RPC rejects missing authenticated subjects, is not directly callable by authenticated/anon roles, and remains available through the service-role server route. `compute_user_p2p_30d_reputation` now allows counterparty evaluation only when a trusted database trigger is on-stack; direct authenticated/anon execution is revoked while service-role routes and postgres-owned trigger callers retain execution. The dynamic rewrite supports exactly two reviewed source generations and replaces the complete null-ID plus self-only authorization block for the production generation. Independent postflight confirmed the caller-boundary marker and trigger-depth guard, removal of the old standalone self-only guard, postgres ownership, SECURITY DEFINER, empty search_path, and intended ACLs. Hosted run 59 on candidate `17421616` passed the full PG17 matrix 35/35, including the dual-generation P2P rehearsal.
- **Pending appeal uniqueness (applied):** Supabase recorded `20261220073702_prevent_duplicate_pending_p2p_appeals.sql`. It created the three partial unique indexes for pending appeals by user/restriction, user/event, and user/trade. Preflight found zero appeal rows and zero duplicate groups; postflight confirmed all three indexes exist. The table remains empty.
- **P2P helper ACL and call-graph guard (applied):** Supabase recorded `20261220073725_restrict_p2p_helper_rpc_acl.sql`. It independently checked the reviewed database caller graph, revoked authenticated EXECUTE on count/capacity/reputation helpers, and verified anon remains denied and service_role/postgres execution remains available. Postflight confirmed only the three intended postgres-owned SECURITY DEFINER trigger callers remain for count/reputation and no database function directly calls capacity.

- **MFA SECURITY DEFINER search-path hardening (applied):** Supabase recorded migration `20261220074816_harden_mfa_security_definer_search_path.sql`. Live postflight confirms `assert_current_session_aal2(boolean)` and `user_has_verified_supabase_totp(uuid)` remain postgres-owned SECURITY DEFINER functions with `search_path=""`; authenticated and service_role EXECUTE remain true and anon EXECUTE remains false. Hosted run 61/62 on the reconciled commit included the MFA AAL2 PG17 rehearsal and full 35-test migration matrix (zero failures/skips).
- **P2P appeal ownership hardening (applied to production):** Supabase recorded migration `20261220054417_harden_p2p_appeal_reference_ownership.sql`. The live `submit_p2p_appeal` RPC now scopes appeals to the authenticated user, requires any event attached to a restriction to be in that restriction's evidence list, requires supplied event/trade references to agree, verifies trade participation, rejects empty appeal contexts, and limits evidence references to 20 entries / 32 KB. Production preflight found 17/17 expected schema columns and zero pre-existing appeals; postflight confirms postgres owner, SECURITY DEFINER, empty search_path, authenticated EXECUTE true, and service_role/anon EXECUTE false. Hosted PG17 run 49/50 includes the full P2P safety rehearsal; the valid-self and cross-user/linkage rejection assertions pass.

- **Staging SQL rehearsal:** a transaction against the connected PostgreSQL 17.11 staging project exercised the new count/capacity/reputation guard SQL with temporary same-signature dependency stubs, direct self/cross-user/missing-UID requests, service-role access, and an authenticated trigger invoking counterparty checks. It passed and was rolled back. A separate read-only check confirmed all temporary functions/tables, trigger and added compatibility columns were absent after rollback; no persistent staging or production changes were made. The local PG17 harness files pass `node --check` but their disposable-cluster runner skips under the currently elevated Windows identity. Hosted PG17 run 49/50 verified the full P2P safety rehearsal and the final 35-test matrix. Full local disposable-cluster execution under a standard identity remains pending.
- **Latest code validation:** migration prefix validation passed 686/686 on hosted branch run 61 and PR run 62 for reconciled commit `62fdf275`; the P2P security contract suite passed 16/16 locally; both hosted full PG17 matrices passed 35/35 with zero failures/skips. The local disposable PG17 runtime is skipped under the elevated Windows identity, not passed. All seven migrations in the current security closure are applied and independently postflight verified: custody RPC (`20261220053225`), appeal ownership (`20261220054417`), active-trade count (`20261220070217`), capacity/reputation (`20261220073514`), pending-appeal uniqueness (`20261220073702`), helper ACL/call-graph (`20261220073725`), and MFA search-path (`20261220074816`).
- **Release interpretation:** the previous missing-table/RPC list is no longer current. The production schema has advanced, but the 181 remaining local-only migration files still need classification, the five recovered production migrations still need semantic comparison to local equivalents, full disposable-cluster rehearsal under a standard identity, external backup/restore verification, hardware-backed signer provisioning, controlled application of the five local-only SECURITY DEFINER/P2P migrations, and hosted staging verification remain outstanding.

---

## 8. Final 19 December migration preflight refresh - production read-only
## 8. Final 19 December migration preflight refresh ΓÇö production read-only

**Checked against live Supabase PostgreSQL 17.6 on 2026-12-19. No production DDL or data writes were made.**

### Current ledger and migration-set warning

- Live `supabase_migrations.schema_migrations`: **370 rows**, latest recorded version **`20261218122210`**.
- The current PR branch adds **20** new, ordered `20261219...` migrations. None of these 20 appears in the production ledger.
- The earlier `migration-reconciliation-20261219.csv` and `local-only-migration-impact-20261219.csv` were generated before this final 20-file candidate set had stabilized. Their 657-local-file / 181-local-only counts are historical snapshots and must not be used as the current apply list. The exact 20 current files are listed below; a new complete local/prod semantic diff is still required before any rollout.
- The historical source-map remains useful for the previously recovered production-only migrations and pre-bootstrap/zero-byte classifications, but it is not a substitute for reconciling the complete latest branch inventory.

### Exact current candidate set

1. `20261219100000_custody_signer_durable_state.sql`
2. `20261219110000_custody_signer_strict_recovery.sql`
3. `20261219120000_custody_authoritative_approvals.sql`
4. `20261219130000_custody_approval_authenticated_boundary.sql`
5. `20261219135042_restrict_raw_withdrawal_reservation_rpc.sql`
6. `20261219140000_custody_authoritative_withdrawal_limits.sql`
7. `20261219150000_custody_atomic_withdrawal_approval_policy.sql`
8. `20261219160000_custody_durable_attestor_replay.sql`
9. `20261220054417_harden_p2p_appeal_reference_ownership.sql`
10. `20261220074816_harden_mfa_security_definer_search_path.sql`
11. `20261220070217_fail_closed_active_trade_count_rpc.sql`
12. `20261220073514_fail_closed_p2p_capacity_rpc.sql`
13. `20261220073702_prevent_duplicate_pending_p2p_appeals.sql`
14. `20261219200000_harden_trade_rpc_service_role_jwt_fallback.sql`
15. `20261219201000_harden_admin_login_service_role_jwt.sql`
16. `20261219202000_revoke_browser_maintain_financial_tables.sql`
17. `20261219203000_harden_withdrawal_worker_service_role_jwt.sql`
18. `20261219204000_harden_withdrawal_reservation_service_role_jwt.sql`
19. `20261219205000_harden_deposit_sweep_worker_service_role_jwt.sql`
20. `20261219210000_harden_aal2_totp_security_definer_paths.sql`

### Live function-definition and ACL preflight

All queries below were read-only catalog queries, using exact function signatures and effective role privileges.

- **Trade/admin role hardening:** all four trade RPC targets exist: `initiate_trade_with_escrow`, `mark_p2p_trade_paid`, `cancel_p2p_trade`, and `raise_trade_dispute`. Each remains postgres-owned SECURITY DEFINER with empty search_path. The exact old fallback text (JWT role OR session role GUC) was found in all four definitions. `verify_admin_login(uuid,uuid)` is also present; its old service-role guard appears exactly once, and the function contains the two caller-UUID consistency checks plus the canonical active-admin identity predicate. This matches the current dynamic replacement preflight in migrations 19200000 and 19201000.
- **Withdrawal worker:** all 14 target signatures in `20261219203000` exist, and all 14 are postgres-owned SECURITY DEFINER, empty search_path, service_role EXECUTE only (no anon/authenticated). Their current definitions contain the legacy session-role fallback targeted for replacement.
- **Withdrawal reservation:** all four target signatures in `20261219204000` exist and are postgres-owned SECURITY DEFINER with empty search_path. The idempotent wrapper remains service_role-callable. The raw seven-argument `request_withdrawal` primitive is still service_role-callable until the immediately preceding `20261219135042` ACL migration is applied. Preserve this strict order; the dependent JWT migration expects the raw primitive to be owner-only after 19135042.
- **Deposit/sweep worker:** all 30 target signatures in `20261219205000` exist and are postgres-owned SECURITY DEFINER, empty search_path, and service_role-only. All 30 exact legacy role-GUC guard shapes were found.
- **Signature correction:** the first live comparison detected a stale eight-argument target for `record_evm_gas_funding_receipt`. Production and `src/jobs/sweeperWorker.ts` use the nine-argument signature `public.record_evm_gas_funding_receipt(uuid,text,text,smallint,integer,numeric,numeric,bigint,text)`. Migration 19205000 was corrected to this exact signature and its contract test locks the target. Do not restore the stale overload.
- **MFA path chain:** both `assert_current_session_aal2(boolean)` and `user_has_verified_supabase_totp(uuid)` remain postgres-owned SECURITY DEFINER with `search_path=public, auth, pg_temp`, authenticated/service_role EXECUTE, and no anon EXECUTE. There was an ordering defect because 19180000 and 19210000 both harden these same functions. Both migrations now preflight either the original expected path or the already-hardened empty path, preserve the same grants, set empty search_path, and verify postconditions. Their chronological sequence is now idempotent.
- **P2P authorization:** the three backend-only helper RPCs targeted by 19190000 and 19191000 still have authenticated EXECUTE in production; these candidate migrations revoke browser access while preserving backend/trigger-owner execution. The live helper functions exist. `p2p_appeals` is present, and read-only grouping found no duplicate pending appeal groups for restriction, event, or trade. This supports the partial unique-index precondition in 19192000, but the index must still be rehearsed.
- **PostgreSQL 17 MAINTAIN privilege:** live catalog checks confirmed anon and authenticated retain `MAINTAIN` on the targeted `ads`, `p2p_ads`, and `transfers` tables, and anon retains `SELECT` on `transfers`. Migration 19202000 removes only browser MAINTAIN and anon transfer-read privileges; it does not revoke authenticated participant SELECT or service_role writes.

### Live custody schema gap

The current live schema has `custody_signer_operations` and `onchain_kyt_screenings`, but these required objects are still absent:

- `custody_signer_audit_events`
- `custody_operation_approvals`
- `custody_policy_attestor_requests`

The live `custody_signer_operations` table also does not yet expose the later durable recovery / attestation columns introduced by the current candidate set. This is a concrete schema blocker for signer activation, not an advisor-only warning. The custody schema migrations (19100000-19160000) must be rehearsed as one dependency-ordered set against a schema-matched PG17 clone before any production application.

### Regression and release boundary

- Added `tests/service-role-jwt-hardening-migrations.test.mjs`, covering exact target lists, live gas receipt signature, wrapper/raw withdrawal dependency, service-role JWT guard preflight shape, and financial-table MAINTAIN scope.
- Migration contract suite: **4/4 PASS**.
- Chronological MFA migration idempotence suite: **2/2 PASS**.
- Full TypeScript project check: PASS; `git diff --check`: PASS.
- Full `bun run test:production-hardening`: **PASS, exit code 0, 65.05 seconds** after the migration-contract suite was registered.

**No production migration, SQL write, privilege change, secret read, Render update, worker schedule change, customer balance mutation, or release-flag change was made.** The full 20-migration candidate set still requires a newly generated whole-repository mapping, schema-matched PostgreSQL 17 rehearsal, and independently verified backup/restore evidence. Do not bulk-apply it or treat this live preflight as migration approval.


---

## 9. 20 December live migration and security refresh (read-only)

This addendum supersedes the 19 December migration inventory counts above for the current branch snapshot.

- Local migration files: 682; production migration records: 370 (latest `20261218122210`); staging records: 9 (latest `20261216072848`).
- Corrected mapping by exact version plus normalized filename: 339 exact matches, 27 production executions mapped by name under different timestamps, 107 pre-bootstrap baseline files, 4 zero-byte placeholders, 205 local-only files requiring individual classification, and 4 production-only records without a local filename match. The 27 name matches are not semantic proof; verify recorded SQL or recovered source before treating them as equivalent.
- Current mapping: `docs/release/migration-reconciliation-20261220.csv`. Captured ledger: `local-audit-logs/production-migrations-20261220.json`.
- Live security advisors report 18 authenticated-executable SECURITY DEFINER functions, insufficient MFA options, and leaked-password protection disabled. All 18 functions are postgres-owned; anon EXECUTE is denied. Sixteen have empty search_path; `assert_current_session_aal2(boolean)` and `user_has_verified_supabase_totp(uuid)` still have `search_path=public, auth, pg_temp`. Do not blanket-revoke; the local branch includes per-function fixes that remain unapplied.
- Live release controls: global kill switch ON; withdrawals and UTXO withdrawals OFF; prevent_new_ads/trades/transfers/withdrawals all true. Emergency mode and maintenance mode are false. Wallets, wallet_assets, ledger_entries, onchain_deposits and pending account-deletion cleanup queue counts are zero.
- Financial cron jobs 17/18/19 remain inactive. Production account-deletion cleanup queue lacks the lease columns introduced by local migration `20261220320000`; do not deploy the updated cleanup worker until its schema dependency is safely rolled out.
- No production or staging writes, DDL, migration applications, ACL/auth/secret/cron changes, deployment, B2 operations, or financial actions were performed. Mainnet remains NOT READY.


---

## Stage LXVI - 20 December production dependency and rollout-safety refresh

The latest live read-only inventory is 370 production migration records through `20261218122210`, 9 staging records through `20261216072848`, and 682 local SQL files with valid unique 14-digit prefixes. The current reconciliation CSV reports 339 exact version matches, 27 timestamp/name matches, 107 pre-bootstrap baseline files, 4 zero-byte placeholders, 205 local-only files requiring classification, and 4 production-only records without a local filename match. One timestamp/name mapping (`20261219211000` to production `20261218122210`) was checked against live restrictive AAL2 policies on `internal_transfers` and `trades`; 26 remaining name matches still require semantic comparison. Do not reapply name matches solely because timestamps differ.

The live `custody_signer_operations` table is postgres-owned with RLS and FORCE RLS, has zero rows, but still grants `service_role` direct INSERT/UPDATE and has a `SIGNED` status default. The custody audit, approval, and durable attestor request tables/columns are absent. Rehearse and apply the custody schema chain `20261219100000` through `20261219160000` in order before `20261220240000`, which moves mutations behind the postgres-owned RPC state machine and changes the default to `RESERVED`. Keep signer activation disabled.

Read-only preflight for the 20 December migrations found the required deposit-credit, trade/transfer kill-switch, legacy escrow, feedback/UTXO, maintenance, withdrawal-network, and full-admin governance objects present. Account-deletion lease columns are still absent. Wallet Cron HMAC prerequisites are present and the existing two active wallet cron jobs still use the legacy reusable-token header; `net.http_request_queue` is empty. The account-deletion Vault secrets `paxones_app_url` and `paxones_cron_secret` are absent and there are no pending/due deletion records. Do not configure them until migration `20261220320000` and the compatible application route are deployed.

Production remains fail-closed: global kill switch ON; withdrawals and UTXO withdrawals OFF; prevent-new-ads/trades/transfers/withdrawals true; zero active financial worker cron jobs. `npm run test:production-hardening` passed 306/306; full typecheck and `git diff --check` passed. The 34 disposable PG17 rehearsals all skipped because the connected Windows identity has enabled Administrators membership; do not bypass this safety guard. See `local-audit-logs/STAGELXVI-PRODUCTION-MIGRATION-DEPENDENCY-AND-SAFETY-RECONCILIATION-20261220.md` for the detailed dependency map and rollout conditions.


## Stage LXVII - 20 December production migration crosswalk and object-state verification

The production ledger remains at 370 migrations through `20261218122210`; the local inventory remains 682 SQL files. The reconciliation CSV still reports 339 exact matches, 27 timestamp/name matches, 107 pre-bootstrap baselines, 4 zero-byte placeholders, 205 local-only files and 4 production-only unmapped records. All 27 timestamp/name mappings have matching production ledger names, but only the AAL2 mapping has prior direct semantic validation. A title-token discovery pass over the 169 older Oct/Nov local-only files identified 62 possible production successors (46 exact normalized titles, 4 close and 12 weaker matches); 107 had no strong title candidate. This is not semantic equivalence and no migration was reclassified or marked applied.

Read-only production catalog checks for the expected effects of the 27 mapped migrations found 37/37 expected public functions, 16/16 expected tables and 10/10 enforcement triggers present; all 10 triggers were enabled. Relevant RLS policies were present and inspected SECURITY DEFINER functions denied anon EXECUTE. This is current object/ACL evidence, not a complete source-level comparison or behavioral rehearsal of all 26 remaining timestamp/name mappings.

The production custody write boundary remains a blocker: `custody_signer_operations` still grants service_role direct INSERT/UPDATE and defaults to `SIGNED`; the audit, approval and durable attestor schema chain remains unapplied. Keep signer disabled and rehearse `20261219100000` through `20261219160000`, then `20261220240000`, before any rollout. PG17 binaries are installed but the connected Windows identity has enabled local Administrators membership, so the disposable harness correctly skips; Docker/Podman are absent and WSL is not installed. Do not bypass the guard or repurpose the existing database service without proven isolation. See `local-audit-logs/STAGELXVII-PRODUCTION-MIGRATION-CROSSWALK-20261220.md`.


## Stage LXX - maintenance migration dependency guard and live production cross-check (2026-12-20)

A new dependency hazard was found in the ordered 20 December maintenance migrations: `20261220290000_schedule_wayones_maintenance_jobs.sql` precedes `20261220320000_account_deletion_cleanup_leases.sql`. The scheduler and finalizer previously could progress when Vault secrets existed before the later lease worker RPC/schema was installed. The local migration now refuses media-job activation and returns a blocked finalizer result until `claim_account_deletion_cleanup_batch(integer,integer)` is present, postgres-owned, SECURITY DEFINER, empty-search-path, service_role-executable and not browser-executable, and all four lease/retry columns exist. The PG17 rehearsal now asserts that a due profile remains pending before the lease migration and is queued before anonymization after it. This is a local-only fix and is not applied to production.

Read-only production refresh confirms project `eaiwgfxoiwxepinvcykg` is ACTIVE_HEALTHY on PostgreSQL 17.6.1.166; the migration ledger remains 370 rows through `20261218122210`; cleanup lease columns and claim RPC remain absent; no active WayOnes maintenance jobs were found among the checked names. The live `custody_signer_operations` table still grants service_role SELECT/INSERT/UPDATE and has status default `SIGNED`; custody audit, approval and durable attestor replay tables are absent. Current Supabase security issues remain 18 authenticated-executable SECURITY DEFINER warnings, insufficient MFA options, leaked-password protection disabled, and four RLS-enabled/no-policy notices. The latter tables deny anon/authenticated direct SELECT; do not blanket-revoke the 18 reviewed functions.

Validation: focused maintenance/cleanup tests 12/12; broader migration-contract tests 49/49; `npm run test:production-hardening` PASS; `npm run typecheck` PASS; rehearsal JS syntax PASS; `git diff --check` PASS. Full `npm run test:pg17` discovered 34 rehearsals, all 34 skipped because the current Windows identity has enabled local Administrators membership. This is not a runtime pass. No production/staging write, migration, cron, secret, deployment, commit or push was performed. Mainnet remains NOT READY.

Detailed evidence: `local-audit-logs/STAGELXX-MAINTENANCE-MIGRATION-DEPENDENCY-GUARD-20261220.md`.


## Stage LXXII - local custody signer state-machine migration (2026-12-20)

Added local migration 20261220330000_enforce_monotonic_custody_signer_transitions.sql after the RPC-only ACL boundary. It replaces the signer outcome RPC with a forward-only transition graph, signed evidence and distinct-peer quorum requirements, expiry and immutable tx/envelope/session checks, mandatory failure reasons, and postgres-owner/SECURITY DEFINER/service_role-only postconditions. The custody PG17 rehearsal includes negative transition and evidence cases and applies this migration twice. The local migration has not been applied to staging or production and has not passed runtime PG17 rehearsal because the connected Windows identity has enabled Administrators membership. Production remains at the previously observed 370 migration records through 20261218122210; the production signer table still has service_role direct DML and the SIGNED default, and the durable signer evidence chain remains absent. Do not mark this migration applied or enable financial operations until isolated rehearsal and full ordered rollout are complete.


## Stage LXXIV local-only custody approval migration note - 2026-12-20

Added local migration `20261220350000_two_phase_custody_approval_reservations.sql` after the monotonic signer and approval lock-order hardening migrations. It adds expiring approval reservations, a private durable signed-attestation table, atomic finalization/consumption, and service-role-only artifact recovery. It has been added to the disposable custody PG17 rehearsal's initial and re-apply migration lists. The rehearsal is still skipped by the non-admin Windows token guard, so no PostgreSQL runtime execution proof exists. This migration is not applied in production or staging and must not be marked reconciled from filename/timestamp similarity alone.
### Custody migration static safety follow-up ΓÇö verification pending

A final static source review found two migration-safety issues in the custody schema set. Both were corrected in the branch before any production or persistent staging application:

1. `20261219100000_custody_signer_durable_state.sql` previously selected every CHECK constraint whose definition contained the substring `status`, then dropped each one. The current live `custody_signer_operations` table has separate checks for status, network, asset and operation type. The migration now drops only the exact `custody_signer_operations_status_check` constraint and recreates it, preserving unrelated domain constraints.
2. `20261219120000_custody_authoritative_approvals.sql` installs an immutability trigger whose body reads `NEW.revoked_by_user_id`, while the prior column creation occurred only in the subsequent 19130000 migration. The nullable FK-bound column is now created in 19120000 before the trigger function/trigger is installed. The 19130000 `ADD COLUMN IF NOT EXISTS` is retained as an idempotent compatibility guard.

Added `tests/custody-schema-migration-preflight.test.mjs` and registered it with `test:production-hardening`. It statically checks the exact named status-constraint replacement, append-only audit event RLS/trigger, approval actor column ordering, strict recovery requirements, backend-only approvals/attestor paths and policy fail-closed markers.

**Verification boundary:** the last captured full `bun run test:production-hardening` result (exit 0, 65.05 seconds) occurred before these two final custody migration edits and before the new custody schema test was added. The authorized Windows Desktop Commander session subsequently reached its monthly usage cap; its current process output cannot be retrieved. Therefore the latest two custody migration changes and new test are explicitly **not yet independently executed/verified**. Do not describe them as passed. Production migrations remain unapplied.

No production or persistent staging SQL writes, DDL, grants, ACL changes, secrets, deploys, service settings, worker schedules, keys, balances, or release flags were changed.

### Live custody constraint and trigger precondition verification ΓÇö 2026-12-19

Read-only PostgreSQL catalog query now confirms the existing production `custody_signer_operations_status_check` has exactly that constraint name, and is separate from `custody_signer_operations_asset_code_check`, `custody_signer_operations_network_code_check`, and `custody_signer_operations_operation_type_check`. The corrected 19100000 migration therefore targets the real live status constraint and does not drop unrelated checks. Its existing status set contains SIGNED/BROADCASTED/CONFIRMED/REJECTED/FAILED; the ordered 19100000/19110000 migrations intentionally extend that status contract for reservation/signing/recovery/expiry lifecycle.

The same live read-only catalog query shows only the prior `trg_guard_custody_signer_ops_fresh_approved_kyt` trigger on the current production table. The durable attestation trigger and audit append-only trigger are indeed absent and are provided by the candidate schema set. No migration or write was made.

### 2026-12-19 ΓÇö Custody approval policy fail-closed corrections (execution pending)

A further review of `consume_authoritative_custody_approvals` found it initialized the dual-approval threshold to USD 2,000 and used `COALESCE(..., 2000)` if the `platform_settings` lookup returned no row. This could turn missing governance configuration into a permissive lower approval threshold. Changed the recorder to initialize the threshold as NULL, lock the canonical `platform_settings.id=1` row `FOR SHARE`, and raise `CUSTODY_APPROVAL_THRESHOLD_UNAVAILABLE` unless the row exists with a non-null positive threshold. The live read-only check confirmed exactly one id=1 row and a non-null positive threshold is currently present; no threshold value was retrieved or changed.

The admin approval recorder also accepted a caller-supplied future expiry without an upper bound. Its stored expiry is now `LEAST(requested expiry or now+15 minutes, now+15 minutes)`, preserving shorter expiry requests while preventing long-lived admin approvals. Added regression assertions to `tests/custody-schema-migration-preflight.test.mjs` for the locked singleton threshold and 15-minute expiry cap.

**Verification boundary:** These two latest changes, together with the earlier exact CHECK constraint and revoked_by_user_id ordering corrections, are source-inspected only. The local Desktop Commander session is still unavailable; the custody-schema preflight test and full production-hardening suite have not been executed after these final edits. The previous captured 65.05-second hardening pass predates them. Do not mark them passed or apply them to production based on source inspection.

## Stage LXXVI — source branch reconciliation (2026-12-20; no production writes)

The local hardening worktree was reconciled in a separate worktree rooted at remote branch tip `abdc8863d98ff3442753f03b37de7fad4ad1b051`, on local branch `wayones/full-app-production-closure-reconciled-20261220`. The source worktree and its 87 dirty entries remain untouched.

- 32 non-overlapping tracked changes applied from a preserved binary patch; six overlapping tracked files reconciled with three-way merging. Documentation union content was combined and duplicate merge lines removed.
- 44 non-colliding untracked files copied. Five paths already existed remotely; remote content was retained (the workflow was identical after line-ending normalization, and four custody SQL files differed only by a terminal newline). All local source variants are preserved under `C:\Users\theki\wayones-local-preservation-20261220`.
- Reconciled source validation: `npm run typecheck` PASS; `npm run test:production-hardening` PASS (59.99s); custody rehearsal/test syntax PASS; `git diff --check` PASS.
- No production/staging migration or SQL change was made. The latest production read-only snapshot remains separate from the local disposable PG17 runtime proof. Production migration inventory and schema parity still require a fresh read-only hosted refresh before any application.

Release boundary remains unchanged: mainnet NOT READY; signer, KYT, Didit, production migration reconciliation, external backup/restore proof, and owner-side release prerequisites remain outstanding. Keep deposits, credits, withdrawals, sweeps, custody signer activation and P2P financial release controls closed.
## Stage LXXVII — current migration crosswalk and test status (2026-12-20)

The migration reconciliation CSV has been refreshed to the current branch. It now contains 689 data rows: 685 local migration files with 685 unique 14-digit version prefixes and four production-only ledger rows. Status counts are 339 exact-version matches, 27 timestamp/name matches, 107 pre-bootstrap baselines, 208 local-only migrations requiring semantic classification, four zero-byte placeholders, and four production-only unmapped records.

The current live production ledger remains 370 entries through `20261218122210` based on the latest read-only Supabase refresh. The local-only migrations and timestamp/name matches are not assumed applied. The four production-only entries remain a reconciliation task.

The full disposable PG17 matrix run 20 on `6885d35e` executed 34 tests (25 pass, nine fail, zero skipped). The nine failures exposed two real migration defects and seven harness/assertion defects. Fixes are in isolated branch commit `c07270046a70349fd1f261d7fcba534ba3dd38c6`. Run 21 is active; no successful outcome is claimed until the hosted job reports it.

The P2P reputation migration is now tied to the actual preceding function definition through exact declaration and null-identity anchors, and refuses any unexpected drift before dynamic replacement. It restricts authenticated direct reads to the caller's own reputation but preserves the trigger-depth internal counterparty lookup. The withdrawal-network migration's outer dollar-quote delimiter is now unique from the nested SQL snippet delimiters. Test fixture fixes cover UUID-safe dispute selection, statement termination, exact MFA denial behavior, UUID/text comparison, temporary Linux socket directory, regular expressions, and explicit integer conversion.

No production write, migration application, deployment, financial action, secret mutation, cron change, or release switch change was performed. Keep deposits, balance credits, withdrawals, sweeps, signer activation and P2P financial releases closed.
## Stage LXXVIII — fresh production read-only refresh and hosted matrix follow-up (2026-12-20)

A fresh Supabase read-only query confirms 370 production migration records through `20261218122210`.

- `account_deletion_cleanup_queue` exists, is owned by postgres, and has RLS enabled but FORCE RLS disabled. `service_role` has SELECT/INSERT/UPDATE/DELETE. The columns `lease_token`, `lease_expires_at`, `next_attempt_at`, and `attempt_count` are all absent.
- No rows were returned for the four selected WayOnes maintenance jobs: `wayones-p2p-restriction-expiry`, `wayones-gcra-bucket-purge`, `wayones-account-deletion-finalizer`, and `paxones-account-deletion-media-cleanup`.
- `custody_signer_operations` remains postgres-owned with RLS and FORCE RLS enabled. Direct `service_role` SELECT/INSERT/UPDATE remain granted; DELETE is false. Its status default remains `SIGNED`.
- The latest catalog count is 18 public SECURITY DEFINER routines executable by authenticated, zero executable by anon, and zero without any function-level search_path setting. This does not mean all paths are empty or safe; the two AAL2 helper paths previously identified as `public, auth, pg_temp` still require their specific hardening migration.

Run 21 on `c0727004` executed 34 PG17 tests: 29 passed, 5 failed, zero skipped. Follow-up corrections address the five diagnostics: exact canonical escrow fixture ACL; P2P ACL-denial assertion; exclusion of external cloud-link messages from persistent media quota counts; maintenance test statement delimiters; and removal of a trailing tool-output artifact from the withdrawal network migration. Local static/typecheck/full hardening verification is passing. A new hosted PG17 run is required before treating these changes as runtime verified.

No production or staging database mutation, migration application, ACL change, cron activation, secret update, deployment, key ceremony, signing, broadcast, balance mutation, or release-flag change occurred. Keep the global kill switch and all deposit/withdrawal/sweep/P2P financial release gates closed.
## Stage LXXX — hosted PG17 run-22 follow-up (2026-12-20)

Run 22 on `e63f66f8c629395517d71211b1417ab1df0851ac` executed 34 PostgreSQL 17 rehearsals: 31 passed, 3 failed, 0 skipped. All three remaining issues were in isolated fixtures/tests:

- Expected direct P2P permission denials aborted the test transaction; the two denial checks now use savepoints and rollback-to-savepoint before the later trigger test.
- The maintenance fixture now creates `supabase_auth_admin`, which the production migration revokes from postgres-only account-deletion functions.
- The withdrawal queue fixture now places `WITH candidates` on its own two-space-indented line after `RETURN QUERY`, matching the migration's exact anchor. The migration's fail-closed source anchor was not loosened.

Local verification for the follow-up edits: P2P contracts 16/16, maintenance contracts 6/6, typecheck PASS, production-hardening PASS (87.68s), changed PG17 syntax PASS and diff check PASS. Hosted PG17 run 23 is pending; do not claim runtime verification until it reports 34/34 and zero skips.

No production SQL or setting was changed.
## Stage LXXXII — PG17 run-23 follow-up (2026-12-20)

Run 23 (`50571434180`) executed 34 tests on PostgreSQL 17.12: 31 passed, three failed, zero skipped. Prefix preflight 685/685, custody two-phase contracts 14/14 and standalone custody runtime rehearsal 1/1 passed.

Three remaining issues were fixture defects:

- P2P savepoint ordering corrected so each direct-call permission denial is individually rolled back before exercising the trigger-mediated caller path.
- Maintenance retry rehearsal now completes unrelated available queue rows before asserting that the target item's future `next_attempt_at` prevents a claim; two concurrency-held leases remain active and disjoint.
- Withdrawal-network fixture now places `WAYONES_WITHDRAWAL_ADMIN_PAIR_IDENTITY_TOTALS_V1` on the exact standalone line expected by the migration's fail-closed anchor. No production migration anchor or SQL was relaxed.

Local validation: PG17 source syntax PASS; P2P contracts 16/16; maintenance contracts 6/6; TypeScript PASS; full production-hardening PASS (86.04 seconds); diff check PASS. Hosted PG17 run 24 is the next acceptance gate; no full-matrix runtime pass is claimed yet.

No production database write, migration, cron activation, secret change, deployment or release-flag change was performed.
## Stage LXXXIII — hosted run-24 and production catalog/advisor review (2026-12-20)

Run 24 (`50571904784`, commit `53f0a9a2`) executed 34 PG17 tests: 32 passed, 2 failed, zero skipped. It passed migration prefixes 685/685, custody contracts 14/14, isolated custody runtime 1/1, P2P safety, account-deletion maintenance, and the other rehearsals. Remaining failures were test-only: PostgreSQL `int8` filtered counts returned as strings in the withdrawal harness; a deterministic worker PG17 port collided with a parallel cluster.

Current uncommitted corrections explicitly cast both filtered counts to integer and replace the worker test's process-derived port with an OS-assigned ephemeral loopback port. Production SQL is unchanged. Hosted run 25 is required; no pass is claimed yet. Windows local PG17 remains skipped by the existing standard-admin guard.

Fresh production advisor findings: 18 authenticated-executable `SECURITY DEFINER` routines; 4 RLS-enabled tables with no policy; leaked-password protection disabled; insufficient MFA method options; 132 informational unused-index findings. The four no-policy tables include the private production P2P release-gate table and three service/worker tables; review grants and schemas individually before deciding whether no-policy is intentional. Do not create broad policies or blanket-revoke business RPCs.

Semantic crosswalk evidence: account-deletion base profiles fields, queue table, trigger and due-deletion index exist, but the four lease/retry columns and `claim_account_deletion_cleanup_batch(integer,integer)` do not exist; selected WayOnes maintenance Cron jobs remain absent/inactive. The profile wallet identity trigger and wallet-index sequence/allocator/provisioning RPCs are present and allocator RPCs are service-role-only, but the live wallet/address immutable triggers are not named or wired identically to the local migration's four guards and unique indexes. P2P reputation function is self-scoped in its body but remains executable by authenticated and does not yet have the newer trigger-depth-only internal exception. These are partial matches only; the four production-only migration rows remain unresolved.

No production schema, grants, policies, indexes, Auth setting, cron job, secret, Render deployment, or financial release control was changed.
## Stage LXXXIV — production-only crosswalk source comparison and PG17 run-25 follow-up (2026-12-20)

Run 25 (`50572344210`) executed 34 PG17 tests: 33 passed, one failed, zero skipped. Preflight 685/685, custody contracts 14/14, dedicated custody rehearsal 1/1 passed. The failure was a fixture privilege sequence: the test toggled `asset_networks.is_withdrawal_enabled` while still operating as `service_role`; the corrected fixture resets to postgres for the operator configuration update and restores `service_role` for the approval RPC. This does not broaden production grants.

Crosswalk evidence: all five exact index names introduced by local migration `20261103200547` and all 13 names from `20261203035224` are present in production (18/18). That confirms the local index effects but does not prove the separate production-only auth/RLS optimization migration is equivalent.

MD5 of live `pg_proc.prosrc` compared with local candidate function bodies differed for the profile wallet guard, account deletion finalizer, cleanup scheduler, cleanup invoker, deletion ad deactivation trigger, and P2P reputation RPC. Production-only records `restore_account_deletion_grace_period_no_cron`, `profile_wallet_identity_guard_current_schema`, `optimize_auth_rls_and_index_new_foreign_keys`, and `enforce_self_scope_p2p_reputation_rpc` therefore remain unmapped. No semantic reclassification has been made.

Latest production ledger remains 370 entries through `20261218122210`. No production write or financial action occurred. Hosted run 26 is the next runtime acceptance gate.
## Stage LXXXV — hosted PG17 run-26 follow-up (2026-12-20)

Run 26 (`50572699755`) executed 34 PG17 rehearsals: 33 passed, one failed, zero skipped. Migration preflight 685/685; custody contracts 14/14; dedicated custody rehearsal 1/1 all passed.

The remaining withdrawal-network test failure occurred on the second idempotent migration application. It ran while the session still had `SET ROLE service_role`; metadata visibility through `information_schema.columns` was therefore restricted, causing the migration's fail-closed preflight to report missing canonical asset/network columns. The fixture now `RESET ROLE`s before migration reapplication so DDL and schema preflight run as the postgres/database owner. Service-role RPC behavior remains tested under service_role, and registry toggling is still performed as the owner. No production SQL/grants changed.

Changed test syntax and `git diff --check` pass. Hosted run 27 is the next acceptance gate.
## Stage LXXXV — PG17 run-26 and production integration configuration refresh (2026-12-20)

Run 26 (`50572699755`, commit `f7c06fb5`) executed 34 PG17 tests: 33 pass, 1 fail, 0 skipped. Migration preflight 685/685, custody contracts 14/14 and standalone custody runtime rehearsal 1/1 passed. The only failing test was the withdrawal migration's second application while `service_role` was still active; its `information_schema.columns` preflight correctly refused because the service role has no direct registry-table privileges. The fixture now resets to the database owner before the DBA-owned idempotent migration re-apply, while keeping the approval RPC call under `service_role`. No production SQL or grants changed.

Local checks after this fixture edit: Node syntax pass, withdrawal contracts 17/17, TypeScript pass, full production-hardening pass (81.75 seconds), diff check pass. Hosted run 27 is required.

Render's direct environment variable names still omit the remote signer endpoint/HMAC/key ID, policy-attestor endpoint/HMAC and mTLS certificate/key/server-CA configuration; no KYT API key is listed. The current source `PRODUCTION_FUNDS_CAPABILITIES` object keeps both `nonExportableSigner` and `onchainScreening` false. All known production Vault reads of legacy exportable seeds/private keys are blocked before the Vault RPC; `assertLegacyExportableSigningDisabled` also guards the local signing helpers. The lower-case legacy hot-wallet/mnemonic variable names remain configured in Render but their values were not inspected and must not be removed without key ownership/recovery review.

PublicAML v2 evidence aggregation reads `KYT_SCREENING_API_KEY`; Render has only `KYT_PROVIDER_NAME` and `KYT_SCREENING_API_URL`. The legacy `/v1/tx-enrich` direct helper intentionally fails closed in production, and the main v2 path is still source-gated by `onchainScreening=false`.
## Stage LXXXVI — PG17 release-gate result and production gaps (2026-12-20)

Hosted run 27 (`50572960044`, commit `bc4dca857ca825ef505325e474093c835c4fc305`) completed with **34/34 PG17 tests passing, zero failed and zero skipped**. The migration-prefix preflight passed 685/685 unique versions; two-phase custody contracts passed 14/14; dedicated custody PG17 rehearsal passed 1/1. All 34 matrix rehearsals passed.

The passing fixture contained two consecutive `RESET ROLE` calls before the second DBA-owned application of the withdrawal network migration. The local branch has been cleaned to one reset only; that test-only de-duplication must be rerun in hosted PG17 before claiming the latest branch tip itself has the same runtime proof.

Current local verification after the cleanup: PG17 test syntax pass; withdrawal network contracts 17/17; TypeScript pass; full production-hardening suite pass (81.75 seconds, before removing the redundant second reset); diff check pass.

Production status is unchanged: 370 migration records through `20261218122210`; custody durable audit/approval/attestor schema gaps; account-deletion lease/RPC gaps; no selected maintenance cron jobs; custody_signer_operations still has direct service_role DML grants and `SIGNED` default. Keep all financial release controls closed.
## Stage LXXXVIII — fresh production security/catalog crosswalk refresh (2026-12-20)

Live project `eaiwgfxoiwxepinvcykg` remains ACTIVE_HEALTHY on PostgreSQL 17.6.1.166. The production migration ledger remains 370 entries through `20261218122210`. The candidate branch has 685 migration files / unique prefixes; the numeric difference must not be treated as a simple unapplied queue because pre-bootstrap baselines, timestamp/name matches, zero-byte placeholders, and four production-only ledger rows require semantic crosswalk classification.

Fresh Supabase advisor results: 18 public SECURITY DEFINER routines executable by authenticated; four RLS-enabled tables with no policies; leaked-password protection disabled; insufficient MFA options; 132 informational unused-index findings; no health lints. Direct privilege checks confirmed anon and authenticated have no SELECT/INSERT/UPDATE grants on the four no-policy tables (`private.production_p2p_release_gate`, `public.account_deletion_cleanup_queue`, `public.onchain_kyt_screenings`, `public.trade_chat_limit_requests`). Preserve this deny-by-default posture; do not add broad policies to silence the advisor.

Three P2P helper SECURITY DEFINER RPCs (`count_user_active_trades`, `compute_user_p2p_30d_reputation`, `get_user_p2p_trade_capacity`) still have authenticated EXECUTE in production, with anon denied and service_role allowed. Candidate migrations `20261219190000`, `20261219191000`, and `20261220232000` add strict identity/trigger-call-graph preflights and remove direct authenticated execution. They are not applied in production.

Two MFA SECURITY DEFINER helpers (`assert_current_session_aal2`, `user_has_verified_supabase_totp`) still have search_path `public, auth, pg_temp`. Candidate migrations `20261219180000` and `20261219210000` set empty search_path while preserving authenticated execution required by the MFA restrictive RLS policy contract. Do not revoke those grants as an advisor-suppression measure.

The live `initiate_trade_with_escrow` function still accepts the legacy session-role GUC fallback when the auth UID is absent. Candidate migration `20261219200000` changes the caller fallback to signed JWT role only and fails closed on unrecognized function text. Related worker JWT hardening candidates are `20261219203000`, `20261219204000`, and `20261219205000`. They require the ordered disposable rehearsal and exact production preflight before any application.

Custody catalog confirmation: `custody_signer_operations` still grants service_role SELECT/INSERT/UPDATE; the targeted audit, approvals, and policy-attestor request tables were not present in the live catalog. `onchain_kyt_screenings` exists with service_role SELECT/INSERT and no UPDATE. This remains an explicit mainnet custody blocker.

Hosted run 28 (`50573367523`) passed 34/34 PostgreSQL 17.12 matrix cases, zero failures/skips. This is disposable test evidence only. Run 29 is separately validating the immutable Node 24-compatible GitHub Actions pins.

No production/staging migration, grant, policy, Auth setting, cron, secret, deploy, signer action, balance movement or financial release control was changed by this read-only refresh.
## Stage LXXXVIII — clean hosted PG17 and Node 24 actions (2026-12-20)

Hosted GitHub Actions run 29 (`50573685304`), commit `6aab9ca4903683c7c2caf4db87041b9a885de68c`, completed successfully with all 9 steps successful.

- Actions pinned by immutable commit SHA: checkout v7.0.1 `3d3c42e5aac5ba805825da76410c181273ba90b1`; setup-node v7.1.0 `949feb2413d6458794dcd2491c4babbbce0c15c1`.
- Node.js 24.20.0, PostgreSQL 17.12 on ubuntu-24.04.
- Migration preflight: 685 scanned, 685 unique valid prefixes.
- Custody approval/lock-order contracts: 14/14 pass; standalone custody rehearsal: 1/1 pass.
- Full PG17 matrix: 34 tests, 34 pass, 0 fail, 0 skipped; duration 51.00s.
- No Node 20 deprecation or forced Node 24 runtime warning appeared in the completed logs.

This remains disposable CI evidence, not production migration application. Live Supabase remains at the last independently read-only snapshot of 370 migrations through `20261218122210`. All financial gates remain closed.
## Stage LXXXVII — 41-migration newer-than-ledger dependency preflight (2026-12-20)

Fresh read-only ledger query: 370 entries, latest production version `20261218122210`. Local tree contains 41 versioned SQL migration files newer than that latest version. Crosswalk status among those 41 is 2 verified semantic matches and 39 local-only files requiring further classification. This is distinct from the four production-only entries already recorded in the CSV.

Verified aliases (no migration-ledger update or replay):

- `20261218130000_kyt_evidence_audit_and_signer_intent_binding.sql` → production `20261218121716`. The exact MD5 of both guard-function bodies matches live `pg_proc.prosrc`; required Stage 6 deposit and signer triggers are enabled; four named indexes, KYT/block hash columns, canonical outcome check, RLS/FORCE RLS and signer service-only policy/grants match. Production `custody_signer_operations` service_role may SELECT/INSERT/UPDATE but not DELETE, as declared by this Stage 6 migration.
- `20261219211000_use_aal2_session_helper_in_rls.sql` → production `20261218122210`. All six expected AAL2 RESTRICTIVE policies across `internal_transfers` and `trades` match the local SQL exactly. `withdrawal_requests` is absent; its branch is conditional and therefore skipped.

Important sequence note: `20261219110000_custody_signer_strict_recovery.sql` checks for `custody_operation_approvals` as one component of its returned durable-readiness JSON. Its code sets `ready=false` when that later-created table is absent; it does not raise or abort migration application merely because that table is absent. The approval table is created in `20261219120000`. This is a staged readiness dependency, not an unconditional ordering error.

Live prerequisite inventory:

- Present: `custody_signer_operations`, `onchain_kyt_screenings`, `onchain_deposits`, `deposits`, `asset_networks`, `platform_settings`, `system_settings`, `onchain_withdrawals`, `account_deletion_cleanup_queue`, `trade_files`, `trade_messages`, `disputes`, `support_admin_grants`, `feedbacks`, `utxo_reservations`, `internal.wallet_cron_auth`, `cron.job`, `vault.decrypted_secrets`.
- Absent: `custody_signer_audit_events`, `custody_operation_approvals`, `custody_policy_attestor_requests`, `custody_policy_attestations`, `internal.wallet_cron_requests`.
- Absent RPCs: `claim_account_deletion_cleanup_batch(integer,integer)`, `load_authoritative_custody_withdrawal_limits(uuid)`, `record_custody_signer_outcome(uuid,text,text,text,smallint[],text)`, `consume_authoritative_custody_approvals(...)`.
- Account deletion queue has only base columns; no `lease_token`, `lease_expires_at`, `next_attempt_at`, `attempt_count`. RLS is enabled, FORCE RLS false; service_role has DML; browser roles have no direct access.
- Custody signer operations has RLS+FORCE RLS, service-role SELECT/INSERT/UPDATE, no DELETE, and service-only policy. However `status` default is `SIGNED` and current check only allows `SIGNED`, `BROADCASTED`, `CONFIRMED`, `REJECTED`, `FAILED`; later local chain adds RESERVED/SIGNING/EXPIRED/RETIRED and immutable audit/replay state.
- Extensions present: pg_cron, pg_net, pgcrypto, supabase_vault. Presence does not mean cron jobs are active or secrets configured.

Four production-only migration records remain unmapped. The remaining 39 local migrations require individual exact-definition, grants, dependency, and precondition review. No production schema or migration ledger changes were made.
## Additional local PG17 rehearsal attempt — 2026-12-20

`npm run test:pg17` was executed on the Windows RDC session at candidate `01d65a5673f1384d1cb2cd8d5ff916e93f25c4be`. The script returned exit code 0, but the TAP summary was 34 tests, 0 pass, 0 fail, 34 skipped. Every rehearsal was skipped because PostgreSQL cannot start with the current Windows identity in the local Administrators group; the test contracts require a standard non-admin Windows identity.

This is not a local PG17 success. No rehearsal in that command actually executed. No OS account or group membership was altered to bypass the PostgreSQL safety restriction.

Hosted run 30 (`50577850854`) remains the relevant executed PG17 evidence for unchanged migration/custody paths: 34/34 pass, zero failures/skips; 685/685 migration prefix validation; custody approval/lock-order 14/14; dedicated custody migration rehearsal 1/1. Candidate commits after `4be2cf9` through `01d65a56` modify Didit code/tests and documentation/UI tests only; no migration/custody source was changed. This hosted run still does not constitute production migration application or backup/restore of the live database.
## Stage XCIII — custody Vault RPC export-control emergency candidate (2026-12-20)

Production read-only evidence found `public.get_wallet_custody_vault_secret(text)` is postgres-owned SECURITY DEFINER with empty search_path and service_role-only EXECUTE, but its currently deployed function body permits the service role to retrieve exportable mnemonic/private-key entries from `vault.decrypted_secrets`. Current production `main` SHA `445458fd1e053df2b6eb1213ad93d636576ac539` does not yet contain the candidate's production private-key read guard. The corresponding Vault secret names exist. No private values were selected or read.

Candidate migration `20261220360000_deny_exportable_custody_vault_secret_reads.sql` keeps the existing function signature/owner/SECDEF/search-path/ACL and rejects the five exportable signing secrets while retaining the four public hot-wallet addresses and read-only TRON provider API key. It has exact object/ACL/body preflight and postflight checks. It does not delete or rotate the underlying Vault values.

Candidate PG17 regression `tests/rehearsal-custody-vault-deny-exportable-secrets.pg17.mjs` validates the original service-role Vault reader, applies the migration twice, asserts all five exportable key names raise 42501, confirms public addresses/TRON API key still resolve, and preserves postgres ownership, SECDEF, empty search_path and service-role-only EXECUTE. It uses only synthetic mock credentials.

Fresh production financial snapshot: wallets 0, wallet_assets 0, nonzero balances 0, ledger_entries 0, deposits 0, withdrawals 0; `withdrawals_enabled=false`, `global_kill_switch_active=true`, and `prevent_withdrawals=true`. Four Vault-stored public addresses had zero supported native/USDT balances from public chain APIs at observation time, and zero BTC/LTC mempool balances. These observations are not a full proof of all possible token/chain exposure.

Production DDL has **not** been applied. The local `npm run test:pg17` command on the current Windows Administrator identity skips all PG17 tests; the new targeted test also skips locally for the same reason. Wait for hosted PostgreSQL 17 run before considering the single targeted migration. Do not apply the entire 315-count local-vs-production migration ledger difference or treat it as an ordered pending list. The existing production migration ledger through 20261218122210 remains unchanged.
## Correction — Supabase-managed Vault grants and supported custody RPC fix (2026-12-20)

Earlier Stage XCIII–XCVIII candidate notes explored revoking Vault schema/table/helper privileges from `service_role`. Hosted PostgreSQL showed those REVOKEs do not change the ACL, and the failure snapshot showed the grants remain. This is the expected Supabase-managed behavior, not a production database write.

Supabase's current KB (updated 2026-11-04) explains that `supabase_admin` is the owner/grantor of Vault objects and project `postgres` cannot revoke grants made by `supabase_admin`. `postgres` grant-option entries do not make it the original grantor. It also states that Vault is not an exposed Data API schema and the Dashboard does not let projects add it; normal clients reach Vault only if it is exposed or via a function in an exposed schema that reads Vault. Reference: https://supabase.com/kb/troubleshooting/revoking-privileges-on-storage-pg_cron-vault-and-extension-objects-has-no-effect-916576.

The final candidate therefore removes all direct Vault REVOKE attempts. It replaces only the exposed service-role public accessor `public.get_wallet_custody_vault_secret(text)` so that the five deposit-mnemonic/hot-wallet private-key names throw `42501 CUSTODY_EXPORTABLE_SIGNING_DISABLED`, with unknown names fail-closed and only four public addresses plus the read-only TRON provider API key allowed. It preserves existing owner, SECURITY DEFINER, empty search_path and service-role-only execute ACL. The five underlying secrets remain in Vault and are not selected or modified.

The new migration is `supabase/migrations/20261220053225_deny_exportable_custody_vault_secret_reads.sql`, immediately after production latest applied version `20261218122210`. This file was first created using `supabase migration new`, then version-reconciled to the next production sequence. It replaces previous unverified candidate attempts at invalid/later prefixes `20261220360000` and `20261220052201`.

The revised disposable PG17 test reproduces `supabase_admin` as Vault owner/grantor and non-superuser `postgres` as migration role. It applies the final migration twice; verifies five RPC denials, public address/TRON API success, anon/authenticated RPC denial, preserved service_role Vault grants, and the function owner/SECDEF/path/ACL. Local PG17 remains skipped under the Windows Administrators identity. A new hosted run for this corrected version is required before production application.
## Stage C — custody Vault RPC hotfix applied and production migration ledger verified (2026-12-20)

Hosted disposable PostgreSQL 17 run 47 (`50586061401`) and PR run 48 (`50586093644`) on code candidate `308f8384` both passed: migration prefixes 686/686, custody approval contracts 14/14, dedicated custody migration rehearsal 1/1, custody Vault RPC export-control rehearsal 1/1, full PG17 matrix 35/35, zero failures/skips.

Applied only `deny_exportable_custody_vault_secret_reads` to production project `eaiwgfxoiwxepinvcykg` using Supabase's migration service. The service-generated applied version is `20261220053225`. The production ledger now contains 371 migrations and includes the exact record `{version: 20261220053225, name: deny_exportable_custody_vault_secret_reads}`; the preceding head was `20261218122210`. Local migration file and targeted PG17 test path were renamed to `20261220053225_deny_exportable_custody_vault_secret_reads.sql` to match the stored entry.

Independent production SQL verification of `public.get_wallet_custody_vault_secret(text)` after apply confirms owner `postgres`, SECURITY DEFINER true, empty `search_path`, service_role EXECUTE true, anon/authenticated EXECUTE false, marker `CUSTODY_EXPORTABLE_SIGNING_DISABLED` present, and all five signer private-key/mnemonic name guards present. The approved public address allowlist remains in the function definition. No production key/mnemonic values were retrieved.

The first attempt to apply SQL included a non-SQL Remote Desktop reader footer and failed syntax before commit; the ledger remained 370 and function marker absent. The corrected retry stripped that wrapper line, returned success, and the postflight above proves the migration is now active.

Do not run `supabase db push` on the current repo: many unrelated local migrations remain pending/out-of-sync and the applied hotfix has a generated service timestamp. Reconcile the full migration graph before any batch rollout. The direct Supabase-managed Vault schema/table/helper ACLs remain as `supabase_admin` grants; they were not revoked. The security control is the guarded exposed public RPC, which is the Data API path reviewed in this audit.

This database-only emergency control is not an app deployment or a non-exportable signer. Render production remains on `main` SHA `445458fd1e053df2b6eb1213ad93d636576ac539`; candidate PR #113 remains draft/unmerged. Deposits, withdrawals, sweeps, signing and broadcast remain disabled; `global_kill_switch_active=true`, `withdrawals_enabled=false`, `prevent_withdrawals=true`. Commercial mainnet custody remains NOT READY.

## Stage XCIV — current production ledger, controls, and migration crosswalk refresh (2026-12-20)

**Read-only Supabase refresh:** Project eaiwgfxoiwxepinvcykg is ACTIVE_HEALTHY on PostgreSQL 17.6.1.166. The live migration ledger contains **377 records**, latest version 20261220074816. The seven December 20 changes below are present in the live ledger and their local filenames now match the recorded versions:

- 20261220053225 deny_exportable_custody_vault_secret_reads
- 20261220054417 harden_p2p_appeal_reference_ownership
- 20261220070217 fail_closed_active_trade_count_rpc
- 20261220073514 fail_closed_p2p_capacity_rpc
- 20261220073702 prevent_duplicate_pending_p2p_appeals
- 20261220073725 restrict_p2p_helper_rpc_acl
- 20261220074816 harden_mfa_security_definer_search_path

All seven were individually rehearsed on hosted disposable PostgreSQL 17 before application. The updated reconciliation source is docs/release/migration-reconciliation-20261220.csv, rebuilt by scripts/rebuild-migration-crosswalk.mjs from a fresh read-only 377-row Supabase ledger export and the 686 current local SQL files. The new script tests pass 4/4; node scripts/check-migration-versions.mjs passes 686/686 unique prefixes.

**Current crosswalk totals (not an execution queue):**

| Classification | Count |
|---|---:|
| Exact version matches | 346 |
| MCP timestamp/name variants (name match only; semantic review remains separate) | 25 |
| Independently verified semantic-effect matches | 2 |
| Pre-bootstrap baseline files | 107 |
| Zero-byte placeholders | 4 |
| Local-only files requiring individual classification | 202 |
| Production-only records without a local match | 4 |
| **Local SQL files / Production ledger records** | **686 / 377** |

A timestamp/name alias is not proof that the SQL body or all of its effects match. The two semantic-effect matches retain their existing evidence in the CSV. The 202 local-only rows remain unclassified and must be reconciled individually by object, dependency, function body, RLS, ACL, trigger, and precondition checks. The four production-only rows remain explicit exceptions. Never interpret 686 minus 377 as a deployable migration batch; do not run supabase db push.

**Current live release controls and ledger state:**

- platform_settings.global_kill_switch_active=true; withdrawals_enabled=false; utxo_withdrawals_enabled=false.
- system_settings.prevent_new_ads, prevent_new_trades, prevent_transfers, and prevent_withdrawals are all true.
- Financial cron jobs 17 (sweeper), 18 (withdrawal worker), and 19 (deposit confirmation) are all inactive. Separate read-only reconciliation, market-price, and presence-expiry jobs 14–16 are active.
- Production counts remain zero for wallets, wallet_assets, ledger_entries, and onchain_deposits in this read-only snapshot.
- custody_signer_operations exists with RLS and FORCE RLS. anon and authenticated have no SELECT; service_role has SELECT/INSERT/UPDATE. Its status default remains SIGNED. The custody audit events, approvals, policy-attestor request, and durable attestation tables are absent. Local migration 20261220240000_lock_custody_signer_state_writes_to_rpcs.sql remains unapplied; direct service-role state mutation must be removed before signer release.
- account_deletion_cleanup_queue exists with RLS but not FORCE RLS. Browser roles have no SELECT; service_role has SELECT/INSERT/UPDATE. Lease columns lease_token, lease_expires_at, next_attempt_at, attempt_count are absent, and the lease-backed claim RPC is not present. Do not deploy the new cleanup worker before migration 20261220320000 and the ordered maintenance dependencies are reconciled.
- onchain_kyt_screenings and trade_chat_limit_requests have RLS enabled with no policies; private.production_p2p_release_gate also has no policies. Direct table SELECT for anon and authenticated is false on all four tables; preserve this deny-by-default posture rather than adding broad policies to silence the advisor.
- The three P2P helper routines (count_user_active_trades, compute_user_p2p_30d_reputation, get_user_p2p_trade_capacity) are postgres-owned SECURITY DEFINER with empty search paths; anon/authenticated EXECUTE is false and service_role EXECUTE is true.
- assert_current_session_aal2(boolean) and user_has_verified_supabase_totp(uuid) are postgres-owned SECURITY DEFINER routines with empty search paths. Their authenticated/service_role execution remains enabled for the MFA restrictive RLS contract; anon remains denied.
- Current security advisor snapshot: 15 authenticated-callable SECURITY DEFINER findings, 4 RLS-without-policy findings, leaked-password protection disabled, and insufficient MFA options. Performance advisor: 132 informational unused-index findings. Do not blanket-revoke legitimate actor-bound functions or drop financial indexes based only on an unused-index advisory; continue one-function-at-a-time source/ACL/identity review.

No migration was applied during this refresh. It was read-only except for local report/crosswalk regeneration. Production deploy, application settings, Auth configuration, cron state, secrets, signing, broadcast, and funds movement were not changed.

Mainnet/commercial readiness remains **NOT READY**. Keep signer, on-chain screening release flag, deposits, withdrawals, sweeps, and broadcasts disabled.


## Production-only source recovery classification — 2026-12-20

The current CSV now records all four production-only ledger rows as production_only_unmapped_source_recovered, not as exact/local migration matches. Their exact SQL statement text was preserved earlier in supabase/recovered-production-migrations/ from the production ledger archive. They remain **semantically unmapped to the normal local migration chain**: no local version or filename is assigned, and no source file was copied into supabase/migrations/.

The four recovered archive files are:
- 20261218120848_restore_account_deletion_grace_period_no_cron.sql
- 20261218121435_profile_wallet_identity_guard_current_schema.sql
- 20261218121925_optimize_auth_rls_and_index_new_foreign_keys.sql
- 20261218122121_enforce_self_scope_p2p_reputation_rpc.sql

This classification means only that exact source statements were recovered and integrity-preserved. The live production effects have not yet been fully semantically reconciled to a local migration. The recovered archive README explicitly forbids replaying them through Supabase CLI or direct SQL. The four records continue to count as production-only exceptions, not as part of the 346 exact, 25 filename/name-alias, or 2 verified semantic mapping groups.

The updated crosswalk builder validates that each recovered archive path exists inside the repository and keeps it separate from local migration mappings. Regression coverage is now 5/5.


## Financial-table PostgreSQL 17 MAINTAIN privilege finding — 2026-12-20

A live read-only catalog check found that anon and authenticated both had effective PostgreSQL 17 MAINTAIN privileges on public.ads, public.p2p_ads, and public.transfers. anon also had table-level SELECT on public.transfers, even though the transfer RLS contract provides no anonymous read policy. The relevant policies currently exist: public-active-only SELECT on ads/p2p_ads and authenticated sender/recipient SELECT on transfers. Service-role SELECT/INSERT/UPDATE on transfers is present.

A new forward-only candidate migration is 20261220171000_revoke_browser_maintain_financial_table_privileges.sql. Its preflight requires postgres ownership, RLS enabled, the expected ad and transfer policies, public ad SELECT, authenticated transfer SELECT, and service-role transfer read/write privileges. It revokes MAINTAIN from PUBLIC/anon/authenticated on the three tables and revokes only PUBLIC/anon SELECT on transfers. Postflight requires:
- no effective browser-role MAINTAIN on these tables;
- no anonymous transfer SELECT;
- public ad SELECT and authenticated transfer SELECT unchanged;
- service-role transfer SELECT/INSERT/UPDATE and direct service-role MAINTAIN unchanged.

The migration does not change RLS policy definitions, customer records, indexes, ledger entries, balances, triggers, or cron schedules. The disposable PG17 rehearsal is registered in npm run test:pg17; a static contract is registered in npm run test:production-hardening. Static contracts pass 3/3. This Windows administrator session skipped the local PG17 rehearsal by design; the hosted Linux run is the required integration gate. The candidate migration has not yet been applied to production.


## Live financial-table MAINTAIN privilege remediation — APPLIED and independently verified (2026-12-20)

The narrow forward-only migration 20261220120556 / revoke_browser_maintain_financial_table_privileges was applied to production Supabase project eaiwgfxoiwxepinvcykg after hosted disposable PostgreSQL 17 rehearsal passed on the candidate SQL.

**Live postflight:**
- public.ads, public.p2p_ads and public.transfers remain postgres-owned with RLS enabled.
- has_table_privilege now confirms anon and authenticated MAINTAIN = false on all three tables.
- anon SELECT on transfers = false.
- anon/authenticated SELECT on public ads and P2P ads remains true (the original active-ad RLS policies are unchanged).
- authenticated SELECT on transfers remains true (the original sender/recipient RLS policy is unchanged).
- service_role SELECT/INSERT/UPDATE and MAINTAIN remain true on the three tables.
- Read-back of pg_policies confirms all six existing ad/transfer policies remain present with the same role and predicate expressions.
- The migration preflight and postflight both succeeded inside the transactional application. A subsequent independent read-only catalog check confirms the effective role privileges above.

The new migration is now locally named supabase/migrations/20261220120556_revoke_browser_maintain_financial_table_privileges.sql, matching the exact version and name recorded in Supabase's migration ledger. No application deployment, data change, RLS policy change, financial balance change, cron change or release setting change occurred.

**Fresh migration crosswalk:** 687 local SQL files / 378 production ledger records:
- 347 exact version/name matches (including this applied remediation);
- 25 MCP timestamp/name aliases (not semantic proof);
- 2 independently verified semantic-effect matches;
- 107 pre-bootstrap baseline files;
- 4 zero-byte placeholders;
- 202 local-only files requiring individual classification;
- 4 production-only recovered SQL archives, still semantically unmapped and prohibited from replay.

The new security finding is closed in production. This does not close the remaining custody, KYT, KYC, recovery, operational, legal or commercial release blockers.


## Interim custody signer direct-write lock — APPLIED and live-verified (2026-12-20)

Production migration 20261220122213 / revoke_direct_custody_signer_table_writes was applied after hosted PostgreSQL 17 run #74 succeeded on the candidate. Independent live postflight verifies:
- custody_signer_operations remains postgres-owned with RLS and FORCE RLS enabled.
- The table remains empty (0 rows); status default is still 'SIGNED'::text and the original terminal-only check constraint is unchanged.
- The existing custody_signer_operations_service_only RLS policy is unchanged.
- service_role SELECT remains true for read-only diagnostics.
- service_role INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER are all false.
- anon and authenticated table SELECT/INSERT are false; no column-level ACLs remain.
- The audit table and durable reservation/outcome/recovery RPCs remain absent. Therefore the only secure state-changing RPC layer is still not deployed; signing remains disabled and cannot proceed.

The migration does not enable the signer, change the status constraint/default, modify rows, or alter the release flag. It creates an intentional temporary read-only custody operations state until the complete database-owned state machine and immutable audit schema are installed and rehearsed. Do not apply the full later RPC-only migration until its exact table/function prerequisites are present and the complete migration matrix passes.

Current live production ledger is 379 rows through 20261220122213. Fresh crosswalk is 688 local / 379 production:
- 348 exact version/name matches;
- 25 timestamp/name aliases (not semantic proof);
- 2 independently verified semantic-effect matches;
- 107 pre-bootstrap baselines;
- 4 zero-byte placeholders;
- 202 local-only migrations requiring individual classification;
- 4 production-only recovered SQL sources that remain semantically unmapped and must never be replayed.


## Custody approval actor foreign-key indexes — candidate, awaiting hosted PostgreSQL 17 (2026-12-20)

The current Supabase performance advisor identified three unindexed auth.users foreign keys on public.custody_operation_approvals: approver_user_id (ON DELETE RESTRICT), initiator_user_id (ON DELETE SET NULL), and revoked_by_user_id (ON DELETE RESTRICT). A narrow migration candidate 20261220134929_index_custody_approval_actor_foreign_keys.sql adds one btree index for each exact UUID FK.

The migration preflights postgres ownership, RLS + FORCE RLS, UUID column types, and exact FK definitions. Postflight checks all three indexes are valid, ready, non-partial btree indexes on the intended leading column. It does not alter table rows, grants, RLS policies, functions, approvals, or release controls. No index has been applied to production yet.

Static custody schema contracts pass 9/9; the full production-hardening suite and TypeScript pass; migration version preflight is 690/690. Local PG17 is deliberately skipped under the Windows administrator identity. The exact disposable PostgreSQL 17 rehearsal is registered in tests/rehearsal-mainnet-custody-signer.pg17.mjs and requires hosted Linux validation before production application.

## Stage XCVI — 20 December account closure and KYC least-privilege production application

This section is the latest production snapshot and supersedes older migration counts and the earlier local-only status for the two migrations named below.

- Supabase production ledger: **395 recorded migrations**. Local source tree: **692 versioned SQL files**.
- Rebuilt crosswalk: **352 exact version matches**, 36 timestamp/name aliases (not semantic proof), 2 verified semantic-effect matches, 107 pre-bootstrap baselines, 4 zero-byte placeholders, **191 local-only files still requiring individual classification**, 4 recovered production-only SQL sources remaining semantically unmapped and non-replayable, and 1 further production-only record without recovered source.
- Applied the exact Supabase-generated versions and renamed the local files to match: 20261220161923 account_deletion_public_anonymisation and 20261220162003 kyc_regulatory_declarations_and_access. Both have live postflight proof and are now exact-version rows in the migration crosswalk.
- Account deletion finalizer is postgres-owned SECURITY DEFINER with empty search_path and postgres-only EXECUTE. It now enforces the already-installed lease claim dependency, clears public profile identity fields and minimises optional Auth metadata only when invoked for a due DELETION_PENDING account.
- The durable B2 cleanup queue copies avatar/photo URL values before the profile is anonymised. The separate cron worker uses those copied values to delete validated user-scoped B2 avatar objects and marks the lease complete. Live queue state: 0 rows, 0 pending, 0 completed, 0 leased. No pg_cron job currently schedules the finalizer or cleanup worker; neither was invoked or activated.
- Live profile postflight: 2 total profiles, 0 pending deletions, 0 deleted profiles. No account or Auth row was changed by migration application.
- KYC regulatory declaration table is private, RLS+FORCE RLS, service-role SELECT/INSERT only, immutable and currently empty. Browser roles have no SELECT on kyc_verifications; service_role has SELECT only. The Didit webhook is the only runtime reader and uses service_role; KYC state writes remain through the postgres-owned RPC boundary.
- Hosted PostgreSQL 17 run #82 on commit b03004dcf3a29ec0dc81ab6466bebbcb586f3ccc passed the full matrix 37/37, zero failures and zero skips. It included both account closure/anonymisation and KYC minimisation rehearsals, the custody approval/lock-order 15/15 group, durable custody migration 1/1 and Vault export-control 1/1.
- Full local production-hardening on the filename-aligned tree passed, exit 0 in 60.14 seconds; TypeScript and edge-worker checks/build were included. Local PG17 remains skipped under the Windows Administrators-token guard; hosted Linux PG17 is the runtime database evidence.
- Do not apply the later 20261220290000 maintenance-scheduling migration yet. It would add maintenance schedules and could begin processing due account closures once Vault prerequisites are present. The finalizer remains unscheduled until the owner has reviewed Vault secrets, the retention decision and the B2 cleanup operating procedure.

**Overall release remains NOT MAINNET OR COMMERCIAL READY.** External custody HSM/KMS peer provisioning and ceremony, production mTLS/address reconciliation/recovery, commercial KYT coverage/SLA, Didit compliance profile/webhook/data minimisation, support-admin reauthentication after TOTP expiry, complete migration classification, backup/restore and legal/AML operating gates remain outstanding. Keep PR #113 draft, do not deploy the candidate and do not unlock financial capabilities.
## Stage XCVII — Support Admin signed-session reauthentication (2026-12-20)

- Added a dedicated /support-admin/reauth page outside the full-admin layout, plus a strictly scoped POST endpoint. It requires an authenticated identity, enabled support grant, unrestricted active profile, canonical exclusion of full-admin identities, enrolled TOTP and the persistent 2FA rate limit.
- Failed, rate-limited and successful attempts are written to support_admin_activity; no cookie is issued unless the TOTP is valid, rate-limit reset succeeds and the audit insert succeeds.
- Success issues only the ordinary signed administrator 2FA session cookie. It does not activate/extend a support emergency session and does not consume an emergency use. Emergency-session activation remains a separate, fresh-TOTP action after reauthentication.
- Middleware permits only the exact support reauthentication page and endpoint within the scoped support route gate. An expired signed TOTP session routes to the support reauthentication page; an expired/revoked emergency grant routes back to the read-only support dashboard. The route is no-indexed and excluded in robots.
- Focused support reauthentication contract tests: **5/5 pass**. Complete support-admin hardening contract group in the latest full suite: **11/11 pass**. Existing support scope and Superadmin-only route checks remain in force.
- Latest full npm run test:production-hardening after implementation and UX redirects: **PASS, exit 0, 67.04s**.
- Next.js build compiled and reached final lint/type validation; a final explicit build exit marker is being captured before commit.
- Limitation: no real support account/browser was used for a live TOTP reauthentication session. The browser E2E lifecycle remains an operational validation item; static contracts and compile/build evidence do not substitute for it.

**Release status remains NOT READY.** This change does not enable support financial controls, create emergency sessions automatically, change global financial gates or address the independent custody HSM/KMS, KYT, Didit compliance, migration-classification and legal/operational blockers.

## Stage XCV — live production ledger refresh and source recovery (2026-12-21)

A fresh read-only Supabase ledger export for project `eaiwgfxoiwxepinvcykg` reports **402 applied migrations through `20261221162457`**. The current source tree contains **699** versioned migration files. The raw version-only report is not the semantic crosswalk and must not be used as an execution queue.

The refreshed `docs/release/migration-reconciliation-20261221.csv` records:

- 359 exact version matches;
- 36 MCP timestamp/name aliases (name match only, not semantic proof);
- 3 verified semantic-effect matches;
- 107 pre-bootstrap baseline files;
- 4 zero-byte placeholders;
- 190 local-only migrations still requiring classification;
- 4 production-only migrations whose exact SQL is archived under `supabase/recovered-production-migrations/` but remains semantically unmapped and non-replayable.

Seven production-applied migration sources were recovered from the authorized `wayones/production-hardening-20261215` GitHub branch and restored at their exact production versions: `20261220180746`, `20261220181450`, `20261221121515`, `20261221154551`, `20261221160933`, `20261221162216`, and `20261221162457`.

The remaining index-only production record `20261220140129_index_custody_approval_actor_foreign_keys` was semantically matched to local `20261220134929_index_custody_approval_actor_foreign_keys.sql` after live read-only checks confirmed the exact three index definitions, all three FK definitions, postgres ownership, and forced RLS on `custody_operation_approvals`. This is recorded as a verified semantic-effect match, not an exact source/timestamp match.

**Current production mapping coverage is 398/402; the four archived production-only SQL records remain intentionally unmapped.** The 190 local-only migrations are not assumed applied and must be classified by exact function body, table/column state, RLS, grants, indexes, triggers, dependencies and preconditions. Do not run `supabase db push`, do not replay the 4 recovered archives, and do not bulk-apply local-only files.

No production schema or migration ledger change was made during this refresh. The release gate remains blocked pending individual semantic reconciliation and disposable PostgreSQL 17 rehearsal of any forward-only changes.
