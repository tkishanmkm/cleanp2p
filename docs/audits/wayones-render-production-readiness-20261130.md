# WAYONES Render production-readiness check - 2026-11-30

## Target resource and workspace

- Render workspace: My Workspace (tea-d6ueupffte5s738buu20).
- Target service: wayones (srv-dc1eip942hec73a581n0).
- Source: https://github.com/tkishanmkm/cleanp2p, branch main.
- Service type: web service; plan: Free; region: Singapore; one instance.
- Auto deploy: enabled on commit.
- Build command: bun install --frozen-lockfile && bun run build.
- Start command: bun run start (next start -H 0.0.0.0).
- Health-check path: not configured.
- Latest live deploy: dep-dc5amvso3iic73d7qka0, commit 2e58902bbf10343c8767807b76c88974276bedc7, created 2026-11-28 10:22:55Z, reached live 2026-11-28 10:28:12Z.
- No later deploy was present in the five-deploy view. The local main branch is still at that commit and has 382 uncommitted/untracked paths; no push or deployment was performed during this audit.

## Runtime configuration finding

Render application logs include repeated errors from 2026-11-28 and 2026-11-29 stating that SUPABASE_SERVICE_ROLE_KEY is missing or not configured. The same error appears in market-price operations and verifyServerAdmin authorization checks. This is a runtime server-side configuration failure, not a database ACL failure.

The code correctly rejects a missing/placeholder service-role key and does not fall back to the public anon key. The local environment file was checked using presence-only flags: SUPABASE_SERVICE_ROLE_KEY and NEXT_PUBLIC_SUPABASE_URL are present locally. Secret values were not read or printed. The available Render connector supports updating environment variables but does not provide a read-only environment-key/value listing, so the deployed setting could not be inspected directly. No environment change was attempted.

## Worker deployment gap

The deployed web service runs bun run start, which resolves to next start -H 0.0.0.0. The separate wallet worker entrypoint is start:worker and only runs when RUN_STANDALONE_WORKER=true. The target service does not run that command. No separate Render background worker or cron service was present for wayones in the workspace service inventory.

The worker daemon also defaults each individual feature to off. Deposit confirmations require both the operational enable flag and explicit deposit-credit approval. Withdrawal requires its operational flag plus separate broadcast and settlement approvals. Deposit sweeper likewise requires its operational flag plus broadcast approval. The generic standalone flag alone must not activate financial work.

## Free-plan production incompatibility

Render's current Free web service plan spins down after 15 minutes without inbound HTTP/WebSocket traffic and takes about a minute to wake. Render explicitly says not to use Free instances for production. Background workers and cron jobs do not have Free instances. This target is a Free web service, with no separate worker service. It therefore cannot deliver a reliable always-on web endpoint and continuously running custodial processing using only the current Free Render service configuration.

## Health and log observations

- Last five deploys show the latest deploy live; the prior deploys were deactivated after successful roll-forward.
- Error-level app logs through 2026-11-29 repeatedly show the missing service-role key message.
- The selected seven-day request-log query returned no 5xx request entries. That is not proof of healthy financial/admin APIs because app-level errors were still logged.
- Render did not return populated HTTP latency or request-count series for the queried range.
- No health-check path is configured.

## No changes made

No Render environment values, plans, service settings, secrets, deploys, Git commits, or Git pushes were changed. No wallet feature flags or financial approvals were enabled.

## Required actions before production

1. In Render Dashboard, privately verify and set the correct SUPABASE_SERVICE_ROLE_KEY for the paxonesflow project and confirm NEXT_PUBLIC_SUPABASE_URL points to that same project. Do not paste the key into ChatGPT, a repository, or logs. After saving, verify a new deployment/runtime has the expected server-side client behavior.
2. Select an always-on paid web service plan and provision a separate paid background worker for start:worker (or an equivalent separately managed worker deployment). Cron jobs should only perform finite scheduled tasks; they are not a substitute for always-on chain listeners/worker daemons.
3. Configure explicit worker feature flags only after the final migration and accounting gates pass. Keep deposit credits, sweeps, withdrawals, broadcasts, settlement, and escrow side effects disabled until separately approved.
4. Configure a fast, side-effect-free web readiness endpoint and Render HTTP health-check path; verify it under the deployed workload.
5. Finish full schema-matched disposable database migrations/lifecycle tests, provider-backed chain tests, missing RPC contract reconciliation, and custody key/derivation attestations.
6. Only after all evidence exists should an explicitly approved release migration/deploy sequence be planned and applied. Rollback must account for DB side effects; code rollback alone is not database rollback.

Current wallet checklist remains 81/100. This Render audit does not mark production readiness complete.
## Additional route and local environment verification

- Existing /api/health is a liveness-only endpoint returning HTTP 200 and no secret/configuration details.
- Added /api/ready as a separate configuration-readiness endpoint. It returns only {status: ready} or {status: not_ready}, HTTP 200 or 503, and never returns key values or presence details. It requires a valid HTTPS Supabase URL, a non-placeholder public anon key, and a distinct non-placeholder service-role key. It does not issue a database query or assert worker availability.
- The new readiness route has 3/3 unit tests passing and the TypeScript check passes. Render healthCheckPath remains unconfigured; setting it to /api/ready before setting the missing service-role key would correctly leave the service unready.
- Presence-only inspection of the local Paxones.env found SUPABASE_SERVICE_ROLE_KEY and NEXT_PUBLIC_SUPABASE_ANON_KEY present. The local NEXT_PUBLIC_SUPABASE_URL hostname matches eaiwgfxoiwxepinvcykg.supabase.co. No key or full URL value was emitted. This does not prove Render has the same value.
- Deposit history source uses canonical onchain_deposits-first deduplication, deterministic sorting, bounded page requests, pagination totals, owner-filtered Realtime subscriptions and 30-second polling fallback. Its 5/5 source-contract tests pass. Read-only production catalog check shows both deposits and onchain_deposits have RLS enabled, authenticated SELECT policies scoped to auth.uid(), no anon SELECT privilege, but neither table is in supabase_realtime publication. Candidate migration 20261129180000_publish_owner_scoped_deposit_history_realtime.sql is absent from applied migration ledger. Therefore live Realtime updates are not enabled yet; polling fallback remains.
## Exact Build Pipeline Verification (2026-11-30)

- bun install --frozen-lockfile passed after correcting the clean Bun lockfile to the existing package.json selections (Next.js/eslint-config-next 15.5.29 and tiny-secp256k1 2.2.5). The package-lock.json and package.json were not changed by this repair.
- bun run build passed on Next.js 15.5.29, including lint/type validation and 34/34 static-page generation. Existing ESLint warnings remain (object-injection sink, unsafe-regex, React hook dependency, image optimization).
- bun run build:worker passed (412.6 KB).
- Focused regression set passed 26/26; Playwright public home/login/accessibility passed 3/3; TypeScript passes; git diff --check passes with line-ending warnings.
- E2E test server could not reach live Supabase emergency-control state. These checks prove source/build/smoke behavior only; they do not prove production database connectivity, privileged Render environment configuration, custody-key correctness, or live financial lifecycle.