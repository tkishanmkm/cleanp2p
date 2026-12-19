# WAYONES — Commercial Launch Readiness & Regulatory Review

**Review Date:** 2026-12-16  
**Target Service:** Render `wayones` (`https://wayones.onrender.com`) + Supabase `eaiwgfxoiwxepinvcykg` (`paxonesflows`)  

```text
WAYONES COMMERCIAL PRODUCTION STATUS: NOT READY
```

---

## 1. Gate-by-Gate Launch Disposition

| Gate | Status | Blocking Conditions |
|---|---|---|
| **Gate 1 — Application & Auth** | **NOT CLEARED FOR PROD** | Render still runs old commit `445458fd` (missing `20261215`/`20261216` fixes; no Render API/CLI deploy access or `gh` CLI to reconcile PR #112 here); Supabase `auth_leaked_password_protection` disabled; live Google/Discord OAuth not tested on production |
| **Gate 2 — Database & Ledger** | **BLOCKED (BACKUP + DRIFT)** | 7 `20261216*` migrations (`09*` + `10*`, including `asset_networks`, 4-row orphan quarantine, distributed rate limit, & live `expire_p2p_trade` `raw_app_meta_data` patch) verified in PG17 (**10/10**) but held from prod (`tier_free` lacks PITR/verified backup); `exec-sql` v9 still deployed (`supabase_mcp` lacks delete tool); `test:financial-integration` skipped (no schema-matched disposable DB) |
| **Gate 3 — Custody & Wallets** | **BLOCKED (HSM/KMS VENDOR)** | `RemoteKmsSignerAdapter` (`src/lib/custody/non-exportable-signer.ts`) + orphan filter + `20261216101000` trigger built & tested, but `nonExportableSigner=false` until external HSM/KMS/MPC gateway & key ceremony exist; `wallets=0`, `user_deposit_addresses=0`, `hot_wallet_config=0` |
| **Gate 4 — Deposits** | **BLOCKED (KYT + TESTNET E2E)** | `onchainScreening=false`; Cron 19 `active=false`; zero funded testnet E2E runs across all 6 networks; `probeAndVerifyTronQuorum` added (`tron.ts`) pending distinct `TRON_SECONDARY_RPC_URL` |
| **Gate 5 — Transfers & P2P** | **INTERIM RISK / PROD DRIFT** | Live `system_settings` still has `prevent_transfers=false` and `prevent_new_trades=false` while deployed Render build `445458fd` lacks local interlocks and `2026121709*` 3-active-trade/reliability DDL (`tier_free` backup gate). Local PG17 3-trade cap, ad auto-hide/restore, 3-strike non-response, buyer cancel, 80% floor, UTR reuse & 11-locale P2P guides (`WAYONES-P2P-*`) PASS |
| **Gate 6 — Withdrawals, Sweeps & Gas** | **BLOCKED (SIGNER + KYT)** | `withdrawals_enabled=false`, `utxo_withdrawals_enabled=false`, Cron 17/18 `active=false`, `nonExportableSigner=false`, `onchainScreening=false` |
| **Gate 7 — Risk & Compliance** | **BLOCKED (LEGAL + VENDOR)** | Fail-closed KYT adapter built (`src/lib/compliance/onchain-kyt-screening.ts`), `onchainScreening=false` pending vendor keys; Didit disabled; formal India regulatory & legal determinations unresolved (table below) |
| **Gate 8 — Operational Readiness** | **BLOCKED (INFRA & BACKUP)** | Render Free plan (`512 MiB`, single instance, no Redis/WAF, `/api/health` path unset in Render dashboard); `tier_free` Supabase lacks PITR/verified restore drill; local PG rate-limit (`20261216102000` wired across 29 critical endpoints) & Playwright UI/WCAG PASS |
| **Gate 9 — Didit Final Provider Setup** | **BLOCKED (DEPLOY + FINAL ACTIVATION)** | Published KYC+AML workflow (`5558747f-...`, app `fe1fdfcb-...`) + `DIDIT_API_KEY`/`DIDIT_WEBHOOK_SECRET` present on Render, local signed `X-Didit-Test-Webhook` + HMAC PII minimisation (`kyc_identity_fingerprints` via `KYC_DOCUMENT_FINGERPRINT_SECRET`) tested in unit & PG17 suites, but live Render `445458fd` still returns `410 KYC_PROVIDER_RETIRED`. Pending: deploy branch, set `DIDIT_APPLICATION_ID`/`DIDIT_WORKFLOW_ID`/`KYC_DOCUMENT_FINGERPRINT_SECRET`, apply `20261217100000`, verify signed test webhook, rename `Gogoanim` org, verify live session & balance, then flip `WAYONES_DISABLE_DIDIT_KYC=false` |

> Master Stage A–G commercial customer-funds release checklist: [WAYONES-CUSTOMER-FUNDS-LAUNCH-CHECKLIST.md](file:///c:/Users/theki/wayones-release-audit-20261215/docs/production/WAYONES-CUSTOMER-FUNDS-LAUNCH-CHECKLIST.md)  
> Post-edit verification note: `tests/custody-attack-and-kyt-rehearsal.test.ts` caught and fixed `evaluateKytRiskPolicy` malformed/`NaN` `riskScore` bypass (`SCREENING_UNAVAILABLE`); `tests/rehearsal-custodial-lifecycle.pg17.mjs` verified end-to-end local PG17 custodial provisioning, 6-asset credit + BEP20 reorg reversal, 4-row quarantine, concurrent rate limit, and 8-role `expire_p2p_trade`.

---

## 2. India-Relevant Regulatory & Compliance Readiness Matrix

> **Notice:** Legal counsel and compliance authorization are mandatory prior to commercial VDA operations in India. Code tests verify technical controls only and do not establish legal registration or regulatory approval.

| Regulatory Regime | Obligation Area | Technical Readiness in Code | Organizational / Legal Requirement (Unresolved Blocker) |
|---|---|---|---|
| **FIU-IND & PMLA, 2002 (VDA SP Notifications, March 2023 + Updated Guidelines)** | Reporting Entity Registration, CDD/KYC, EDD, STR/CTR filing, Travel Rule, 5-year recordkeeping | Didit KYC+AML integration built (`WAYONES_DISABLE_DIDIT_KYC=true`); immutable `admin_audit_logs` & `ledger_entries`; KYC tier gates in DB & APIs | **Formal FIU-IND VDA Service Provider registration**, appointed Principal Officer & Designated Director, on-chain KYT sanctions/Travel-Rule screening (`onchainScreening=true`), and compliant 5-year PMLA retention policy |
| **Income Tax Act (India VDA — Sec. 115BBH / 194S TDS)** | 1% TDS withholding / reporting & VDA transaction tax obligations where applicable | P2P ledger captures trade/fee amounts in DB | Requires tax/legal determination for WAYONES India entity and reporting workflows if in scope |
| **CERT-In Directions (April 28, 2022, under Sec. 70B IT Act)** | 6-hour cyber incident reporting, 180-day ICT log retention in India/accessible format, NTP clock synchronization | Structured server logs, `admin_audit_logs`, UTC timestamps | **Operational 6h CERT-In SOC/escalation SLA**, verified immutable 180-day centralized log retention + NTP synchronization across Render/Supabase/workers |
| **DPDP Act, 2023 & Rules** | Lawful consent notices, purpose limitation, Data Principal rights, and phased DPDP Rules commencement (Phase 1 Nov 13, 2025; Phase 2 Consent Managers Nov 13, 2026; Phase 3 full Data Fiduciary obligations **May 13, 2027**, with IT Act Sec. 43A/SPDI Rules 2011 governing transition) | Consent timestamps (`terms_accepted_at`, `privacy_policy_accepted_at`), account deletion cleanup cron, encrypted B2 storage (`PAXONES_B2_PRIVATE_V1`), `/privacy` WCAG AA pass | Published **Grievance Officer** contact & formal **Data Fiduciary / PMLA statutory retention override mapping** reviewed by Indian legal counsel |


## 17 December 2026 — release gate update

**Status remains NOT READY for real customer funds.** The latest live lockdown and candidate release-gate migration are recorded in `WAYONES-COMMERCIAL-RELEASE-AUDIT-20261217.md`. The local candidate now includes a DB-level default-closed gate for direct trade inserts and active ad publication. Do not apply this migration in production until it has passed a schema-matched PostgreSQL 17 rehearsal, backup and restore verification, and independent review. The live account remains locked for new trades, ads, transfers and withdrawals.
