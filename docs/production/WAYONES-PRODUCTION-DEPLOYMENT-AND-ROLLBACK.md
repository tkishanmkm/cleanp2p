# WAYONES — Production Deployment Sequence & Rollback Runbook

**Service:** Render `wayones` (`https://wayones.onrender.com`)  
**Supabase Production:** `eaiwgfxoiwxepinvcykg` (`paxonesflows`)  
**Synced Reference:** [WAYONES-RENDER-DEPLOYMENT-AND-ROLLBACK.md](file:///c:/Users/theki/wayones-release-audit-20261215/docs/production/WAYONES-RENDER-DEPLOYMENT-AND-ROLLBACK.md)

---

## 1. Mandatory Sequencing Rules (Zero-Downtime Safe Order)

Do NOT flip customer-funds capabilities online before every predecessor stage passes:

1. **Stage 0 — Immediate Production Drift Containment (Today on `445458fd`):**
   - Authenticated `full_admin` logs into `/adminnarayan/system-controls` and enables `prevent_transfers = true` and `prevent_new_trades = true` (leaving `prevent_withdrawals = true`, `withdrawals_enabled = false`, `global_kill_switch_active = true`, Cron 17/18/19 `active = false`).
2. **Stage 1 — Database Backup & Reconciled DDL (`eaiwgfxoiwxepinvcykg`):**
   - Upgrade Supabase from `tier_free` or execute and **restore-verify** an isolated PostgreSQL snapshot.
   - Apply reviewed migrations `20261211180000` (`internal.*` RLS) and `20261216090000`..`20261216103000` (`trade_chat_server_side_security_guards`, `atomic_user_block_operation`, `feedback_ledger_private_reads`, `create_asset_networks_canonical_registry`, `archive_legacy_orphaned_deposit_addresses`, `distributed_api_rate_limiting`, `harden_expire_p2p_trade_admin_identity`).
   - Re-verify schema contracts and advisor state via `supabase_mcp`; delete retired `exec-sql` v9 Edge Function and enable HIBP leaked-password protection + Auth MFA enforcement.
3. **Stage 2 — GitHub PR #112 & Render Tier Upgrade:**
   - Reconcile clean commits on `wayones/production-hardening-20261215` (excluding `Paxones.env`, `local-audit-logs/`, `test-results/`), verify every post-commit build/PG17/unit/E2E suite, update/merge PR #112 into `main`.
   - Upgrade Render plan off Free (`512 MiB` / sleep limits), set Health Check Path = `/api/health`, keep `WAYONES_DISABLE_DIDIT_KYC=true` and all funds flags `false`.
4. **Stage 3 — Production Smoke Verification (Funds Still Locked):**
   - Deploy merged `main` SHA to `wayones`.
   - Confirm `GET https://wayones.onrender.com/api/health` -> `200`, `x-powered-by` header absent on HTML/API routes, `/api/ready` accurate, `prevent_withdrawals=true`, and Cron 17/18/19 inactive.
5. **Stage 4 — External Custody / KYT / Quorum / Testnet / Didit Gates:**
   - Execute [WAYONES-CUSTOMER-FUNDS-LAUNCH-CHECKLIST.md](file:///c:/Users/theki/wayones-release-audit-20261215/docs/production/WAYONES-CUSTOMER-FUNDS-LAUNCH-CHECKLIST.md) Stages C–G sequentially before enabling customer funds.

---

## 2. Emergency Rollback Triggers & Execution

1. **Instant Software Financial Halt (<30 seconds, zero deploy needed):**
   - Activate `global_kill_switch_active = true`, `withdrawals_enabled = false`, `utxo_withdrawals_enabled = false`, `prevent_transfers = true`, `prevent_new_trades = true`; deactivate Cron jobs 17/18/19.
2. **Application Binary Rollback:**
   - Trigger Render **Rollback to previous known-good deploy SHA** from the Render Dashboard and re-verify `/api/health` + security headers.
3. **Database Forward Recovery:**
   - Never run destructive drops or `supabase migration repair` resets on production; author and local-PG17-rehearse forward-only compensating SQL patches first.
