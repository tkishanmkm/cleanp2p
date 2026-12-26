# WAYONES perimeter, load, and API abuse security audit — 16 December 2026

Repository: tkishanmkm/cleanp2p  
Branch: wayones/production-hardening-20261215  
Scope: source hardening, live Render perimeter/telemetry, and read-only Supabase checks. No secrets or customer-fund operations were used.

## Executive result

This is a strengthened local release candidate, **not a production launch approval**. A high-severity Next.js security release was identified and patched locally; an unauthenticated/unbounded P2P assistant endpoint was corrected; 31 additional API handlers now use streamed 16 KiB JSON limits; two raw-text handlers now use streamed 4 KiB / 2 KiB limits; and the public site perimeter was reviewed. No code was deployed in this audit.

## Confirmed vulnerabilities and source fixes

1. **Next.js security release (high and medium advisories).** The branch used Next.js 15.5.29. The Next.js 15.5.31 maintenance release published 15 December 2026 contains the fixes for the December security advisories. Updated exact pins for next and eslint-config-next to 15.5.31 and synchronized Bun/npm lockfiles. Package tests assert both locked packages are 15.5.31. This patch is not live until the release is deployed.
2. **Unauthenticated and unbounded P2P assistant.** /api/p2p/assistant previously accepted unauthenticated JSON. It now authenticates the caller before reading the body, caps the streamed body at 8 KiB, allowlists accepted fields/enums, validates text and amount bounds, and returns generic errors without leaking internal exception text.
3. **Prototype inherited payment-method lookup.** resolvePaymentMethod previously read PAYMENT_METHODS[methodName] without an own-property check. It now uses Object.hasOwn, preventing names such as constructor or toString from resolving inherited Object properties.
4. **Unbounded legacy request JSON reads.** Replaced direct req.json() / request.json() calls in 31 legacy API routes with the shared streamed readBoundedJsonObject helper using a 16 KiB cap. These include administrative controls, P2P/trade endpoints, user-profile endpoints, notifications, worker dispatch, and wallet provisioning/deposit-address endpoints. Existing authorization and source-controlled financial gates remain ahead of privileged actions. The moderator-trade handler now explicitly validates its action and text fields as strings/enums.
5. **Unbounded raw text reads.** The administrator-alert route now uses a 4 KiB streamed body cap. Device-session management now authenticates its bearer token before reading the body and uses a 2 KiB streamed cap.
6. **Framework fingerprinting and response headers.** The release config sets poweredByHeader false and adds X-Permitted-Cross-Domain-Policies: none. Existing HSTS, X-Frame-Options, nosniff, referrer and permissions policies remain. These code-level header changes are not live yet.

A repository scan after these changes found no direct await req.json(), request.json(), req.text(), arrayBuffer() or blob() reads in API route files. Multipart uploads retain their dedicated streaming/file-size checks.

## Test and dependency findings

- Next.js exact installed version: 15.5.31.
- Production dependency audit: 0 vulnerabilities (npm audit --omit=dev --audit-level=moderate).
- Full dependency audit: no high or critical findings; 5 moderate findings remain in development-only ESLint 8 dependency chain (glob via rimraf, flat-cache, and file-entry-cache). npm reports that the available automatic fix would require a breaking ESLint 10 upgrade. No npm audit fix --force was run.
- TypeScript, worker bundle, optimized Next build, regression tests, and Playwright are recorded separately below after the final rerun.
- No source-level lint warnings were waived. Existing advisory warnings include object-injection heuristics, unsafe-regex heuristics, React Hook dependency warnings, and raw img optimization notices; these are not all confirmed vulnerabilities, but should be prioritized for manual review.

## Live public perimeter observations

Live public HEAD/GET probes against https://wayones.onrender.com found:

- Render/Cloudflare edge response (Server: cloudflare). Render's platform documentation says distributed DDoS protection is enabled for hosted applications automatically.
- TLS/HTTPS behavior and HSTS: max-age=31536000; includeSubDomains.
- X-Frame-Options: DENY, X-Content-Type-Options: nosniff, Referrer-Policy: strict-origin-when-cross-origin, and a restrictive Permissions-Policy were present.
- /.env and /.git/HEAD returned 404; /robots.txt was available; /.well-known/security.txt returned 404.
- The currently deployed old commit still emits X-Powered-By: Next.js; the branch patch turns this off on the next deploy.
- No global Content-Security-Policy was observed. A strict CSP was not blindly added because the app uses external identity, captcha, storage, payment/media and OAuth integrations; a correct policy needs CSP report collection and compatibility tests first.

## Render capacity and load-balancing assessment

Current service: wayones, Singapore region, Free plan, Node web service, one instance, auto-deploy from main. No Render HTTP health-check path is configured.

24-hour Render metrics (15 Dec 05:30 UTC to 16 Dec 05:30 UTC, 30-minute sampling):

- CPU: 49 samples, 0.000095–0.000414 CPU against 0.15 CPU limit.
- Memory: 49 samples, 340.4–351.2 MB against 536.9 MB (512 MiB) limit; approximately 63.7–65.4% of the reported limit.
- Render returned empty HTTP request-count, latency, and instance-count series. The request-log query for the last sampled hour was empty. Therefore peak RPS, p95 latency under real traffic, and concurrent connection capacity could not be certified from telemetry.
- The recent event list included five failed deploy/build attempts on 12 December with non-zero build exit status, followed by successful deployments. No server-failure or server-restart events were returned in that event query.

**Load-balancer conclusion:** Render's load balancer distributes requests across running instances, but the current Free plan is limited to one instance and does not provide multi-instance scaling. Therefore WAYONES currently has no redundant app instance and no horizontal load distribution. The observed memory usage leaves about 35% headroom in the sampled period, but this does not demonstrate spike capacity. The platform is not sized or monitored for a commercial launch.

A paid Render compute plan and at least two instances, plus load testing and alerting, are required for redundancy. No upgrade, additional instance, or billing change was made.

## Rate-limit and WAF assessment

Existing controls found include durable, database-backed user/admin 2FA attempt limits across instances; registration/OAuth proof throttles; per-trade chat message caps; trade-report checks; signed worker endpoints; upload size checks; and Supabase Auth's own IP/token rate limits. These are feature-specific controls, not a global application API rate limiter.

No shared per-IP application-wide token bucket was found. Render's automatic DDoS protection is not equivalent to user-configurable route-specific WAF rules or a global per-route rate limiter. A process-local in-memory throttle was intentionally not added because restarts reset it and adding replicas would split the counter. A production-grade shared limiter requires a shared durable store/edge WAF policy and load tests; the current platform has no configured user-owned WAF rule set in the inspected service settings.

## Supabase perimeter notes

- Production project remains on the existing Free plan. Supabase Auth built-in rate limits apply to Auth endpoints, but do not rate-limit every custom Next.js API route.
- Supabase database network restrictions apply to direct Postgres and pooler connections, not the HTTPS APIs (Auth, PostgREST, Storage) used by the web service. The Render service's stable outbound IP allowlist was not established, so no database network restriction was changed.
- No service secrets or signing material were read. No production schema or financial rows were modified.

## Financial release interlocks left closed

- Render deployment flags were saved with deploy:false: withdrawals, UTXO withdrawals, standalone worker, xpub provisioning, address provisioning, Didit KYC, deposit ingestion/confirmation/credit, sweep broadcast, withdrawal broadcast/settlement, P2P expiry/settlement and hot-wallet monitoring remain false (Didit disable remains true).
- Live Supabase still reports withdrawals disabled, global kill switch active, UTXO withdrawals disabled; Cron dispatch jobs for sweeper, withdrawal and deposit confirmation remain inactive.
- Production has no wallet registry records, active owned deposit addresses or hot-wallet config. Key/address attestation alone does not release the production custody gate.
- Production non-exportable signing and on-chain sanctions/exposure screening are not integrated. Keep all customer-fund movements disabled.

## Deployment disposition and outstanding launch gates

No Git push, merge, Render deploy, plan change, Supabase migration, financial write, chain transaction, or provider credential read occurred. The current Render deployment remains the older main commit. All code changes in this report are branch-local until carefully reviewed, committed, merged, and deployed.

Remaining gates: a shared global WAF/rate-limiter, at least two paid app instances with health checks, production metrics/alerts and traffic load tests, CSP report-and-enforce policy, review of outstanding security linter warnings, live non-exportable signer, chain screening, approved Didit workflow and webhook verification, schema-matched financial E2E testing, production wallet registry/network configuration, Auth/MFA plan settings, backups/PITR, and incident/key-recovery operations. These are not environment-variable-only tasks.

## Supabase security/performance advisor review ? 16 December 2026, 06:16 UTC

The live Supabase health advisor returned no findings. The security advisor returned three warning categories:

- **10 authenticated-callable SECURITY DEFINER functions.** Each current definition was rechecked in production. All ten are owned by postgres, pin search_path to an empty string, deny anon, and do not use dynamic SQL. The reviewed functions bind the affected caller to auth.uid() or use the active-admin identity helper; trade/ad/identity helpers check account or participant state. The service-only worker-facing paths were not broadly opened. These are still SECURITY DEFINER functions exposed to authenticated calls, so keep their source/ACL review in release governance; indiscriminately revoking grants would break intended user operations.
- **Leaked-password protection disabled.** Supabase Auth still reports this warning. It is a provider/plan setting and is not repaired by the application patch.
- **Insufficient MFA options.** Auth reports too few enabled factors. Review the eligible MFA factors and enable the supported options in the Auth dashboard before launch.

The performance advisor returned **108 unused-index notices** and **14 multiple-permissive-policy notices**. The 14 policies were read directly from pg_policies. The overlapping SELECT policies implement separate intended branches: own-row reads, active public ad reads, admin reads via is_admin()/active-admin identity, and service_role-only operational access. For owner-ledger, deposits, withdrawals and wallet data, own-row predicates bind to auth.uid(); public ad reads require active/not-deleted status; service-only ALL policies compare auth.role() with service_role. No policy was altered because collapsing these policies without query/result parity tests could widen or remove access. Unused-index notices are not proof an index is unnecessary, particularly while wallet and settlement data is empty; no index was dropped.

## Final validation on the patched branch source

- Next.js and matching eslint-config-next exact version: **15.5.31**.
- TypeScript: PASS.
- Worker bundle: PASS, approximately **482.3 KB**.
- Optimized Next.js build: PASS, **31/31** static pages generated; API routes and build traces completed.
- Frozen Bun lockfile: PASS.
- Production dependency audit: **0 vulnerabilities**.
- Full dependency audit: **0 high/critical**; five moderate findings remain in the dev-only ESLint 8/glob/rimraf dependency chain. The automatic forced fix proposes a breaking ESLint 10 upgrade and was not applied.
- Security regression suite: **25/25**.
- Streamed bounded-JSON helper tests: **5/5**.
- Consolidated production-hardening suites: **51/51** (19 custody/worker, 11 AML/confirmation, 3 funds-release, 18 financial-entrypoint contracts).
- Additional financial entrypoint/release-gate regression suite: **25/25**.
- Playwright browser E2E on this exact patched source: **15/15** in 3m 25s, using local mocked Supabase/API responses. The run logged expected unavailable local service-role/platform-control warnings and Windows drive-root watcher EINVAL notices; it did not connect to production or perform financial settlement.
- Direct API body-read scan: **zero** unbounded direct req/request json, text, arrayBuffer, or blob reads remain in src/app/api routes.
- PostgreSQL 17 custody Vault migration rehearsal: PASS using a disposable local cluster. Five other hardened-migration rehearsals were skipped by their own guard because the current Windows identity has enabled local Administrator membership. Do not disable the guard to force a pass.

## Exact live release state after this audit

Production Supabase still reports withdrawals disabled, UTXO withdrawals disabled and global kill switch active. Cron dispatch for deposit sweeper, withdrawals and deposit confirmations remains inactive. Production wallet registry, owned deposit-address registry and hot-wallet configuration are still all empty. The Render production service still runs the previous main deployment; the patched source is local to the release worktree and is not live. Render fail-closed env values were re-saved with deploy=false; no deployment was triggered.

The current local release worktree remains 22 commits ahead of origin/main, with 120 tracked modified files and 24 untracked files at the final inventory (some changes predate this pass). It was not staged, reset, committed, pushed, merged or deployed. No temporary server-only test shim remains.

## Additional live platform-control discrepancy

A final read-only production settings query found these platform-wide values on the currently deployed application:

- prevent_withdrawals = true
- prevent_transfers = false
- prevent_new_trades = false
- emergency_mode = false

The separate withdrawal governance row remains disabled and the global withdrawal kill switch remains active. However, the older deployed main source does not contain the release-branch source-controlled funds interlocks for internal wallet transfers and P2P escrow/new trade creation. With prevent_transfers and prevent_new_trades currently false, those settings alone do **not** globally suspend internal transfer or new-trade actions on the old deployed code. Treat customer internal transfers and P2P trade/escrow actions as not approved for live customer use until the safer release is deployed and the operational pause controls are confirmed through the authenticated administrator control plane. I did not bypass that control plane or impersonate an administrator through direct SQL.

## GitHub workflow and branch governance

The repository Quality and security checks workflow is enabled but only has a workflow_dispatch trigger; push, pull_request and schedule triggers were intentionally removed, so changes are not automatically tested by GitHub Actions. GitHub's private-repository ruleset endpoint reports an upgrade restriction on the current plan, and the connected integration cannot read the branch-protection endpoint. I therefore cannot certify that main is protected against unreviewed pushes. The release branch remains local/dirty and the open PR head does not include this final perimeter hardening.
