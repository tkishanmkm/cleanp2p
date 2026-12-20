# Production database security audit — 2026-12-20

Project: `paxonesflows` (`eaiwgfxoiwxepinvcykg`)
Database: PostgreSQL 17.6.1.166; project status ACTIVE_HEALTHY
Scope: read-only catalog, migration-ledger, privilege and Supabase advisor review.

## Release-gate result

Production is NOT READY. This audit made no database writes, migration applications, grants, policy changes, Auth setting changes, secret changes, cron changes, or financial operations.

The production migration ledger contains 370 records and ends at `20261218122210`. The isolated candidate branch contains 685 migration files with 685 unique version prefixes. The 315-count arithmetic difference is not a safe pending-migration count: the existing crosswalk includes pre-bootstrap baselines, timestamp/name matches, placeholders and four production-only records. Do not apply the local tail blindly. Resolve each migration semantically against live object definitions and prerequisites, then rehearse the ordered rollout.

## Supabase advisor snapshot

- Security checks: 4 finding categories.
- SECURITY DEFINER functions executable by authenticated: 18.
- RLS-enabled/no-policy tables: 4.
- Leaked-password protection: disabled (Auth warning).
- MFA methods: insufficient configured options (Auth warning).
- Performance: 132 informational unused-index findings.
- Health checks: no lints returned.

### Authenticated SECURITY DEFINER functions

The 18 advisor findings are not 18 equivalent vulnerabilities. They comprise:

1. `assert_current_session_aal2(boolean)`
2. `compute_user_p2p_30d_reputation(uuid)`
3. `count_user_active_trades(uuid)`
4. `create_buy_ad_atomic(...)`
5. `create_sell_ad_atomic(...)`
6. `enforce_and_list_device_sessions()`
7. `get_user_p2p_trade_capacity(uuid)`
8. `initiate_trade_with_escrow(...)`
9. `is_active_full_admin_for_current_user()`
10. `is_admin()`
11. `raise_trade_dispute(...)`
12. `record_ad_offline_open_attempt(...)`
13. `revoke_device_session(uuid)`
14. `set_my_presence(boolean)`
15. `set_user_block_atomic(uuid,text)`
16. `submit_p2p_appeal(...)`
17. `user_has_verified_supabase_totp(uuid)`
18. `verify_admin_login(...)`

Application-facing trade, ad, dispute, presence, device-session and user-block operations intentionally use authenticated RPCs and must not be blanket-revoked. Their entrypoints require per-function identity, ownership, status and mutation-path review.

The three P2P helper routines `count_user_active_trades`, `compute_user_p2p_30d_reputation`, and `get_user_p2p_trade_capacity` are different: candidate application reads use the service-role client, and database trigger callers are postgres-owned SECURITY DEFINER functions. Production currently grants authenticated EXECUTE on all three (anon EXECUTE is false; service_role EXECUTE is true). Candidate migrations `20261219190000`, `20261219191000`, and `20261220232000` add fail-closed identity checks and revoke unnecessary direct authenticated RPC access with preflight/postflight checks. Run 28's disposable PostgreSQL 17 matrix passed; production has not received these migrations.

Two MFA routines, `assert_current_session_aal2(boolean)` and `user_has_verified_supabase_totp(uuid)`, currently have SECURITY DEFINER search_path `public, auth, pg_temp`. Their authenticated EXECUTE grant is needed by the restrictive MFA RLS policy contract; do not revoke it as a quick way to silence the advisor. Candidate migrations `20261219180000` and `20261219210000` set an empty search_path and preserve the authenticated/service_role grants while denying anon. Both remain unapplied in production.

The live `initiate_trade_with_escrow` definition still accepts a session-role GUC fallback when the auth UID is absent. Candidate migration `20261219200000` replaces the reviewed legacy guard with a signed JWT-only service-role check and fails closed on definition drift. Related worker RPC hardening candidates `20261219203000`, `20261219204000`, and `20261219205000` must be reviewed and rolled out only after their exact signatures/owners/ACL preflights pass. Do not treat advisor count alone as proof of exploitability or remediation.

## RLS-enabled tables with no policies

The four findings are:

- `private.production_p2p_release_gate`
- `public.account_deletion_cleanup_queue`
- `public.onchain_kyt_screenings`
- `public.trade_chat_limit_requests`

A live privilege check confirmed that anon and authenticated have no SELECT, INSERT or UPDATE grants on any of these tables. The service/worker-only, deny-by-default posture is therefore consistent with the current grant state. `onchain_kyt_screenings` also has FORCE ROW LEVEL SECURITY enabled. Do not add broad client policies just to remove the informational advisor finding. Keep grants and RLS in a least-privilege model; verify service-role access separately where the worker requires it.

## Index findings

The 132 unused-index findings are informational. They do not prove an index is safe to drop: the production workload is not yet representative of sustained commercial traffic, and some indexes support future worker or rare incident/recovery paths. No indexes were removed. Reassess after representative workload metrics and query-plan evidence exist.

## Auth dashboard items

- Leaked-password protection is disabled. Enable it in Supabase Auth settings before public onboarding, then test signup/password-change behavior.
- MFA options are insufficient. Decide and enable supported factors consistent with the product's MFA policy; preserve the existing in-app TOTP/AAL2 guards and test enrollment, challenge, recovery and sensitive-action enforcement.

These are project Auth configuration items, not SQL migrations. They were observed only; no setting was changed.

## Additional live custody catalog confirmation

- `custody_signer_operations` exists with RLS and FORCE RLS enabled, but service_role still has direct SELECT/INSERT/UPDATE privileges.
- `custody_signer_audit_events`, `custody_signer_approvals`, and `custody_policy_attestor_requests` were not found in the targeted production relation catalog query.
- `onchain_kyt_screenings` exists with service_role SELECT and INSERT privileges; UPDATE is not granted.
- These differences block signer activation. The corresponding ordered custody migrations remain candidate-only.

## Next safe actions

1. Complete hosted run 29 on the latest CI workflow commit and inspect the final job/step outcomes.
2. Refresh the migration crosswalk from the live ledger and live schema; resolve production-only entries and object-body differences before any rollout.
3. Rehearse the ordered MFA, P2P helper ACL, trade JWT-only, worker JWT-only, custody, and account-deletion migrations on a disposable PostgreSQL 17 database.
4. Prepare a controlled production migration batch only after exact schema/ACL preflights pass and a verified rollback/recovery plan exists.
5. Keep signer, KYT, deposit-credit, withdrawal, sweep and P2P financial release capabilities disabled until external dependencies and end-to-end production evidence are complete.

## Evidence boundary

Run 28 `50573367523` on commit `8781d1a712a603ca18714c41ab17d6e775d182e1` completed successfully: 34/34 PostgreSQL 17.12 tests passed, zero failed, zero skipped; migration prefix preflight 685/685; custody approval contracts 14/14; dedicated custody migration rehearsal 1/1. This is disposable test evidence, not a production deployment or production schema validation.

No production/staging SQL write, migration application, ACL mutation, policy change, Auth configuration, cron activation, secret change, Render deployment, Didit change, signing, broadcast, balance movement or financial release occurred during this audit.
