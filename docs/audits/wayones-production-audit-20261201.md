# WAYONES Production Audit - 2026-12-01

## Scope

Repository: `tkishanmkm/cleanp2p`
Branch: `main`
Production app: `https://wayones.onrender.com`
Supabase project: `paxonesflow` (`eaiwgfxoiwxepinvcykg`)
Render service: `srv-dc1eip942hec73a581n0`

This audit was performed against the source, live Supabase project, and Render service on 2026-12-01. No production user, trade, wallet, deposit, or withdrawal was created or financially mutated during audit verification. The P2P expiry cron was restored only after confirming the eligible-expired-trade count was zero.

## Changes deployed

Commit `63a485e12efc836878d75df60641b9b2540c2e93` is live on Render deployment `dep-dc7eamajnfac739sosh0`.

- Added a dedicated auth-page logo variant that renders the complete desktop brand lockup centered at mobile and desktop breakpoints. The frame follows the asset's approximately 2.29:1 aspect ratio to avoid compressing the wordmark.
- Increased the responsive home/header logo frame and matched the footer logo dimensions.
- Changed the login/signup mode-switch links to the same blue colors used by Forgot Password, Terms of Service, and Privacy Notice.
- Removed the hCaptcha parenthetical and the Google/Discord challenge explanation from the email-authentication form; hCaptcha remains on email/password authentication only.
- Restricted /buy and /sell filter state to the supported P2P assets: USDT, BTC, ETH, and LTC. URL and saved-filter values are normalized; unsupported legacy values such as BNB/TRX fall back to All Coins.
- Added `tests/auth-branding-layout.test.mjs` for logo layout, link colors, and supported coin filter behavior.

## OAuth signup error diagnosis and repair

The Supabase Auth log at 2026-12-01 15:30:48 UTC recorded `500: Database error saving new user` on the Google OAuth callback. The underlying PostgreSQL error was raised by `enforce_verified_registration_before_auth_user_insert()`: `OAuth registration requires a provider-verified email address.` The trigger ran before Auth had populated `auth.users.email_confirmed_at`, so a valid provider sign-up was rejected by a timestamp-only condition.

Applied Supabase migration `20261201153515_allow_oauth_verified_claim_before_auth_confirmation`:
- OAuth still requires a non-empty email and the trusted `raw_app_meta_data.provider` to be exactly Google or Discord.
- When `email_confirmed_at` is not populated yet, Google must supply `raw_user_meta_data.email_verified=true`, or Discord must supply `raw_user_meta_data.verified=true`.
- False/missing verified claims and blank email remain rejected. The normal confirmed timestamp remains accepted.
- Email/password registration proof, legal consent, global signup gates, and first-login onboarding are unchanged.
- The existing function remains owned by `postgres`, `SECURITY DEFINER`, with an empty `search_path` and its previous grants.

The live function definition and permissions were queried after the migration. Positive/negative claim predicates were checked with read-only SQL cases. No real OAuth account was created in production during this audit, so the final Google/Discord redirect and first-time account creation still need a fresh user-driven end-to-end confirmation.

## Supabase expiry scheduler repair

The previous active-state record for `cancel-expired-p2p-trades-job` was inactive and its command called `auto_cancel_expired_p2p_trades(15)`, a legacy function that mutates the retired `p2p_orders` table.

Applied migration `20261201152333_restore_canonical_p2p_expiry_cron`:
- Repointed the existing postgres-owned cron job to `SELECT public.cancel_expired_p2p_trades();`.
- Activated it at a one-minute interval.
- Added partial index `idx_trades_expiration_unpaid` on `trades(expires_at)` for rows with no paid timestamps.
- Preserved the existing postgres job owner; the migration does not attempt to alter its username.

Before activation, the canonical RPC's eligibility predicate returned zero expired unpaid trades. The first scheduled run after the repair succeeded at 2026-12-01 15:24 UTC. The canonical RPC only expires unpaid, undisputed eligible trades and delegates the refund to `expire_p2p_trade(uuid)`, which locks the trade, verifies escrow, writes an idempotent refund ledger entry, and updates trade status transactionally.

## Verification

- Focused suite after the auth repair: 30 passed, 0 failed, including logo layout, blue auth links, hCaptcha label cleanup, OAuth verified-email trigger, OAuth callback, first-login consent, registration proof, SELL fail-closed contracts, and canonical expiry cron contract.
- `bun run typecheck`: passed (exit 0).
- `bun run lint`: passed (exit 0), with existing non-fatal warnings. Warnings include object-injection heuristics, unsafe-regex heuristics, legacy `<img>` use, React hook dependency notices, and the Next.js `next lint` deprecation.
- `bun run build`: passed (exit 0); Next.js compiled and generated 34/34 static pages.
- `git diff --check`: passed for the complete local change set after the scheduler migration/test files were added.
- Full `bun run test:all` financial/integration testing was not run against the live production database. Its integration gate requires a separate disposable Supabase database and explicit test-only mutation opt-in. Run those tests only in that isolated project.

The scheduler and OAuth guard migrations are checked in as `20261201152333_restore_canonical_p2p_expiry_cron.sql` and `20261201153515_allow_oauth_verified_claim_before_auth_confirmation.sql`, matching the Supabase migration history. Some older source-contract tests refer to migration filenames or RPC/API signatures that have since been replaced. They were not made to pass by weakening current authorization or financial controls.

## Live Render checks

- The `wayones` service is on branch `main`, auto-deploy enabled, free plan, and uses `bun run start` (Next.js web process).
- Commit `63a485e` deployed successfully.
- After deployment `63a485e`, live `/`, `/login`, `/signup`, and desktop/mobile logo assets all returned HTTP 200.
- After deployment `63a485e`, `/api/health` returned HTTP 200 (`status=ok`).
- After deployment `63a485e`, `/api/ready` returned HTTP 503 (`status=not_ready`). This is a readiness blocker, not a liveness failure.
- No app error/fatal logs or HTTP 5xx request entries were found in the checked window after the previous deployment. Historical logs from Nov 28-30 contained missing `SUPABASE_SERVICE_ROLE_KEY` messages; validate current configuration through protected diagnostics.

### Worker deployment gap

The Render `wayones` service starts `bun run start`, which runs `next start`; the workspace did not show a separate standalone worker service. `src/worker.ts` is a separate daemon and every feature flag in `src/jobs/worker-config.ts` defaults OFF. The active Supabase `wallet-cron-runner` is restricted to read-only reconciliation; the active `market-price-runner` updates reference prices. Neither performs chain deposit ingestion, deposit confirmation/crediting, sweeping, or withdrawal dispatch.

The canonical P2P expiry job is now handled independently by Supabase pg_cron. Do not assume automated deposit ingestion, confirmation, or sweeping are working until a continuously available approved worker path (or reviewed Edge Function equivalent) is deployed, explicitly configured, and monitored.

## Runtime configuration checked by readiness

The source readiness check requires:

- `NEXT_PUBLIC_SUPABASE_URL` or `SUPABASE_URL` (HTTPS URL)
- `NEXT_PUBLIC_SUPABASE_ANON_KEY` or `SUPABASE_ANON_KEY` (valid public anon key)
- `SUPABASE_SERVICE_ROLE_KEY` (valid private service-role key, distinct from the anon key)
- In production, `PUBLIC_XPUB_DERIVATION_ENABLED=true`
- In production, valid public account-level `EVM_XPUB`, `BTC_XPUB`, `TRON_XPUB`, and `LTC_XPUB`

The public readiness endpoint deliberately reports only `ready/not_ready`. The protected full-admin diagnostics endpoint returned 401 without an authenticated full-admin session, so this audit could not establish which exact variable is missing or invalid. Set verified values in the Render Environment page; never use placeholders or paste secrets into chat.

The xpub readiness validator checks format/depth, not whether the values derive from the approved root and paths. Retain independent offline evidence for the wallet-root and derivation-path ceremony.

## Supabase findings

- Project status: active/healthy; PostgreSQL 17.6.1.
- Automated Supabase Advisor check: no critical findings.
- Reviewed 8 authenticated-callable SECURITY DEFINER function warnings. The inspected functions use a constrained search path and authenticated identity/caller guards.
- Reviewed 14 overlapping read-policy warnings. The inspected policies are owner/participant reads, public active marketplace reads, or admin reads guarded by `is_admin()`; no broader predicate was identified in those rows.
- Live project contained 0 Auth users, 0 profiles, 0 wallet assets, 0 trades, 0 ads, and 0 ledger entries at the time of the audit. There is no populated-user production end-to-end test evidence yet.
- App-level signup gates were `prevent_new_signups=false`, `emergency_mode=false`, and `maintenance_mode=false`. Separately, the Supabase Auth Dashboard's "Allow new users to sign up" setting and Google/Discord provider enablement/credentials still need human dashboard verification.
- Supported P2P market assets are USDT, BTC, ETH, and LTC. These supported asset quotes were fresh when checked (including INR). Some unsupported legacy symbols in the USD feed were stale; the source patch now excludes BNB/TRX from P2P filters.

## Explicit launch blockers / safety holds

1. **Readiness is still 503.** Resolve the actual missing/invalid Render runtime configuration through protected admin diagnostics and the Render Environment page. Re-check `/api/ready` after correcting configuration.
2. **Deposit/confirmation/sweep worker deployment is unverified.** Deploy a continuously available approved worker path (or a reviewed Edge Function equivalent), configure feature flags with explicit financial approvals, and verify it with isolated test chains before enabling deposit crediting or sweeping.
3. **Withdrawals remain disabled.** Live `system_settings.prevent_withdrawals=true`. Leave this enabled until key custody, network funding, fee configuration, broadcast/confirmation workers, reconciliation, and isolated withdrawal tests are signed off.
4. **SELL advertisements remain disabled.** Live `sell_ad_inventory_enabled=false`. Private inventory reservation tables and an atomic SELL-ad creation RPC exist, but the canonical escrow initiation and cancellation/expiry/dispute/release/consumption inventory lifecycle remains gated. Do not enable this setting until the complete inventory-conservation lifecycle is implemented and tested end to end.
5. **Supabase Auth dashboard settings require verification.** Confirm new signups are allowed and Google/Discord providers are enabled with the correct callback URLs and credentials.
6. **Isolated integration testing is outstanding.** Run financial, blockchain, escrow, deposit, withdrawal, reconciliation, and worker integration suites in a disposable non-production Supabase project with test-only credentials. Do not use the production project for mutating tests.
7. **Wallet public-xpub ceremony is outstanding evidence.** Format validation is not a substitute for an offline derivation-root and path ownership check.

## Release decision

**Not certified for a real-money production launch yet.** The web app is live and source/build checks pass; the logo, auth link styling, marketplace coin filtering, and P2P expiry schedule have been fixed. However, `/api/ready` remains 503, automated deposit/confirmation/sweep worker deployment is unverified, withdrawals are intentionally blocked, SELL inventory lifecycle is incomplete and disabled, Auth Dashboard settings are unverified, and isolated financial integration tests remain outstanding. Keep the existing fail-closed controls until these blockers are resolved and independently re-verified.
