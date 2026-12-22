# WAYONES — Stage 7 Complete On-Chain KYT Final Report

**Date:** 2026-12-18
**KYT Verdict:** **CODE HARDENED — `KYT NOT PRODUCTION VERIFIED` (`Gate B: BLOCKED`)**
**Source Release Flag:** `PRODUCTION_FUNDS_CAPABILITIES.onchainScreening = false`
**Litecoin Status:** **`DISABLED`** (`KYT_PROVIDER_UNSUPPORTED_NETWORK`)
**Verified Candidate Code Commit:** `7cfead2f1f64c167edd2650cf3f928f9b8454251`

---

## 1. KYC (Didit) vs KYT (On-Chain Screening) Separation

WAYONES enforces strict separation between **identity verification (`Didit`)** and **blockchain transaction screening (`PublicAML` / future commercial KYT)**:
- Didit identity AML (`PEP`/`sanctions` on government ID holder) never satisfies on-chain KYT and never unlocks deposit credits or signing operations.
- Every on-chain deposit credit, withdrawal reservation/broadcast, and deposit sweep requires a persisted, non-stale (`<= 15m`), `APPROVED` record in `public.onchain_kyt_screenings` bound to chain, tx hash, focus address, verified token contract, and canonical block hash (`20261217130000`, `20261218130000`).

---

## 2. Live PublicAML API Contract Revalidation (`2026-12-18`)

Direct live inspection during Stage 7 verified:
- **OpenAPI Spec Endpoint:** `https://intelapi.publicaml.org/openapi.json` returned `HTTP/1.1 200 OK`, `ETag: "889af1ead1cf5366"`, `Content-Length: 444914`. Stored spec [publicaml-openapi-2026-12-18.json](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/specs/publicaml-openapi-2026-12-18.json) checksum `SHA256 = 45176999a7a3efe4902093bcaadfb4acc637291ef070fe38c3cfd9ffe4ff2517`.
- **Live Transaction Endpoint Probe (`POST https://intelapi.publicaml.org/v1/tx-enrich`):** Returned `400 {"error":"tx_hash and chain are required"}` with HTTP headers:
  - `Deprecation: true`
  - `X-API-Recommended-Version: v2`
  - `X-RateLimit-Limit: 20`
  - `Link: <https://intelapi.publicaml.org>; rel="successor-version"`
- **No Hidden `/v2/tx-enrich` Exists:** OpenAPI 3.1.0 exposes `/v2/enrich` (address risk/axes), `/v2/risk-path` & `/v2/risk-path/txs` (hop ancestry), `/v1/transactions` & `/v1/address-transactions` (raw graph edges only), `/v1/swap-through` (DEX swaps), and `/v1/tx-enrich` (`Deprecation: true`). Free anonymous endpoints provide no commercial SLA, no guaranteed uptime, and **zero Litecoin (`LTC`) coverage**.

---

## 3. Stage 7 Code Hardening Implemented (Commit `7cfead2f`)

- **Problem Found:** `screenTransactionWithEvidenceAggregator` in [publicaml-evidence-aggregator.ts](file:///C:/Users/theki/wayones-release-audit-20261215/src/lib/compliance/publicaml-evidence-aggregator.ts) and `screenOnchainOperation` in [onchain-kyt-screening.ts](file:///C:/Users/theki/wayones-release-audit-20261215/src/lib/compliance/onchain-kyt-screening.ts) previously defaulted `strictNonDeprecatedTxApproval` to `false`, meaning a deprecated `/v1/tx-enrich` HTTP `Deprecation: true` header would warn but could still resolve to `APPROVED` unless a caller explicitly opted into strict mode.
- **Exact Fix Implemented:** Changed default behavior in `publicaml-evidence-aggregator.ts` (`input.strictNonDeprecatedTxApproval !== false`) and `onchain-kyt-screening.ts` (`request.strictNonDeprecatedTxApproval ?? true`) so **every transaction screening response carrying HTTP `Deprecation: true` automatically escalates to canonical `REVIEW` / legacy `MANUAL_REVIEW`** (`KYT_TRANSACTION_EVIDENCE_DEPRECATED_STRICT_GATE`) fail-closed. Also verified `depositIngestion.ts` gates legacy LTC scanning via `WAYONES_ENABLE_LTC_CUSTODY === 'true'`.
- **Tests Executed:**
  - `tests/stage7-app-security-and-worker-hardening.test.ts`: verified both `screenTransactionWithEvidenceAggregator` and `screenOnchainOperation` fail closed to `REVIEW`/`MANUAL_REVIEW` when `Deprecation: true` is present without explicit test opt-out (**PASS**).
  - `tests/publicaml-kyt-adapter.test.ts` + `tests/publicaml-stage6-kyt-adversarial.test.ts` (**14/14 PASS**), `tests/kyt-deposit-credit-gate.test.mjs` (**4/4 PASS**), `tests/rehearsal-publicaml-kyt-credit-gate.pg17.mjs` (**PASS**), `tests/rehearsal-stage6-custody-kyt-audit.pg17.mjs` (**PASS**), and `tests/rehearsal-stage7-backup-restore-and-ledger.pg17.mjs` (**PASS**).
- **Remaining Limitation:** Live commercial KYT vendor credentials (`KYT_SCREENING_API_KEY`), SLA, non-deprecated transaction verdicts across `BTC`/`ETH`/`BSC`/`TRON`, and paid provider decision remain externally unprovisioned (`onchainScreening = false`).

---

## 4. Commercial KYT Provider Comparison (Before Removing Blockers)

| Provider | Supported Chain Scope | Non-Deprecated Tx KYT & SLA | Commercial Terms / Free Tier Status | Readiness Note |
|---|---|---|---|---|
| **PublicAML (`intelapi.publicaml.org`)** | `BTC`, `ETH`, `BSC`, `TRON` (`LTC` missing) | `/v2/enrich` active for addresses; **`/v1/tx-enrich` emits `Deprecation: true`** | Free anonymous (`100/hr` `/v2`, `20/hr` `/v1/tx-enrich`); no paid self-serve SLA plan advertised | Current adapter fails closed; unsuitable alone for commercial tx finality while `/v1/tx-enrich` is deprecated and keyless. |
| **Chainalysis KYT** | `BTC`, `ETH`/ERC20, `BSC`/BEP20, `TRON`/TRC20, `LTC` | Full REST transfer/withdrawal KYT + continuous exposure alerts | Enterprise SaaS contract (no free tier; custom pricing) | Strongest multi-chain + `LTC` commercial replacement if approved & budgeted. |
| **TRM Labs** | `BTC`, `ETH`/ERC20, `BSC`/BEP20, `TRON`/TRC20, `LTC` | Real-time tx/address screening APIs + VASP/sanctions feeds | Enterprise SaaS contract (no free tier) | Viable enterprise commercial alternative across all chains. |
| **Elliptic / Merkle Science** | Major UTXO + EVM + TRON assets (plan-dependent) | Holistically scored tx + hop exposure with SLA | Enterprise SaaS contract (no free tier) | Viable enterprise commercial alternatives. |

---

## 5. Gate `B` Activation Checklist

Before changing `PRODUCTION_FUNDS_CAPABILITIES.onchainScreening = true`:
1. Provision commercial KYT vendor API credentials (`KYT_PROVIDER_NAME`, `KYT_SCREENING_API_URL`, `KYT_SCREENING_API_KEY`) under a documented commercial agreement permitting exchange/P2P custody screening.
2. Verify warning-free, non-deprecated transaction-level verdicts across `BTC`, `ETH`/`ERC20`, `BSC`/`BEP20`, and `TRON`/`TRC20` (and keep `LTC` disabled unless the chosen commercial provider explicitly certifies `LTC`).
3. Apply `20261216100000`, `20261217130000`, and `20261218130000` to production `eaiwgfxoiwxepinvcykg` so `onchain_kyt_screenings` and DB reorg/freshness triggers enforce policy atomically.


## Stage 8 Addendum — Free-Tier Provider Revalidation (2026-12-21)

- Rechecked the current PublicAML API documentation. The documented `POST /v2/enrich` endpoint is free, requires no signup or API key, and publishes coverage for BTC, ETH, BSC and TRON. Litecoin is not in the published coverage table. The current production aggregator uses the documented v2 address-enrichment path combined with independently verified transaction participants; the deprecated v1 transaction-enrichment helper is blocked in production.
- Rechecked GetBlock Crypto AML documentation: Litecoin address and transaction screening is supported, but checks consume the account's prepaid credit balance. This is not an eligible free-tier dependency.
- Rechecked MistTrack pricing: Litecoin is supported, but automated OpenAPI access is listed from $20/year. This is also outside the free-tier constraint.
- The absence of `KYT_SCREENING_API_KEY` alone is not a blocker for PublicAML's currently documented free endpoint. It remains optional for increased rate limits. It does not solve the absence of Litecoin coverage or provide a contractual uptime/SLA guarantee.
- Decision: retain `PRODUCTION_FUNDS_CAPABILITIES.onchainScreening = false`; keep Litecoin disabled for customer-fund movement; do not substitute a general blockchain explorer or a once-daily/manual free lookup for transaction-level KYT. Reopen only with independently verified coverage, current API contract, risk/sanctions tests and acceptable operational guarantees.
- No paid KYT account, prepaid credit, or subscription was activated.
