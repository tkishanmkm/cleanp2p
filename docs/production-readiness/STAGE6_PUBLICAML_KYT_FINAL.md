# WAYONES — Stage 6 Complete On-Chain KYT (`PublicAML`) Final Report

**Date:** 2026-12-18  
**Repository:** `tkishanmkm/cleanp2p` (`wayones/production-hardening-20261215`)  
**KYT Verdict:** **CODE HARDENED / `KYT NOT PRODUCTION VERIFIED` (COMMERCIAL KEY, SLA & NON-DEPRECATED TX COVERAGE REQUIRED)**  
**Source Release Flag:** `PRODUCTION_FUNDS_CAPABILITIES.onchainScreening = false`  
**Litecoin Status:** **`DISABLED`** (`KYT_PROVIDER_UNSUPPORTED_NETWORK`)

---

## 1. Authoritative OpenAPI `3.1.0` Specification Verification

Live specification saved cleanly in-repo and SHA-256 checksummed:
- **File:** [publicaml-openapi-2026-12-18.json](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/specs/publicaml-openapi-2026-12-18.json)
- **Title / Version:** `PublicAML Intelligence API Version 1.0.0` (`OpenAPI 3.1.0`, `446,605` bytes)
- **SHA-256:** `45176999a7a3efe4902093bcaadfb4acc637291ef070fe38c3cfd9ffe4ff2517`

### Endpoint Inventory & Truthful Capability Scope

| Endpoint | OpenAPI / Runtime Status | Chain Enum Verified | Role in WAYONES | Sufficient for Solo Approval? |
|---|---|---|---|---|
| `POST /v2/enrich` | Live, non-deprecated | `BTC`, `ETH`, `BSC`, `TRON` (`SOL` not supported in WAYONES) | Address & cluster risk, OFAC/sanctions (`axes.legal_status`), stablecoin freeze (`axes.asset_control`, `risk.breakdown.frozen_direct`), `PropagationRebuild` lower-bound warning | **No** for full deposit/tx verdict alone; **Required** address layer |
| `POST /v2/risk-path` | Live, non-deprecated | `bitcoin`, `ethereum`, `bsc`, `tron` | Ancestor/descendant hop provenance tracing, checks `propagation.status='rebuilding'`, `broken`/`too_long`/`unsupported`/`not_found`, `risk_partial`, `graph_partial`, `time_order` | Supplementary provenance gate (downgrades partial paths to `REVIEW`) |
| `POST /v2/risk-path/txs` | Live, non-deprecated | `bitcoin`, `ethereum`, `bsc`, `tron` | Underlying hop transactions (`txs_truncated`, `transfers_truncated`, `unread_reason`, `txs_unavailable`) | Supplementary provenance evidence |
| `POST /v1/transactions` | Live, non-deprecated | `bitcoin`, `ethereum`, `bsc`, `tron` | Raw graph edges between `[from, to]` + coverage telemetry (`gaps`, `unattributed_transfers`, `scored`) | **Never approves on its own** (raw edge list only) |
| `POST /v1/address-transactions` | Live, non-deprecated | `bitcoin`, `ethereum`, `bsc`, `tron` | Address history & matched counterparties + `nav_window.index_exhausted` + `coverage` | **Never approves on its own** (raw history only) |
| `POST /v1/swap-through` | Live, non-deprecated | `bitcoin`, `ethereum`, `bsc`, `tron` | DEX/swap beneficiary discovery (`swap_beneficiaries`, `participants`, `warnings`) | Supplementary DEX participant discovery |
| `POST /v1/tx-enrich` | OpenAPI `deprecated=undefined`; runtime HTTP emits **`Deprecation: true`** | `bitcoin`, `ethereum`, `bsc`, `tron` | Full tx verdict (`economics`, `risk.decision`, `risk.tx_risk_score`, `transfers`, `participants`) | Current tx-level adapter; strictly tracked via `deprecatedEndpointDetected` & `strictNonDeprecatedTxApproval` |

---

## 2. Stage 6 KYT Implementation Summary

- **Evidence Aggregator (`src/lib/compliance/publicaml-evidence-aggregator.ts`):**
  - Implements canonical outcomes **`APPROVED | REVIEW | BLOCKED | UNAVAILABLE`** mapped fail-closed (`BLOCKED > UNAVAILABLE > REVIEW > APPROVED`).
  - Handles `PropagationRebuild` (`propagation.status === 'rebuilding' || propagation.complete === false` on both `/v2/enrich` and `/v2/risk-path`) explicitly as lower-bound scores -> never `APPROVED` (`REVIEW`).
  - Rejects `maintenance.active === true`, missing/unknown/`not_found` entities, `risk.scored === false`, null/malformed scores, missing block numbers, hash/chain/focus/tokenContract mismatches, truncated transfers (`txs_truncated`), degraded responses, and omitted UTXO senders (`KYT_TRANSACTION_PARTIAL_UTXO_SET`).
  - Flags HTTP `Deprecation: true` headers (`deprecatedEndpointDetected`) and escalates deprecated tx approvals to `REVIEW` when `strictNonDeprecatedTxApproval: true`.
  - Protects upstream & worker stability via bounded concurrency semaphore (`max 4` in-flight requests), bounded HTTP `429 Retry-After` and `5xx` retries, 5-failure circuit breaker (`30s` cooldown -> `KYT_CIRCUIT_BREAKER_OPEN`), `8s`/`12s` timeouts, `redirect: 'error'`, and SHA-256 raw response hashing (`rawResponseSha256`) without storing sensitive customer PII.
- **Worker & Database Reorg / Freshness Enforcement:**
  - `src/lib/compliance/onchain-kyt-screening.ts`: routes `screenOnchainOperation` through the Stage 6 aggregator with bounded TTL freshness caching + single-flight deduplication and exposes `providerContractVersion`, `rawResponseSha256`, `warnings`, `partialEvidence`, `deprecatedEndpointDetected`, `blockHash`, `tokenContract`, and `expiresAtIso`.
  - `src/jobs/confirmationsWorker.ts`: stores `block_hash`, `token_contract`, `canonical_outcome`, `raw_response_sha256`, `warnings`, and `expires_at` on `onchain_kyt_screenings` and checks `sameBlockHash && notExpired && canonicalOk` before trusting a cached KYT approval across confirmations (protecting against same-height chain reorganizations).
  - `src/jobs/withdrawalWorker.ts`: upgrades `resolveApprovedWithdrawalKytId()` to enforce 15-minute freshness, canonical `'APPROVED'` status, and automatic worker re-screening into `onchain_kyt_screenings` when stale.
  - `src/jobs/sweeperWorker.ts` & `src/lib/services/withdrawalService.ts`: persist extended Stage 6 KYT audit metadata (`raw_response_sha256`, `canonical_outcome`, `warnings`, `partial_evidence`, `deprecated_endpoint_detected`, `expires_at`) and enforce sweep KYT freshness.
  - `supabase/migrations/20261218130000_kyt_evidence_audit_and_signer_intent_binding.sql`: extends `public.onchain_kyt_screenings`, adds `trg_guard_onchain_deposit_credit_stage6_reorg` (`STAGE6_KYT_BLOCK_HASH_OR_EXPIRY_GATE_FAILED` on same-height reorg block-hash mismatch or expired evidence), and adds `trg_guard_custody_signer_ops_fresh_approved_kyt` on `public.custody_signer_operations`.

---

## 3. Remaining Blockers Before Enabling `onchainScreening = true`

1. **No Provisioned Commercial `KYT_SCREENING_API_KEY` or Commercial SLA on Render:** Current anonymous quotas (100 addr/hr, 20 heavy/hr) are strictly unsuitable for live P2P/custody volume.
2. **Upstream `/v1/tx-enrich` Runtime `Deprecation: true` Header:** Until PublicAML documents a non-deprecated replacement tx-verdict endpoint (or provides a commercial contractual SLA confirming non-sunset coverage) and clean live TX fixtures pass warning-free under commercial terms, commercial funds release must stay locked.
3. **Litecoin (`LTC`) Exclusion:** PublicAML schema lacks `litecoin` coverage; Litecoin must remain disabled (`LTC_CUSTODY_SIGNING_DISABLED`) unless an independent KYT vendor covering LTC is integrated and verified.
4. **Database Rollout Pending on Production (`eaiwgfxoiwxepinvcykg`):** `20261216100000`, `20261217130000`, and `20261218130000` remain unapplied to production (`339` applied migrations; `onchain_kyt_screenings` absent in production).
