# WAYONES Production Audit â€” 2026-12-01

## Scope

Repository: `tkishanmkm/cleanp2p`
Branch: `main`
Production app: `https://wayones.onrender.com`
Supabase project: `paxonesflow` (`eaiwgfxoiwxepinvcykg`)
Render service: `srv-dc1eip942hec73a581n0`

This audit was performed against the current working tree and the live Supabase/Render configuration on 2026-12-01. No production wallet, trade, withdrawal, or user-creation mutation was performed.

## Changes prepared in this audit

- Added a dedicated auth-page logo variant that renders the complete desktop brand lockup centered at mobile and desktop breakpoints. The frame uses the logo's approximately 2.29:1 aspect ratio to avoid cropping or compressing the visible brand.
- Increased the responsive header/home logo frame so the wordmark is no longer constrained by the old short header-height box. Matched the footer logo to the responsive dimensions.
- Changed the login/signup mode-switch links to the app's purple primary theme color and added a visible keyboard focus treatment.
- Restricted /buy and /sell filter state to the four supported P2P assets (USDT, BTC, ETH, LTC). URL and saved-filter values are normalized; unsupported legacy values such as BNB/TRX fall back to All Coins.
- Added `tests/auth-branding-layout.test.mjs` to cover home/auth/footer logo sizing, auth link color, and supported marketplace filter normalization.

No real-money controls were relaxed. The withdrawal and SELL inventory safety gates remain closed.

## Source verification

- Focused test set: **25 passed, 0 failed**. Includes branding, OAuth behavior, first-login consent, callback redirect, registration proof, and SELL inventory fail-closed contracts.
- `bun run typecheck`: passed (exit 0).
- `bun run lint`: passed (exit 0); existing lint warnings remain, including object-injection heuristic warnings, unsafe-regex warnings, legacy `<img>` usage, React hook dependency warnings, and the Next.js `next lint` deprecation notice.
- `bun run build`: passed (exit 0); Next.js compiled and generated **34/34** static pages. The project still emits the aforementioned non-fatal lint warnings.
- `git diff --check`: passed.
- The full `bun run test:all` financial/integration suite was not allowed to mutate the live production Supabase project. Its integration gate requires a separate disposable test Supabase database and explicit test-only mutation opt-in. It must be run against that isolated test project before a full production release sign-off.

Some older source-contract tests refer to migration filenames or RPC/API signatures that have since been replaced. They were not made to pass by weakening current authorization or financial controls.

## Live service checks

- Render service is configured for `main`, auto-deploy enabled, free plan.
- Latest observed application deployment before this UI patch was live and healthy.
- Live `/`, `/login`, `/signup`, desktop/mobile logo assets returned HTTP 200 during smoke checks.
- `/api/health`: HTTP 200 (`status=ok`).
- `/api/ready`: HTTP **503** (`status=not_ready`). This is a production-readiness blocker, not a liveness failure.
- No app error/fatal logs or HTTP 5xx request entries were found in the checked window after the previous live deployment. Historical service logs from Nov 28â€“30 included missing `SUPABASE_SERVICE_ROLE_KEY` messages; verify runtime configuration using the protected admin diagnostics after the new deploy.
- The public readiness endpoint deliberately reports only `ready/not_ready`. The protected full-admin diagnostics endpoint returned 401 without an authenticated full-admin session, so this audit could not establish which exact environment variable is missing or invalid.

### Runtime configuration checked by readiness

The source readiness check requires:

- `NEXT_PUBLIC_SUPABASE_URL` or `SUPABASE_URL` (HTTPS URL)
- `NEXT_PUBLIC_SUPABASE_ANON_KEY` or `SUPABASE_ANON_KEY` (valid public anon key)
- `SUPABASE_SERVICE_ROLE_KEY` (valid private service-role key, distinct from the anon key)
- In production, `PUBLIC_XPUB_DERIVATION_ENABLED=true`
- In production, valid public account-level `EVM_XPUB`, `BTC_XPUB`, `TRON_XPUB`, and `LTC_XPUB`

Set these in the Render Environment page using the real values from the correct providers/approved wallet derivation ceremony. Never use placeholder keys or fabricated xpubs. Keep private service-role credentials server-side only. Do not paste secrets into chat or commit them.

The xpub readiness validator verifies format/depth only; it does not prove that the xpubs came from the approved root and derivation paths. That proof needs a separate offline wallet-key ceremony and should be retained as operational evidence.

## Supabase production findings

- Supabase project status: active/healthy; PostgreSQL 17.6.1.
- Automated Supabase Advisor check: no critical findings.
- Reviewed 8 authenticated-callable SECURITY DEFINER function warnings. The inspected functions use a constrained search path and authenticated identity / caller guards; these warnings were not treated as proof of an exploitable issue.
- Reviewed 14 overlapping read-policy warnings. The inspected policy combinations were owner/participant reads, public active marketplace reads, or admin reads guarded by `is_admin()`; no broader predicate was identified in these rows.
- Live project currently contains 0 Auth users, 0 profiles, 0 wallet assets, 0 trades, 0 ads, and 0 ledger entries. Consequently there is no populated-user production end-to-end test evidence yet.
- The app-level signup gate is currently `prevent_new_signups=false`, `emergency_mode=false`, and `maintenance_mode=false`. Separately, the Supabase Auth Dashboard's â€œAllow new users to sign upâ€ setting and Google/Discord provider enablement/credentials still need a human dashboard verification; they cannot be certified from the available project API checks in this audit.
- Supported P2P market assets are USDT, BTC, ETH, and LTC. These supported asset quotes were fresh when checked (including INR); some legacy unsupported symbols in the USD feed were stale and are excluded from P2P filter selections by this patch.

## Explicit launch blockers / safety holds

1. **Readiness is still 503.** Resolve the actual missing/invalid Render runtime configuration through the protected admin diagnostics and the Render Environment page. Re-check `/api/ready` after correcting configuration.
2. **Withdrawals remain disabled.** Live `system_settings.prevent_withdrawals=true`. Leave this enabled until key custody, network funding, fee configuration, broadcast/confirmation workers, reconciliation and full isolated withdrawal integration tests are signed off.
3. **SELL advertisements remain disabled.** Live `sell_ad_inventory_enabled=false`. Private inventory reservation tables and an atomic SELL-ad creation RPC exist, but the canonical escrow initiation RPC and cancellation/expiry/dispute/release/consumption lifecycle remain gated. Do not enable this setting until the complete inventory-conservation lifecycle is implemented and tested end to end. SELL creation, activation, editing and initiation should continue to fail closed.
4. **Supabase Auth dashboard settings require verification.** Confirm new signups are allowed and Google/Discord providers are enabled with correct callback URLs and secrets.
5. **Isolated integration testing is outstanding.** Run the financial, blockchain, escrow, deposit, withdrawal, reconciliation and worker integration suites using a disposable non-production Supabase project and test-only credentials. Do not use the production project for mutating tests.
6. **Wallet public-xpub ceremony is outstanding evidence.** Format validation is not a substitute for an offline derivation-root and path ownership check.

## Release decision

**Not certified for a real-money production launch yet.** The web app is live and its build/source checks pass, and this patch improves brand layout and prevents unsupported legacy coin filters. However, `/api/ready` is 503, withdrawals are intentionally blocked, SELL-ad inventory lifecycle is incomplete and disabled, provider dashboard settings are unverified, and no isolated financial integration test run has been recorded. Keep the existing fail-closed controls in place until the blockers above are resolved and independently re-verified.
