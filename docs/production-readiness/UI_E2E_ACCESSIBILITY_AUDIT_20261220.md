# UI, responsive and accessibility regression report — 2026-12-20

## Result

Candidate: `b97f239b2e3599e677956508b2e7e9c26bc73987` (isolated candidate branch; not deployed).

`npm run test:e2e`: **23 passed, 0 failed**, 1 Playwright worker, exit code 0, 487.28 seconds.

## Coverage verified

- Login page Axe WCAG 2.1 A/AA check.
- Public-route response/no-500 smoke checks and login/signup auth gate presence.
- Protected API fail-closed response when unauthenticated.
- Authenticated customer routes using mocked local Supabase/API contracts; wallet, marketplace, settings and trades filters/layout.
- Non-admin authenticated user's inability to access admin dashboard or privileged admin APIs.
- Public utility and admin login route responsive layout and WCAG 2.1 AA Axe checks.
- Authenticated customer core pages Axe WCAG 2.1 A/AA checks.
- Locale switch/persistence for Hindi, French, Spanish and Arabic RTL.
- Signup field validation and mocked wallet/transfer/trade/ad UI workflows.
- Privacy, Terms and FAQ visible text/content layout at 320, 375, 768, 1024, 1440 and 1920 pixels.
- P2P scam guide pages at desktop and 320px mobile; Arabic RTL and Hindi rendering without overflow.
- Public home/login smoke checks.
- Six public/legal routes (`/`, `/login`, `/signup`, `/privacy`, `/terms`, `/faq`) at 10 viewports: 320x640, 360x800, 375x812, 390x844, 430x932, 768x1024, 1024x768, 1280x800, 1440x900 and 1920x1080.
- Signup, privacy and terms with no Axe WCAG 2.1 A/AA violations.

## Test environment limitation

Playwright uses the local Next.js dev server and sets `NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321` with a test-only anon key. The local Supabase test service was not provisioned with a service-role key. During some route renders the dev server logged fail-closed errors for emergency-control state, distributed rate-limit state, privileged platform-fee reads, balance/history reads and P2P safety status. These were local fixture/environment warnings; they were not production calls. The browser tests nevertheless passed because their relevant UI and authenticated workflow tests use explicit mocked API/Supabase contracts.

This run verifies browser UI/layout/accessibility under the local test harness. It does NOT verify a production Auth sign-in, real balances, live P2P settlement, live KYC, real deposits or withdrawals, or financial operations.

## Existing quality-gate context

- Next.js production build on candidate `b97f239b`: PASS, exit 0; compiled, lint/type validation ran, 31/31 static pages generated, route output/traces completed.
- Standalone `npm run lint`: completed without errors; existing warning backlog remains, including object-injection heuristic warnings, hook dependency warnings, `<img>` optimization warnings, `next lint` deprecation, and unsafe-regex heuristic at `src/lib/security/decimal-currency.ts:26`.
- TypeScript: PASS.
- Didit decision and mocked signed webhook runtime tests: 21/21 pass; Didit route/static persistence/security contracts: 24/24 pass.
- Hosted Rust signer quality run 134 on candidate PR head `b97f239b`: formatting, Rust tests, and Clippy `-D warnings` all passed.
- Hosted disposable PostgreSQL 17 run 30 on prior migration/custody candidate `4be2cf9`: 34/34 pass, 0 failed, 0 skipped; 685 migration-prefix preflight; custody approval 14/14; dedicated custody migration rehearsal 1/1. Subsequent commits through `b97f239b` changed Didit/UI test/docs paths only and did not change migration or custody test inputs.

## Production boundary

No production deployments, database writes/migrations, secrets, Auth settings, cron jobs, Didit published workflow/webhook, signing, broadcasting, customer-fund operations or release-control changes were performed. Mainnet remains NOT READY. Keep deposits, withdrawals, sweeps, signing and broadcast disabled.

## Candidate e98d3eeb verification addendum — 2026-12-20

Exact candidate: e98d3eebff2bf6763dc5357cd9b448a53416bc93 (branch wayones/full-app-production-closure-reconciled-20261220; same SHA on PR #113 head).

- npm run test:e2e: **23 passed, 0 failed**, exit code 0, 409.48 seconds (6.8 minutes). The run completed against the local Next.js development server using placeholder local Supabase configuration and mocked authenticated API/Supabase contracts.
- Rechecked public routes, auth gates, signup validation, authenticated wallet/marketplace/settings/trade interfaces, admin boundary, P2P safety guides, legal content, locales, accessibility and responsive layouts. The 10 viewport matrix covers 320, 360, 375, 390, 430, 768, 1024, 1280, 1440 and 1920 px. The Axe WCAG 2.1 A/AA runs reported zero violations in the tested page groups.
- Local fixture logs continue to show fail-closed service warnings for missing test-only SUPABASE_SERVICE_ROLE_KEY, unavailable emergency-control/rate-limit/balance/fee/P2P-safety reads, and disabled deposit-address provisioning. These are not production probes and the mocked browser tests do not establish live Auth or transaction correctness.
- The financial decimal parser flagged by the earlier unsafe-regex heuristic has been replaced with a bounded linear parser; targeted ESLint on the parser and test now reports zero warnings/errors. The parser tests pass 4/4, including exponent and malformed-input cases.
- The migration crosswalk refresh adds scripts/rebuild-migration-crosswalk.mjs plus 4/4 tests; this is an audit/report tool, not a migration executor.

The E2E suite remains **local mocked UI evidence**, not verification of production customer balances, live KYC, deposits, withdrawal settlement, or on-chain transactions.
