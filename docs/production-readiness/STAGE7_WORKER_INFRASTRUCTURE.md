# WAYONES — Stage 7 Web, Persistent Worker & Infrastructure Report

**Date:** 2026-12-18
**Gate Verdict:** `Gate F (Persistent Worker Infrastructure): BLOCKED` | `Gate J (Operational Monitoring): BLOCKED`
**Verified Candidate Code Commit:** `7cfead2f1f64c167edd2650cf3f928f9b8454251`

---

## 1. Live Infrastructure vs Candidate Architecture

| Layer | Observed Live State (`2026-12-18`) | Stage 7 Candidate State (`7cfead2f`) | Production Launch Requirement |
|---|---|---|---|
| **Web Service (`Render`)** | `https://wayones.onrender.com` serves older `main` (`445458fd`); Free plan (`512 MiB` RAM / `0.15 vCPU`, 1 instance), sleeps on idle, `/api/health` path not set in Render config, telemetry observed `~389 MiB` idle RSS. | Node `24.20.0` (`OpenSSL 3.5.7`) pinned via `.node-version` & `package.json` `engines.node`; `next build` (`31/31` static pages, `103 kB` shared JS); `/api/health` & `/api/ready` active (`200 OK` observed live). | Upgrade off Render Free tier (`>= Starter/Standard` always-on), pin Node `24.20.0`, configure `/api/health` Render health check, deploy candidate only after DB migrations. |
| **Persistent Worker (`src/worker.ts`)** | No dedicated Render Background Worker service confirmed active for candidate; `cron.job` `17`, `18`, `19` (`active = false`) in Supabase. | Standalone worker cleanly bundles (`dist/worker.js`, `640.9kb`), defaults all feature flags off (`worker-config.ts`), and Stage 7 adds cron overlap locks, bounded async graceful drain, `/healthz` + `/readyz` HTTP probes, external fetch timeouts, `50,000`-row cap, and `finally` provider/heartbeat cleanup. | Provision dedicated Render Background Worker (or isolated always-on Linux/container host — **not** serverless/Netlify/Cloudflare Workers), configure `WORKER_HEALTH_PORT`, keep single active consumer per lease scope. |
| **Custody Signer Unit** | Absent (`CUSTODY_SIGNER_*` unconfigured). | Isolated `RemoteKmsSignerAdapter` + `CustodySignerGatewayService` protocol ready. | Deploy 3 independent hardware/KMS-isolated peer nodes in separate failure domains. |
| **TRON / UTXO Feeds** | `TRON_SECONDARY_RPC_URL` absent at service level in last audited Render inventory. | `confirmationsWorker.ts`, `depositIntegrityWorker.ts`, and `hotWalletMonitor.ts` require primary/secondary RPC verification. | Configure distinct non-TronGrid secondary TRON endpoint + authenticated BTC primary/secondary feeds. |

> **Critical Architectural Note:** Serverless hosts (Vercel/Netlify Functions, Cloudflare Workers, Render Free Web Services that sleep) **cannot** replace `src/worker.ts` safely because long-running EVM/TRON/BTC polling, lease heartbeats, graceful broadcast recovery draining, and non-reentrant cron schedules require an always-on Node `24.20.0` process with predictable memory and network egress.

---

## 2. Stage 7 Worker Hardening Summary (Commit `7cfead2f`)

1. **Cron Job Overlap Lock & Shutdown Draining ([worker-runtime.ts](file:///C:/Users/theki/wayones-release-audit-20261215/src/jobs/worker-runtime.ts), [worker.ts](file:///C:/Users/theki/wayones-release-audit-20261215/src/worker.ts)):**
   - **Problem Found:** `scheduleJob` had no overlap lock (`inFlightScheduledJobs`), allowing slow RPC jobs to stack concurrently inside `512 MiB` RAM; `handleGracefulShutdown` called `process.exit(0)` synchronously without waiting for in-flight jobs; `unhandledRejection`/`uncaughtException` logged only without failing/draining.
   - **Fix:** Added `createScheduledJobRunner` skipping overlapping ticks and ticks during shutdown, extracted `drainWorkerForShutdown` waiting up to `10s` (`Promise.race`) for active promises before `process.exit`, made `handleGracefulShutdown` idempotent, and triggered shutdown (`exit 1`) on uncaught faults.
2. **Worker Health & Readiness Probes (`createWorkerHealthServer`):**
   - Exposes `GET /healthz` (`200` unless shutting down -> `503`) and `GET /readyz` (`200` only when `dbConnected && !shuttingDown` -> `503`, `Cache-Control: no-store`) on `WORKER_HEALTH_PORT` when configured.
3. **Deposit Ingestion Bounds & Sweeper Resource Hygiene ([depositIngestion.ts](file:///C:/Users/theki/wayones-release-audit-20261215/src/jobs/depositIngestion.ts), [sweeperWorker.ts](file:///C:/Users/theki/wayones-release-audit-20261215/src/jobs/sweeperWorker.ts)):**
   - Added `AbortSignal.timeout(10_000)` on all 8 TRON/BTC/LTC external `fetch()` calls inside `depositIngestion.ts`, capped `fetchAllRows` at `50,000` rows to prevent OOM loops, gated `scanLtcDeposits` behind `WAYONES_ENABLE_LTC_CUSTODY === 'true'`, wrapped `sweeperWorker.ts` heartbeats and `ethers.JsonRpcProvider` instances in `finally` teardown blocks, and transitioned malformed null-`deposit_address` sweep claims explicitly to `FAILED`.
4. **Tests & Verification:**
   - `tests/stage7-app-security-and-worker-hardening.test.ts` verified cron overlap rejection, shutdown draining/timeout bounding, HTTP `/healthz` + `/readyz` status codes, and worker static contracts (**PASS**).
   - `npm run build:worker` produced `dist/worker.js` (`640.9kb`, `50ms`, exit `0`).
   - `npm run test:deposit-confirmation-safety` (**22/22 PASS**).
   - `tests/worker-config.test.ts`, `tests/worker-non-exportable-signer-boundary.test.ts`, `tests/blockchain-worker.test.ts` (**PASS**).

---

## 3. Infrastructure Deployment & Monitoring Blockers

- **Database Connection Pooling:** Production must use Supabase transaction pooler / bounded client concurrency across web (`Next.js`) and persistent worker (`src/worker.ts`) to stay safely within plan connection limits under burst concurrency (`GCRA` rate limiter hits `api_rate_limit_buckets` per API mutation).
- **Remaining External Actions:** Upgrade Render plan off Free tier (`512 MiB` / `0.15 vCPU` inadequate for Node `24` Next.js + worker concurrency), provision dedicated persistent worker service, configure `/api/health` + `/healthz`/`/readyz` alarms, provision `TRON_SECONDARY_RPC_URL`, set up external log drain & pager alerting.
