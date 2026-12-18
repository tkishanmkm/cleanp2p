# WAYONES — Stage 3 Final Release-Gate Closure Report

**Date:** 2026-12-18
**Repository:** `tkishanmkm/cleanp2p`
**Branch:** `wayones/production-hardening-20261215` (Pull Request [#112](https://github.com/tkishanmkm/cleanp2p/pull/112))
**Live Production:** `https://wayones.onrender.com` (deployed from `main` `445458fd1e053df2b6eb1213ad93d636576ac539`)
**Supabase Production Ref:** `eaiwgfxoiwxepinvcykg` (`paxonesflows`, PostgreSQL `17.6.1.166`, read-only verified)

---

## 1. Source of Truth & Git/PR Discrepancy Resolution

- **Resolved Git State (`git ls-remote origin` + local `git rev-parse HEAD`):**
  - `refs/heads/main`: `445458fd1e053df2b6eb1213ad93d636576ac539`
  - Pre-Stage-3 `refs/heads/wayones/production-hardening-20261215` and `refs/pull/112/head` BOTH resolved identically to `b3d3315cc580f03ad9c8021c85bd025db59c3da1` (`merge ref`: `67cfd3b92e5dabd6c10b0ff9c1a7291f8f85881d`). Any earlier PR body text referencing an older commit hash (`d7c7915e`) was stale description text rather than a divergent branch commit; zero unrecorded commits altered Stage 2 code.
  - Stage 3 commits forward cleanly from `b3d3315cc580f03ad9c8021c85bd025db59c3da1` without resetting, force-pushing, or overwriting prior work.

---

## 2. Custody Signer & Secret Inventory Closure (Items 2 & 8)

- **Audited Code Paths (`BTC`, `LTC`, `ETH/ERC20`, `BNB/BEP20`, `TRX/TRC20`):**
  - Every production financial signing entrypoint in `src/jobs/withdrawalWorker.ts`, all 8 signing/delegation/sweep/recovery paths in `src/jobs/sweeperWorker.ts`, and `src/lib/custody/non-exportable-signer.ts` requires `assertNonExportableSignerAvailable`.
  - Legacy exportable key/mnemonic helpers (`custody-vault.ts`, `blockchain/utxo-withdrawal.ts`, `blockchain/tron.ts`, `blockchain/providers.ts`, `crypto/hd-engine.ts`) enforce `assertLegacyExportableSigningDisabled` / `assertProductionRemoteSignerRequired` so `DEPOSIT_HD_MNEMONIC` and `*_HOT_WALLET_PRIVATE_KEY` are hard-blocked when `NODE_ENV=production`.
  - Each `SigningIntentContract` binds `operationId`, `operationType`, `asset`, `networkCode`, `chainId`, canonical `tokenContract`, addresses, base-unit `amountBaseUnits`, `maxFeeBaseUnits`, `nonceOrUtxoDigest`, `approvalDigest`, `expiresAtIso`, and `policyContext` (`kytDecision`, `kytScreeningId`, dual-admin 2FA above threshold, calldata/PSBT/TRON protobuf validation).
- **External Blocker Remaining (`RB-01`):**
  - Render service-level env inventory still omits `CUSTODY_SIGNER_ENDPOINT`, `CUSTODY_SIGNER_HMAC_SECRET`, `CUSTODY_SIGNER_KEY_ID`, and `CUSTODY_KMS_KEK_ID` (`PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner` remains `false`).
  - Legacy variable names (`DEPOSIT_HD_MNEMONIC`, `EVM_HOT_WALLET_PRIVATE_KEY`, `TRON_HOT_WALLET_PRIVATE_KEY`, `BTC_HOT_WALLET_PRIVATE_KEY`, `LTC_HOT_WALLET_PRIVATE_KEY`) remain documented in `CUSTODY_SIGNER_READINESS.md` for controlled retirement **after** address reconciliation and HSM ceremony completion. Zero secret values were printed or committed.

---

## 3. On-Chain KYT vs Didit KYC Separation (Item 3)

- **Audited Code Path (`src/lib/compliance/onchain-kyt-screening.ts` + workers):**
  - `confirmationsWorker.ts`, `withdrawalWorker.ts`, `sweeperWorker.ts`, and `withdrawalService.ts` enforce `screenOnchainOperation` (address + tx hash + block verification via `screenPublicAmlTransaction` and `screenPublicAmlAddresses`) persisted into `public.onchain_kyt_screenings` before deposit credit trigger (`20261217130000`) or withdrawal/sweep broadcast.
  - Partial batch misses (`KYT_ADDRESS_NOT_FOUND_IN_PROVIDER_GRAPH`), malformed payloads, provider timeouts, missing block/tx references, warning/risk thresholds, and unsupported chains (`LTC`) strictly fail closed (`SCREENING_UNAVAILABLE` / `REJECTED` / `MANUAL_REVIEW`).
- **Didit vs KYT Boundary:** Didit is strictly person-level KYC/AML identity screening and is **never** accepted as a substitute for on-chain transaction/counterparty KYT.
- **External Blocker Remaining (`RB-02`):** `KYT_SCREENING_API_KEY` is absent on Render, PublicAML `/v1/tx-enrich` is marked deprecated without an SLA sunset date, and Litecoin remains unsupported/disabled (`PRODUCTION_FUNDS_CAPABILITIES.onchainScreening` remains `false`).

---

## 4. Supabase Migration Drift & Advisor Remediation (Items 4 & 5)

- **Exact Machine-Verified Comparison (`643` local `.sql` files vs `339` production `schema_migrations` rows on `eaiwgfxoiwxepinvcykg`):**
  - `339` exact version matches, `107` pre-bootstrap `< 20261011152650`, `46` MCP-timestamped name matches, `4` zero-byte `20261118*` placeholders, `133` Oct–Nov intermediate hardening files requiring per-function reconciliation against live `pg_proc`/`pg_class`, and **`14` sequential pending Dec 16–18 migrations** (`20261216090000` through `20261218110000`). Production `eaiwgfxoiwxepinvcykg` remains untouched.
- **Live Advisor Findings Audited & Stage 3 Code Fix:**
  1. **14 `multiple_permissive_policies` Performance/Security Warnings:** Created idempotent forward migration `supabase/migrations/20261218110000_consolidate_permissive_select_policies.sql` moving `admin_main_wallets` & `escrow_ledger` service-role policies off `TO PUBLIC` onto `TO service_role`, scoping `ads`/`p2p_ads` public reads cleanly to `TO anon`, and unifying all 10 dual owner+admin `SELECT` policies (`deposits`, `ledger_entries`, `onchain_deposits`, `profiles`, `user_wallets`, `wallet_assets`, `wallet_balances`, `wallet_transactions`, `wallets`, `withdrawals`) into single scalar-initPlan `TO authenticated` policies (`(user_id = (SELECT auth.uid())) OR (SELECT public.is_admin())`). Verified in `tests/rehearsal-advisors-policy-consolidation.pg17.mjs` (`0` remaining permissive overlap groups).
  2. **10 `authenticated`-Callable `SECURITY DEFINER` Functions:** Inspected live definitions in `eaiwgfxoiwxepinvcykg` (`create_buy_ad_atomic`, `create_sell_ad_atomic`, `enforce_and_list_device_sessions`, `initiate_trade_with_escrow`, `is_admin`, `raise_trade_dispute`, `record_ad_offline_open_attempt`, `revoke_device_session`, `set_my_presence`, `verify_admin_login`). All 10 run owned by `postgres` with `SET search_path TO ''` and bind `auth.uid()` / `auth.role()` inside the body (`is_admin` + `verify_admin_login` verified for client/server admin session gates; zero blanket revocations applied).
  3. **`public.profiles` Column Grants & Triggers:** Verified `authenticated` `UPDATE` is restricted to 16 non-privileged profile/preference columns AND `trg_prevent_unauthorized_profile_updates` blocks mutation of role/admin/2FA/KYC/ban/freeze columns (`42501`).
  4. **Dashboard-Only Auth Advisors (`eaiwgfxoiwxepinvcykg`):** `auth_leaked_password_protection` and `auth_insufficient_mfa_options` remain external Supabase Dashboard configuration tasks.

---

## 5. Didit KYC Posture & Non-Invention Gate (Item 6)

- Live code enforces fail-closed signature verification (`V2 canonical` + `V1`), UTF-8 raw byte validation, timestamp freshness (`<=300s`), durable `claim_didit_webhook_event` lease idempotency, strict `assessDiditApproval` feature validation (`ID_VERIFICATION`, `LIVENESS`, `FACE_MATCH`, `AML`, `IP_ANALYSIS`), UTC 18+ age check, HMAC document fingerprinting (`kyc_identity_fingerprints`), and discards raw document images/OCR payloads upon ingestion.
- **Confirmed Live Console State & Non-Invented Metadata:** Connected app still reflects `Gogoanim` with blank website/terms/privacy/redirect metadata, `$10` monthly credit (`$0.65/session`), default full response attributes, zero compliance profile, and disabled webhook with `0` deliveries. No legal entity name, jurisdiction list, industry class, or KYB/KYC business scope was invented or modified. Live Didit remains disabled (`WAYONES_DISABLE_DIDIT_KYC=true`).

---

## 6. Hosting, Runtime, Workers & Capacity (Item 7)

- Added `"engines": { "node": ">=24.20.0" }` to `package.json` matching `.github/workflows/quality-security.yml` (`node-version: 24`) and OpenSSL `>= 3.5.7` required for `src/lib/crypto/post-quantum.ts`.
- Verified `src/worker.ts` implements fail-closed DB readiness check, explicit opt-in feature flags (`RUN_STANDALONE_WORKER` + individual worker/approval gates), `SIGINT`/`SIGTERM` graceful shutdown, and row-scoped lease concurrency.
- Render Free plan (`1` instance, `512 MiB` RAM / `0.15 vCPU`, tracking `main`, no health-check path `/api/health` set, no standalone worker instance) and `pg.cron` jobs `17`/`18`/`19` (`active=false`) remain externally gated for paid scaling before launch.

---

## 7. Final Administrator Verdict

**CONDITIONALLY READY — local engineering, cryptography, rate-limiting, advisor policy consolidation, build, Playwright E2E, and all 18 local PostgreSQL 17 rehearsals pass; NOT READY for commercial customer funds or automated deployment/merge until all documented external gates (hosted migration + backup/restore rehearsal, HSM/KMS signer, commercial KYT + LTC decision, Didit legal/app/webhook setup, Dashboard Auth toggles, and Render scaling + `TRON_SECONDARY_RPC_URL`) are completed and attested.**
