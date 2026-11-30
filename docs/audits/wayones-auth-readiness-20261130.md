# WAYONES Auth readiness — 2026-11-30

Project: `tkishanmkm/cleanp2p`
Supabase project: `eaiwgfxoiwxepinvcykg`
Canonical application origin in the current URL helper: https://wayones.com

## Production migrations applied

- `20261130095232_auth_verified_registration_proof_guard`
- `20261130102415_auth_first_login_legal_consent_oauth_permit`
- `20261130104029_auth_gate_sensitive_rpc_until_first_login_setup`
- 20261130104451_auth_require_hashed_security_answer_first_login
- 20261130104954_auth_prevent_first_login_completion_replay
- 20261130105244_auth_grant_own_legal_acceptance_metadata_read

## Auth controls implemented

- Email registration continues to require server-validated adult legal name and DOB plus a short-lived, one-use registration proof. The proof is consumed atomically in the Auth user insert transaction.
- Google/Discord first-time registration now has a separate server-side hCaptcha verification flow. A short-lived email-hash permit is issued only by a service-role RPC and consumed by the Auth insert trigger. Provider email must be confirmed. Other unknown providers are rejected.
- OAuth callback `next` values remain restricted to same-origin relative paths. First-time Google/Discord users are routed to `/onboarding` after callback.
- Email signup explicitly requires agreement to both current legal documents before registration proof issuance. The onboarding page also requires a fresh explicit checkbox for all first-time accounts, including OAuth users.
- Onboarding completion requires name, valid 18+ date of birth, a security question, a hashed security answer, and both legal acceptance booleans. Server validation does not trust the client alone.
- The completion RPC updates profile identity/security fields and records both legal document versions, provider and timestamp atomically. It rejects replay after current setup has completed; duplicate legal-audit keys do not rewrite the original acceptance record. Current document version is `2026-09-09`, matching the Terms and Privacy Notice last-updated date.
- RLS-backed append-only legal acceptance audit rows are recorded in `public.user_legal_acceptances`. Client roles cannot insert or update them directly.
- Profile legal/onboarding state is server-managed. A profile trigger blocks direct client edits to legal acceptance timestamps/versions and onboarding completion.
- Application middleware redirects incomplete accounts to `/onboarding` and returns `ONBOARDING_REQUIRED` for protected APIs. It excludes onboarding and necessary Auth/2FA/recovery routes.
- The database also gates direct PostgREST calls to `create_buy_ad_atomic`, `initiate_trade_with_escrow`, `raise_trade_dispute`, and `record_ad_offline_open_attempt`. Each calls a private first-login readiness helper. The helper requires DOB, question, a valid-length security-answer hash and both current legal acceptances.
- Deposit-address provisioning is deferred for ordinary sessions until onboarding completes. The onboarding forms invoke idempotent provisioning after the atomic completion RPC. Trusted internal signup provisioning remains possible with its server-only secret.
- Existing restrictions, email recovery checks, account-state checks, and signed user/admin 2FA paths were preserved.

## Database verification

- Auth trigger is attached to `auth.users` as `BEFORE INSERT`, uses SECURITY DEFINER with empty `search_path`, and has no direct execute grant to client roles.
- Profile legal-acceptance trigger is SECURITY INVOKER with empty `search_path`.
- OAuth permit table has RLS enabled and no direct SELECT privilege for `anon`, `authenticated`, or `service_role`.
- `issue_oauth_registration_permit` and `complete_first_login_profile` are service-role-only, postgres-owned SECURITY DEFINER functions with empty `search_path`.
- `is_first_login_ready` has no direct execute grant to `anon`, `authenticated`, or `service_role`. The four RPC guards retain SECURITY DEFINER and empty `search_path`.
- Production counts at verification: `auth.users=0`, `profiles=0`, `user_legal_acceptances=0`, active OAuth permits `=0`. No production test users, wallet records, or legal acceptances were created.
- The Security Advisor still reports seven older authenticated SECURITY DEFINER RPC warnings. The new helper and consent RPCs are not among those warnings. The remaining older warnings need their own caller/grant review.

## Local validation

- Auth and security regression tests: **23 passed, 0 failed** across 8 files including exact hCaptcha hostname matching and onboarding replay protections.
- TypeScript check: passed.
- `git diff --check`: passed; only Git's existing LF/CRLF working-copy warnings were emitted.
- No commit, push or deployment was performed.

## Operator / deployment prerequisites

The operator reports that Google OAuth and hCaptcha have been configured. The Google Supabase callback is still:
`https://eaiwgfxoiwxepinvcykg.supabase.co/auth/v1/callback`

The application runtime must also have these variables configured (without exposing their values):
- `NEXT_PUBLIC_HCAPTCHA_SITE_KEY`
- `HCAPTCHA_SECRET_KEY`
- `SUPABASE_AUTH_CAPTCHA_ENABLED=true`

The new OAuth authorizer manually verifies hCaptcha server-side and requires its returned hostname to exactly match the request hostname. Supabase Auth CAPTCHA also protects email signup/password login/recovery. The Dashboard settings and application runtime variables are separate configuration surfaces; the runtime values were not verified from the Render dashboard in this session.

## Acceptance status

**Database enforcement: applied and checked.**
**Auth and first-login consent code: implemented locally and regression-tested.**
**Google/hCaptcha provider setup: reported configured by operator, not independently inspected.**
**Production acceptance: not yet proven.** The source changes have not been pushed/deployed, and no real signup/login/recovery flow was executed because that would create production user/profile/wallet rows. Once the code is deployed and runtime variables are confirmed, use a controlled test account to verify email signup/confirmation, Google first-time signup, existing Google login, password login, 2FA, and password recovery.

Do not mark Auth fully production-accepted until those live checks pass.
