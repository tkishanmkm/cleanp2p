# WAYONES — Backup, Restore & Security Incident Runbook

**Date:** 2026-12-16  
**Scope:** Disaster recovery, database backup/restore verification, emergency freeze, and key/account compromise response.

---

## 1. Emergency Financial Halt (Immediate Response — Target < 2 Minutes)

1. Sign in via hardware/TOTP-protected admin account -> `/adminnarayan/system-controls` (or run authenticated kill-switch endpoint):
   - `global_kill_switch_active = true`
   - `withdrawals_enabled = false`
   - `utxo_withdrawals_enabled = false`
   - `prevent_withdrawals = true`
   - `prevent_transfers = true`
   - `prevent_new_trades = true`
2. Pause Supabase Cron jobs `17` (`deposit-sweeper`), `18` (`withdrawal-worker`), and `19` (`deposit-confirmation`) via Supabase SQL Editor / Dashboard (`cron.alter_job(..., active => false)`).
3. Disable Didit KYC session creation if identity spoofing is suspected (`WAYONES_DISABLE_DIDIT_KYC=true` on Render).

---

## 2. Database Backup & Restore Verification Procedure

- **Pre-Requirement (Gate 8):** Supabase Pro/PITR (Point-in-Time Recovery) or verified scheduled `pg_dump` encrypted snapshots stored offline before commercial funds. Free-tier manual snapshots lack PITR granularity.
- **Quarterly Restoration Drill (Test Against Disposable Project / Local PG17 — NEVER Live Prod):**
  1. Restore latest snapshot into disposable Supabase / local PostgreSQL 17 cluster.
  2. Verify row count parity, `pg_proc` `SECURITY DEFINER` + `search_path=""` integrity (`tests/rehearsal-legacy-postgres-only-secdef-search-path.pg17.mjs`), and `internal.*` RLS policies (`tests/rehearsal-internal-rls.pg17.mjs`).
  3. Run ledger reconciliation invariant (`SUM(wallet_assets.balance + wallet_assets.in_escrow)` == double-entry net sum per user in `ledger_entries`).
  4. Document RPO (Recovery Point Objective) and RTO (Recovery Time Objective) timings in audit logs.

---

## 3. Compromise Response Playbooks

### A. Suspected Custody / Hot-Wallet Key Exposure
1. Immediately activate emergency financial halt (Section 1).
2. Quarantine compromised deposit/hot-wallet addresses; DO NOT reuse the compromised HD seed or xpub for new deposits.
3. With verified multi-admin approval, sweep remaining safe balances to freshly provisioned non-exportable HSM/KMS custody addresses in a pre-tested recovery ceremony.
4. Preserve all `internal.wallet_cron_runs`, `onchain_withdrawals`, RPC provider logs, and B2 audit logs for forensic timeline & CERT-In 6-hour incident notification if within Indian CERT-In scope.

### B. Suspected Admin Credential / Session Compromise
1. Revoke Supabase user sessions + clear/rotate admin TOTP (`ADMIN_2FA_ENCRYPTION_KEY` requires controlled re-enrollment — NEVER rotate blindly without migration window if active admins are enrolled).
2. Disable compromised admin record in `public.app_admins` and `public.profiles` (`is_emergency_frozen = true`, `is_admin = false`).
3. Audit `public.admin_audit_logs` from suspected compromise window backward to verify no unauthorized `platform_settings`, balance, or dispute mutations occurred.

### C. Suspected Encryption Key Exposure (`B2_PRIVATE_DATA_ENCRYPTION_KEY` or `USER_2FA_ENCRYPTION_KEY`)
1. Rotate `B2_PRIVATE_DATA_ENCRYPTION_KEY` using versioned envelope re-encryption (`PAXONES_B2_PRIVATE_V1` -> `V2`) — never overwrite keys without decrypting existing objects first.
2. For 2FA compromise, force step-up re-enrollment of affected accounts and clear active sessions.
