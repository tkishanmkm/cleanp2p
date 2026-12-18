# WAYONES — Commercial Customer-Funds Launch Checklist (Stages A–G)

**Last Updated:** 2026-12-16  
**Target Environment:** Render `wayones` (`https://wayones.onrender.com`) + Supabase `eaiwgfxoiwxepinvcykg` (`paxonesflows`)

```text
WAYONES COMMERCIAL CUSTOMER-FUNDS STATUS: NOT READY
```

---

## Stage A — Code, Build, Signing Logic & Local Verification
- [x] **PASS (LOCAL):** Chain-specific signing checks (`non-exportable-signer.ts` policy + `tron-protobuf-signer.ts` + `chain-signing-rehearsal.ts` BTC/LTC BIP174 PSBT & EVM EIP-1559 + `sweeperWorker.ts` PSBT checks).
- [x] **PASS (LOCAL):** Fail-closed KYT pre-screening wired in `withdrawalService.ts`, rejecting `NaN`/malformed scores, HTTP errors, and OFAC categories.
- [x] **PASS (LOCAL):** `platform-guard.ts` hardened against caller-supplied `userRole === 'admin'` fallback; `wallet/withdraw` raw error message scrubbed.
- [x] **PASS (LOCAL):** Distributed PG atomic rate limiting (`api-rate-limit.ts` + `20261216102000`) wired across 29 critical endpoints.
- [x] **PASS (LOCAL):** PostgREST `.or()` sanitization, auth/2FA restriction checks, XSS cleanup, WCAG 2.1 AA contrast & `320x640` overflow fixes, Next.js build, worker bundle, and `check-migration-versions` (`635` unique migrations).

## Stage B — Production Containment, Backup & Database Reconciliation
- [ ] **INTERIM DRIFT:** Authenticate into `/adminnarayan` and flip `system_settings`: `prevent_transfers = true` and `prevent_new_trades = true` immediately while live Render serves `445458fd`.
- [ ] **BLOCKED (TIER / BACKUP):** Upgrade `paxonesflows` (`eaiwgfxoiwxepinvcykg`) from `tier_free` or execute & verify restore of a real database backup before applying DDL.
- [ ] **BLOCKED (PENDING BACKUP):** Apply `20261211180000` (`internal.*` RLS) and `20261216090000`..`20261216103000` (including `asset_networks`, 4-row orphan quarantine, distributed rate limit, `expire_p2p_trade` fix).
- [ ] **BLOCKED (MCP LIMIT):** Delete retired Edge Function `exec-sql` v9 via Supabase CLI / Dashboard.
- [ ] **BLOCKED (SUPABASE AUTH):** Enable Supabase Auth HaveIBeenPwned leaked password protection and compliant MFA factors.

## Stage C — Custody & Non-Exportable Signing Gate
- [ ] **BLOCKED (VENDOR):** Provision isolated HSM / Cloud KMS (`ECC_SECG_P256K1` / `EC_SIGN_SECP256K1_SHA256`) / institutional MPC signing gateway (`CUSTODY_SIGNER_ENDPOINT`, HMAC secret, key IDs).
- [ ] **BLOCKED (CEREMONY):** Execute [WAYONES-CUSTODY-KEY-CEREMONY.md](file:///c:/Users/theki/wayones-release-audit-20261215/docs/production/WAYONES-CUSTODY-KEY-CEREMONY.md) across BTC, LTC, EVM (`ETH`/`ERC20`/`BEP20`), and TRON (`TRC20`).
- [ ] **BLOCKED (FLAG):** Flip `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner` only after hardware signing + tamper-rejection tests pass.

## Stage D — Provider Redundancy & Funded Testnet Rehearsal
- [ ] **BLOCKED (RPC):** Provision distinct upstream secondary TRON RPC URL (`TRON_SECONDARY_RPC_URL`) verified via `probeAndVerifyTronQuorum`.
- [ ] **BLOCKED (TESTNET):** Execute funded end-to-end address derive -> deposit detect -> confirm -> reorg -> sweep -> gas fund -> HSM sign -> broadcast -> settle cycles across BTC testnet, LTC testnet, Sepolia, BSC testnet, and TRON Shasta/Nile.

## Stage E — KYT Vendor & India Legal/Regulatory Compliance Matrix
- [ ] **BLOCKED (VENDOR):** Provision commercial KYT screening API credentials supporting BTC, LTC, ETH, BSC, and TRON; set `PRODUCTION_FUNDS_CAPABILITIES.onchainScreening = true` only after clean/sanctioned/review live probes pass.
- [ ] **BLOCKED (LEGAL / FIU-IND):** Complete **FIU-IND** VDA SP Reporting Entity registration under PMLA (March 7, 2023 notification + FIU-IND AML/CFT/CPF Guidelines), appoint Principal Officer & Designated Director, and establish Travel Rule + 5-year PMLA retention.
- [ ] **BLOCKED (TAX / SEC 115BBH & 194S):** Confirm legal/tax treatment of 1% VDA TDS reporting obligations for India entity operations.
- [ ] **BLOCKED (OPERATIONS / CERT-In):** Confirm CERT-In Directions (April 28, 2022, Sec. 70B IT Act): 6-hour cyber incident reporting SLA, 180-day tamper-resistant Indian/accessible ICT log retention, and NTP synchronization.
- [ ] **BLOCKED (GOVERNANCE / DPDP ACT):** Align DPDP Act, 2023 & phased DPDP Rules commencement (Phase 1 Nov 13, 2025; Phase 2 Consent Managers Nov 13, 2026; **Phase 3 full Data Fiduciary obligations May 13, 2027**, while IT Act Sec. 43A/SPDI Rules 2011 govern during transition): publish Grievance Officer contact & statutory PMLA retention override documentation.

## Stage F — Render Infrastructure, Perimeter & Disposable Integration DB
- [ ] **BLOCKED (GITHUB/RENDER):** Reconcile worktree commits, update/merge PR #112, upgrade Render off Free (`512 MiB`), set Health Check `/api/health`, deploy verified commit, and verify `x-powered-by` header removal.
- [ ] **BLOCKED (STAGING PARITY):** Provision schema-faithful disposable PostgREST Supabase project/branch and pass `bun run test:financial-integration`.

## Stage G — Didit KYC & AML (FINAL PHASE)
- [ ] **BLOCKED (FINAL OWNER STEP):** Fund Didit account (`$0.00` current), publish KYC+AML workflow, configure Render `DIDIT_*` env vars, verify signed webhook persistence, and remove `WAYONES_DISABLE_DIDIT_KYC=true`.
