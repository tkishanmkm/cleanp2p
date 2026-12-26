# WAYONES — Render Deployment, Staging Gate & Rollback Plan

**Date:** 2026-12-16  
**Render Service:** `wayones` (`https://wayones.onrender.com`)  
**Repository:** `tkishanmkm/cleanp2p`

---

## 1. Pre-Deployment Verification & Current Drift

- **Live Deployed Commit:** `origin/main` at `445458fd` (still returns `x-powered-by: Next.js` header on `GET https://wayones.onrender.com/api/health`).
- **Local Audited Branch:** `wayones/production-hardening-20261215` (22 commits ahead of `origin/main` at `eae5364a386d05e268852275137c367a04660da5` + uncommitted Phase I/II security, custody/KYT/TRON, SQL migration, UI contrast/overflow, and regression test repairs; note `gh` CLI and Render API/CLI credentials are unavailable on this host).
- **Pre-Commit Safety Review:**
  1. Never stage `Paxones.env` or `local-audit-logs/` or `test-results/`.
  2. Separate pre-existing uncommitted worktree modifications (`151+` paths before this session) from the security release, inspect PR #112 on GitHub, and verify clean release diff before merging to `main`.
  3. Confirm `node scripts/check-migration-versions.mjs` (`635` unique versions), `bun run typecheck`, `bun run lint`, `bun run build`, `bun run build:worker`, PG17 rehearsals (**10/10**), and `.\scripts\agentic-quality-gate.ps1` (**5/5 PASS**, `21/21` Playwright, `agentic-quality-gate-20261216-213704.md`) pass after final commit.

---

## 2. Deployment & Database Ordering Sequence (Only After Approval)

1. **Immediate Interim Protection (Before Deploy):**
   - Authenticate via admin dashboard (`wayones.onrender.com/adminnarayan`) and set `system_settings`: `prevent_transfers = true` and `prevent_new_trades = true` (already have `withdrawals_enabled = false`, `global_kill_switch_active = true`, `prevent_withdrawals = true`).
2. **Apply Database Migrations (`eaiwgfxoiwxepinvcykg`) with Backup Snapshot First:**
   - Capture and verify a real database backup/restore point first (`paxonesflows` is on `tier_free` without Supabase PITR — do not execute prod DDL without an offline `pg_dump` or plan snapshot & verified restore).
   - Review and apply the 7 local `20261216*` migrations (`20261216090000` trade chat guards, `20261216091000` atomic user block, `20261216092000` feedback privacy, `20261216100000` canonical `asset_networks`, `20261216101000` 4-row orphan quarantine, `20261216102000` distributed PG rate limit, `20261216103000` `expire_p2p_trade` admin identity patch — all 10/10 rehearsed in local PG17).
   - Remove retired `exec-sql` v9 Edge Function (`supabase_mcp` lacks delete tool; remove via Dashboard/CLI) and enable HaveIBeenPwned leaked password protection in Supabase Auth.
3. **Render Configuration Updates Before Traffic:**
   - Upgrade Render plan off Free tier (`512 MiB` / sleep behavior) prior to commercial load.
   - Set Render Health Check Path = `/api/health` (now explicitly exempted during `maintenance_mode` in `src/middleware.ts`).
   - Confirm Build Command installs/builds Next.js cleanly (`npm ci && npm run build` or `bun`) and confirm Node runtime version compatibility (`>= 20.x`).
   - Keep `WAYONES_DISABLE_DIDIT_KYC=true` and `PRODUCTION_FUNDS_CAPABILITIES` disabled until Gates 3, 4, 6, 7, 8, and 9 are satisfied.
4. **Deploy Exact Merged Commit SHA:**
   - Push reviewed branch -> update PR #112 -> merge cleanly (no force push) -> trigger Render deploy of `main` at exact target SHA.
   - **Post-Deploy Verification:** Confirm `GET https://wayones.onrender.com/api/health` returns `200`, `GET /api/ready` matches expected state, `x-powered-by` header is absent, Render deployed commit matches merged SHA, and `/adminnarayan/system-controls` keeps financial switches closed.

---

## 3. Immediate Rollback Procedure

1. **Application Rollback (Zero-Code Financial Halt First):**
   - Activate `global_kill_switch_active = true`, `withdrawals_enabled = false`, `utxo_withdrawals_enabled = false`, `prevent_transfers = true`, `prevent_new_trades = true` and pause Cron 17/18/19 in Supabase if active.
2. **Render Binary Rollback:**
   - Use Render Dashboard -> **Deploys** -> **Rollback to previous known-good deploy** (verify SHA in Render deploy logs).
3. **Forward-Only SQL Recovery:**
   - Never run destructive `DROP` or migration reset on production (`eaiwgfxoiwxepinvcykg`). Revert problematic triggers/RPCs strictly via reviewed forward-recovery SQL migrations tested in disposable PG17 first.
