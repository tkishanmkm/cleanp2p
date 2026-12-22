# WAYONES — Infrastructure, Hosting, Database & Capacity Readiness (Phases 15 & 16)

**Status:** **NOT SCALABLE FOR COMMERCIAL LAUNCH ON CURRENT FREE TIER PLANS**

---

## 1. Live Observed Environment Snapshot

### Render Web Service (`https://wayones.onrender.com`)
- **Deployed State (Probed 2026-12-18):**
  - `GET /api/health` -> HTTP `200` `{"status":"ok","timestamp":"..."}` (liveness only)
  - `GET /api/ready` -> HTTP `200` `{"status":"ready"}` (checks server env & xpub config flags; **does not** verify custodial readiness)
  - `POST /api/webhooks/didit` -> HTTP `410` `{"error":"KYC_PROVIDER_RETIRED","code":"KYC_PROVIDER_RETIRED"}` (confirms Render still runs legacy `main` SHA `445458fd1e053df2b6eb1213ad93d636576ac539`, not candidate `wayones/production-hardening-20261215`)
- **Resource & Topology Limits (from Prior Audit):** Render Free tier, single instance, 512 MiB RAM (~389 MiB / ~73% baseline utilization observed quietly), 0.15 vCPU limit, no dedicated worker instance (`RUN_STANDALONE_WORKER=false`), auto-deploy tied to `main`.

### Supabase Production (`eaiwgfxoiwxepinvcykg`, `paxonesflows`)
- **Tier & Engine:** PostgreSQL `17.6.1.166`, `ACTIVE_HEALTHY`, Free Tier (`tier_free`, `ap-northeast-1`).
- **Backups / PITR:** No paid Point-in-Time Recovery (PITR) or verified offline restore test evidenced.
- **Database Footprint:** 113 public/private tables (`rls_enabled = true` across all 113), 368 functions, `profiles = 2`, `deposit_addresses = 4` (orphaned inactive), `wallets = 0`, `wallet_assets = 0`, `onchain_deposits = 0`, `ledger_entries = 0`, `trades = 0`, `ads = 0`.
- **Staging Drift (`tazvjyrdondcrdrkggqe`):** PG `17.11.0.003`, 9 migrations — incompatible standalone database, not a clone/branch of production.

---

## 2. Measured Local Concurrency & Bottleneck Data

*(Measured against local disposable PostgreSQL `17.12` on 8-core CPU host with `pg.Pool({ max: 15 })` in `tests/rehearsal-load-recovery-adversarial.pg17.mjs` — zero WAN latency; hosted multi-tenant Supabase & Render Free vCPU will exhibit materially higher tail latency.)*

- **Concurrent balance debits + ledger entries (80 workers):** `164.0 ms` total, `p50 = 3.70 ms`, `p95 = 16.44 ms`, 0 constraint errors.
- **Distributed rate-limit buckets (`consume_distributed_rate_limit`, 200 concurrent calls):** `258.1 ms` total, `p50 = 9.02 ms`, `p95 = 67.87 ms`.
- **Escrow race (40 parallel settlements across 10 trades):** `17.5 ms` total, `p50 = 3.56 ms`, `p95 = 14.31 ms`.
- **Serializable contention without vs with ordered row locking:** Unordered opposite-direction balance updates triggered PostgreSQL `1000ms` `deadlock_timeout` stalls (`>114s` exhaustion); canonical lock ordering (`ORDER BY user_id FOR UPDATE`) + randomized backoff dropped 16-tx contention to `183.2 ms` total across `48` clean retries.

---

## 3. Commercial Capacity & Scaling Upgrade Requirements

1. **Render Tier Upgrade:** Move off Free single-instance 512 MiB / 0.15 vCPU plan (where Next.js SSR + ethers/bitcoinjs-lib + concurrent API requests already consume ~73% baseline RAM) to dedicated paid instance(s) with configured `/api/health` health-check path, autoscale/standby redundancy, and an isolated worker process if cron throughput exceeds Supabase Edge/HTTP timeouts.
2. **Supabase Tier & Backup Readiness:** Upgrade `eaiwgfxoiwxepinvcykg` off Free tier to Pro with enabled automated daily backups + PITR, execute a formal pg_dump/PITR restore drill, and configure connection pooling (Supavisor transaction mode limits aligned with worker concurrency).
3. **Observability & Alerting:** Add external synthetic health/latency checks, Render/Supabase log aggregation, queue backlog alerts (`onchain_withdrawals`, `sweep_operations`, `dlq`/manual-recovery counts), and DB storage/Realtime quota alerts (`docs/FREE-TIER-CAPACITY-PLAN.md`).
4. **Max Concurrency Posture:** Do **not** project commercial MAU capacity until synthetic load testing runs against a paid Supabase branch/replica and upgraded Render instance.

---

## 4. Stage 3 Runtime & Hosting Closure Addendum (2026-12-18)

- **Node Runtime Pinning:** Added `"engines": { "node": ">=24.20.0" }` in `package.json`, matching `.github/workflows/quality-security.yml` (`node-version: 24`) and OpenSSL `>= 3.5.7` required for native hybrid `ML-KEM-768` / `ML-DSA-65` / `SLH-DSA`.
- **Worker Daemon & Cron Topology Verified (`src/worker.ts`):** Confirmed fail-closed DB health preflight, opt-in feature-flag matrix (`RUN_STANDALONE_WORKER` alone starts zero financial tasks), graceful `SIGINT`/`SIGTERM` shutdown handlers, and inactive production `cron.job` IDs `17`, `18`, and `19`.
- **External Render Prerequisites (`RB-04`):** Upgrade Render off Free plan (`512 MiB` RAM / `0.15 vCPU`), configure `/api/health` health-check path, verify linked env groups vs service env vars (`CUSTODY_*`, optional `KYT_SCREENING_API_KEY` for PublicAML throughput, `TRON_SECONDARY_RPC_URL`), provision standalone worker service if background polling exceeds Cron limits, and update auto-deploy policy cleanly after DB rollout.
