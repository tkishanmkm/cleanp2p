# WAYONES — Deposits, Withdrawals, Sweeps, KYT, & Ledger Readiness (Phases 4, 5, 6, 7)

**Status:** **CODE HARDENED / EXTERNALLY BLOCKED ON COMMERCIAL KYT & SIGNER CREDENTIALS**

---

## 1. Deposit Detection, Credit Gate & KYT Coverage

- **Verified Code Paths:**
  - `src/jobs/depositIngestion.ts`, `src/jobs/confirmationsWorker.ts`, `src/jobs/depositIntegrityWorker.ts`, `src/lib/blockchain/verify-*-deposit.ts`, `src/lib/compliance/onchain-kyt-screening.ts`.
  - Inbound deposits verify destination address ownership (`deposit_addresses` / `user_deposit_addresses`), canonical USDT token contracts (`CANONICAL_CHAIN_CONTRACTS`), confirmation depths (ETH 12, BSC 15, TRON solidity, BTC 3+, LTC disabled), reorganization checks, and UTXO sender attribution before writing `onchain_kyt_screenings` and calling atomic DB credit RPCs.
  - Database trigger `guard_onchain_deposit_credit_requires_kyt` (`20261217130000`) enforces a fresh matching `APPROVED` KYT record (transaction hash, block, asset, destination, UTXO sender set) prior to credit transition (`tests/rehearsal-publicaml-kyt-credit-gate.pg17.mjs` verified).
- **PublicAML & Stablecoin Assessment (`docs/security/PUBLICAML-PRODUCTION-VERIFICATION-2026-12-18.md`):**
  - `POST https://intelapi.publicaml.org/v2/enrich` and `POST /v1/tx-enrich` have public commercial permission, but:
    1. **Litecoin (LTC) is not covered** — adapter fails closed and migration `20261217130000` disables LTC in `assets` & `asset_networks`.
    2. **`/v1/tx-enrich` is legacy/deprecated** (without published sunset date), live sample returned a `warnings` entry rejected fail-closed by WAYONES (`KYT_TRANSACTION_PARTIAL_PROVIDER_RESULT`), and a warning-free clean live TX fixture has not yet been confirmed.
    3. **Quota limit without key:** anonymous IP quota on heavy endpoints is 20 units/hour (`KYT_SCREENING_API_KEY` not yet configured on Render).
    4. `PRODUCTION_FUNDS_CAPABILITIES.onchainScreening` remains **`false`**.

---

## 2. Withdrawals, Sweeping, Gas Funding, & Ledger Accounting

- **Withdrawals (`src/lib/services/withdrawalService.ts`, `src/jobs/withdrawalWorker.ts`, `src/lib/blockchain/utxo-withdrawal.ts`):**
  - Request validates Zod/precision bounds, KYC tier limits, account restrictions, P2P locks, canonical `asset_networks` enablement, and KYT screening before atomic balance reservation and idempotency persistence.
  - `withdrawalWorker.ts` enforces three separate release flags (`withdrawal` enable + broadcast approval + settlement approval) + `assertNonExportableSignerAvailable`, per-row `worker_id` + expiring lease (`claim_pending_withdrawals`), durable signed payload persistence prior to broadcast (`persist_signed_onchain_withdrawal`), exact-byte rebroadcast on ambiguity (no duplicate nonces/refunds), and fail-closed `prepareUtxoWithdrawalPlan` (tip-height regex fixed to `/^\d+$/`).
  - **TRON Quorum Gap:** `src/lib/blockchain/tron-integrity.ts` requires a distinct non-TronGrid `TRON_SECONDARY_RPC_URL` before live TRON finality/quorum checks can succeed (`tests/custody-signer-kyt-tron-quorum.test.ts` verified).
- **Sweeper & Gas Funding (`src/jobs/sweeperWorker.ts`):**
  - All 8 EVM/TRON/BTC/LTC sweep, gas-funding, and TRON energy delegation/undelegation paths enforce `verifySigningIntentPolicy`, `verifyReconstructedSignedEnvelope`, live solvency/fee quotes, per-address cooldowns & daily caps, heartbeat leases, and KYT re-screening IDs.
- **Double-Entry Ledger (`src/lib/wallet*.ts`, PG17 Concurrency Suite):**
  - Enforced by `available_balance >= 0` & `locked_balance >= 0` constraints, atomic `FOR UPDATE` row locks, immutable `ledger_entries` with unique idempotency keys, and `execute_internal_transfer` concurrency invariants (`tests/rehearsal-financial-concurrency.pg17.mjs`, `tests/rehearsal-load-recovery-adversarial.pg17.mjs`).
- **Live Cron & Kill Switches (`eaiwgfxoiwxepinvcykg`):** Cron jobs 17/18/19 are `active = false`, `global_kill_switch_active = true`, `withdrawals_enabled = false`, `prevent_withdrawals = true`, `prevent_transfers = true`.

---

## 3. Stage 5 Addendum — Live PublicAML OpenAPI Contract Alignment (`2026-12-18`)

- **Contract Analysis:** [PUBLICAML_CURRENT_API_CONTRACT.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/PUBLICAML_CURRENT_API_CONTRACT.md) (verified against `https://intelapi.publicaml.org/openapi.json`, OpenAPI `3.1.0`).
- **Code Hardening (`src/lib/compliance/onchain-kyt-screening.ts` + `tests/publicaml-kyt-adapter.test.ts`):**
  - Added canonical outcome mapping `toCanonicalKytOutcome` (`APPROVED | REVIEW | BLOCKED | UNAVAILABLE`) preserving existing DB enum compatibility, plus `KYT_POLICY_VERSION`.
  - Rejected explicit `not_found` entries, `warnings` (`MANUAL_REVIEW` / `REVIEW` on `/v2/enrich`), `txs_truncated`/`partial`/`degraded` flags on `/v1/tx-enrich`, missing receiver transfers, and partial UTXO sender sets (`KYT_TRANSACTION_PARTIAL_UTXO_SET`).
  - Preserved HTTP `429 Retry-After` seconds (`retryAfterSeconds`) and added bounded TTL freshness caching + single-flight request deduplication (`screenOnchainOperation`).
- **LTC & Release Gate Status:** Litecoin (`LTC`) remains **disabled (`BLOCKED`)**, `/v1/tx-enrich` remains marked `Deprecation: true` upstream without SLA/API key in Render, and `PRODUCTION_FUNDS_CAPABILITIES.onchainScreening` remains **`false`**.

---

## 4. Stage 6 Addendum — Complete PublicAML Evidence Aggregator & Reorg Block-Hash Binding (2026-12-18)

- **Detailed Stage 6 KYT Report:** [STAGE6_PUBLICAML_KYT_FINAL.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/STAGE6_PUBLICAML_KYT_FINAL.md)
- **Verified Live OpenAPI `3.1.0` Spec Saved:** [publicaml-openapi-2026-12-18.json](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/specs/publicaml-openapi-2026-12-18.json) (`SHA256 = 45176999a7a3efe4902093bcaadfb4acc637291ef070fe38c3cfd9ffe4ff2517`).
- **Complete Evidence Aggregator (`src/lib/compliance/publicaml-evidence-aggregator.ts`):** Handles `/v2/enrich` (including `PropagationRebuild` lower-bound escalation to `REVIEW`), `/v2/risk-path` (`broken`/`too_long`/`unsupported`/`not_found`/`txs_truncated`), `/v1/swap-through` beneficiaries, raw-edge non-approval enforcement (`/v1/transactions` & `/v1/address-transactions`), HTTP `Deprecation: true` tracking, token-contract checks on tx transfers, `429 Retry-After` backoff, 4-concurrency semaphore, and 5-failure circuit breaker.
- **Reorg & Stale KYT Database Gate:** `20261218130000_kyt_evidence_audit_and_signer_intent_binding.sql` + `confirmationsWorker.ts` enforce exact `block_hash` matching across chain confirmations + `expires_at` bounds (`STAGE6_KYT_BLOCK_HASH_OR_EXPIRY_GATE_FAILED`), while `withdrawalWorker.ts` and `sweeperWorker.ts` enforce 15-minute freshness before signing.
- **Verdict Unchanged:** **`KYT NOT PRODUCTION VERIFIED`** (`onchainScreening = false`; commercial `KYT_SCREENING_API_KEY`, vendor SLA, and non-deprecated tx screening acceptance remain required).
