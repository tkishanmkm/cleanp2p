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
    3. **Quota limit without key:** PublicAML `/v2/enrich` is free/keyless (100 address units/hour/IP); heavy graph/history endpoints have a 20-unit/hour/IP anonymous bucket. An optional free Basic Key raises the documented quota to 2,000 units/hour/key. Missing `KYT_SCREENING_API_KEY` is a throughput limitation, not a configuration blocker.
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
- **LTC & Release Gate Status:** Litecoin (`LTC`) now has a Didit-managed KYT adapter in source, but remains **disabled (`BLOCKED`)** until managed screening configuration and a live response are independently verified. The PublicAML legacy `/v1/tx-enrich` endpoint remains deprecated, and `PRODUCTION_FUNDS_CAPABILITIES.onchainScreening` remains **`false`**.

---

## 4. Stage 6 Addendum — Complete PublicAML Evidence Aggregator & Reorg Block-Hash Binding (2026-12-18)

- **Detailed Stage 6 KYT Report:** [STAGE6_PUBLICAML_KYT_FINAL.md](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/STAGE6_PUBLICAML_KYT_FINAL.md)
- **Verified Live OpenAPI `3.1.0` Spec Saved:** [publicaml-openapi-2026-12-18.json](file:///C:/Users/theki/wayones-release-audit-20261215/docs/production-readiness/specs/publicaml-openapi-2026-12-18.json) (`SHA256 = 45176999a7a3efe4902093bcaadfb4acc637291ef070fe38c3cfd9ffe4ff2517`).
- **Complete Evidence Aggregator (`src/lib/compliance/publicaml-evidence-aggregator.ts`):** Handles `/v2/enrich` (including `PropagationRebuild` lower-bound escalation to `REVIEW`), `/v2/risk-path` (`broken`/`too_long`/`unsupported`/`not_found`/`txs_truncated`), `/v1/swap-through` beneficiaries, raw-edge non-approval enforcement (`/v1/transactions` & `/v1/address-transactions`), HTTP `Deprecation: true` tracking, token-contract checks on tx transfers, `429 Retry-After` backoff, 4-concurrency semaphore, and 5-failure circuit breaker.
- **Reorg & Stale KYT Database Gate:** `20261218130000_kyt_evidence_audit_and_signer_intent_binding.sql` + `confirmationsWorker.ts` enforce exact `block_hash` matching across chain confirmations + `expires_at` bounds (`STAGE6_KYT_BLOCK_HASH_OR_EXPIRY_GATE_FAILED`), while `withdrawalWorker.ts` and `sweeperWorker.ts` enforce 15-minute freshness before signing.
- **Verdict Unchanged:** **`KYT NOT PRODUCTION VERIFIED`** (`onchainScreening = false`; a clean end-to-end live screening and independent provider readiness review remain required. PublicAML key is optional; no contractual SLA is published).

## Stage LXXXV — KYT runtime gate and provider environment refresh (2026-12-20, read-only)

- Current source-controlled production capability `onchainScreening=false`; it cannot be overridden by Render variables. The main `screenOnchainOperation` path delegates to the v2 PublicAML evidence aggregator, but returns unavailable before a provider request while the source gate is closed.
- The older direct `/v1/tx-enrich` transaction helper is explicitly blocked in production with `KYT_TX_ENRICH_DEPRECATED_PRODUCTION_BLOCKED`; it must not be treated as commercial transaction screening. The v2 aggregator requires evidence-complete participant screening and fails closed on unsupported/partial/deprecated provider results.
- The v2 aggregator reads `KYT_SCREENING_API_KEY` optionally. PublicAML documents keyless `/v2/enrich`; a free Basic Key only raises throughput. Render has `KYT_PROVIDER_NAME` and `KYT_SCREENING_API_URL`, but no direct key variable.
- PublicAML does not provide verified Litecoin graph coverage. A separate Didit-managed LTC adapter is now implemented, but it remains disabled until managed provider configuration and a live result are independently verified; do not claim LTC screening availability.
- KYT gate cannot be released until a currently supported contract and commercial SLA are verified, authenticated API key is configured, EVM/BTC/TRON chain-specific participant coverage is tested, LTC is either contractually covered or excluded from financial operations, transaction screening evidence is complete, and production trigger/worker interlocks pass.
- No KYT provider setting, credential, release flag, production SQL, Render deployment or financial operation was changed. Mainnet remains NOT READY.
## Stage LXXXVI — current KYT release boundary after hosted PG17 pass (2026-12-20)

Hosted PG17 passing the disposable matrix does not validate a commercial KYT account or enable production screening. Source `onchainScreening=false` remains hard-coded in `PRODUCTION_FUNDS_CAPABILITIES` and cannot be enabled by environment variable.

The production aggregator uses PublicAML v2 enrichment combined with independently chain-verified transaction/participant evidence. The legacy direct `/v1/tx-enrich` helper refuses production calls. Render has `KYT_PROVIDER_NAME` and `KYT_SCREENING_API_URL`, but no `KYT_SCREENING_API_KEY`; no provider credential values were read. The new Didit LTC adapter is fail-closed and gated by DIDIT_KYT_ENABLED plus DIDIT_KYT_PROVIDER_CONFIGURED; neither flag is enabled in production and no live provider response has been verified. No commercial SLA or verified PEP/sanctions source coverage is claimed.

Do not release the gate until supported endpoint/API contract, account/SLA, authenticated credentials, chain-specific coverage, transaction evidence, block reorg behavior, LTC treatment and sanctions/freeze screening have external evidence and production tests.
## Stage LXXXVIII — PublicAML evidence quality and sanctions precedence (2026-12-20)

Recent KYT hardening is based on the repository's pinned PublicAML v2 OpenAPI reference (`specs/publicaml-openapi-2026-12-18.json`):

- `not_found`, `risk.scored=false`, `in_graph=false`, `scope=direct_only`, and `scope=graph_partial` are not clean/complete risk evidence. They cannot automatically approve a deposit, withdrawal or sweep.
- `label_store_unavailable` and graph-store degradation (`rocksdb_*`) fail closed as UNAVAILABLE. Unknown per-entity degradation also fails closed.
- `label_store_partial` is documented as display-only (labels/counterparty names); it does not invalidate a complete scored risk result or requested attribution axes. It now produces a warning only, with no `partialEvidence` flag.
- A confirmed legal sanctions axis, matching USDT/Tether issuer freeze, severe/critical risk, or score >=90 is checked before incomplete-data exits. A definitive block therefore remains BLOCKED even if graph metadata or another backing store is incomplete.
- An axis with `basis=community_claim` is explicitly unconfirmed and `affects_score=false`. It is not a definitive sanctions/freeze match; it forces human REVIEW. This prevents an unsupported community allegation becoming a false-positive sanctions block while still preventing silent approval.
- `legal_status` and `asset_control` keys must both be present in the response when axes are requested; explicit null means no attributed claim, missing key means incomplete evidence.

Verification: PublicAML-specific chain-verified/Stage6/history tests 17/17 pass; full `npm run test:production-hardening` pass, exit 0 (54.98 seconds); TypeScript typecheck pass; source diff check pass.

This code-level hardening does not release the production KYT gate. `onchainScreening` remains false; PublicAML keyless `/v2/enrich` is available for BTC/ETH/BSC/TRON but has no contractual SLA; a free key is optional for higher throughput. Litecoin has a Didit managed adapter but no free recurring coverage and remains disabled/unverified; production screening remains fail-closed.

## 2026-12-21 - Didit-managed Litecoin KYT adapter (code complete, provider gate closed)

- Read-only Didit account inspection confirmed the live application has the Transactions product enabled, an API key/application ID configured, a $10 monthly free credit, no automatic refill and no payment method. No credential values were read. The application currently has zero transaction rules, zero recorded transactions and its existing KYC webhook is disabled; no webhook change was made.
- Didit's managed crypto screening documentation lists LTC among supported networks. Account pricing currently reports $0.15 per crypto AML screening plus $0.001 per monitored transaction. Four address screens are the code-level maximum per operation ($0.604 including transaction-monitoring events); larger participant sets fail closed before any provider call.
- Added screenDiditLtcOperation in src/lib/compliance/onchain-kyt-screening.ts. It sends exact LTC transaction hashes with the verified receiving address for inbound deposits, and destination/source wallet addresses for pre-transfer withdrawals and sweep refreshes. It requires a matching Merkle Science provider result for LTC, exact transaction hash or wallet address, a scored result, and an explicit boolean sanctions result. A directly sanctioned wallet (wallet_sanctioned=true) and terrorist-financing/child-exploitation categories block; sanctions exposure without direct wallet attribution (sanctions_hit=true, wallet_sanctioned=false), stolen funds, ransomware, high-risk exchange/jurisdiction and explicit is_high_risk factors require manual review; missing, malformed, duplicate, rate-limited, unauthorized or credit-exhausted responses fail closed.
- Added separate DIDIT_KYT_ENABLED and DIDIT_KYT_PROVIDER_CONFIGURED gates. Both default to false; they are not set in Render. The existing source-controlled PRODUCTION_FUNDS_CAPABILITIES.onchainScreening remains false, so production cannot invoke this adapter yet. No billable live test was sent.
- Remaining verification: confirm managed provider preferences in the Didit Business Console, run a controlled live LTC test within the free credit, verify the synchronous provider_results payload and transaction-status behavior, then obtain an independent KYT coverage/SLA review. Until then LTC deposits/withdrawals remain blocked in production.

References: Didit crypto screening network and request contract: https://docs.didit.me/hi/transaction-monitoring/aml-screening ; response/provider-results schema: https://docs.didit.me/transaction-monitoring/response-schema ; transaction monitoring quickstart and duplicate-ID behavior: https://didit.me/blog/real-time-transaction-monitoring/ .


## 2026-12-22 - Didit LTC credit-gate compatibility and evidence binding (local, not deployed)

- Fixed the central KYT production interlock so it is enforced before provider dispatch for every network, including Didit's Litecoin adapter. DIDIT_KYT_ENABLED and DIDIT_KYT_PROVIDER_CONFIGURED are configuration attestations only; they cannot override PRODUCTION_FUNDS_CAPABILITIES.onchainScreening=false.
- Corrected confirmationsWorker.ts to identify both BTC and LTC transaction proofs as UTXO_CANONICAL_TRANSACTION_AND_OUTPUT (the LTC branch previously fell through to the EVM evidence type).
- Hardened the Didit LTC post-transfer path to bind the verified evidence method, exact tx hash, block number, block hash, receiving address, token contract and complete participant-address set before it contacts Didit. Mismatches return UNAVAILABLE without a provider call.
- Added migration 20261222100000_litecoin_didit_kyt_deposit_credit_gate.sql. It changes the base deposit-credit trigger and Stage 6 reorg/expiry trigger to use one network-specific provider selector: PublicAML remains required for non-LTC networks; LTC/LTC can use only Didit with the pinned policy version, provider contract version, APPROVED canonical outcome, SHA-256 response digest and unexpired evidence. It preserves exact transaction/block/focus-address binding and does not enable the LTC asset/network.
- Risk categories now follow Didit's documented semantics: sanctioned / prohibited categories block; stolen funds and ransomware are high-risk review signals rather than being mislabeled as sanctions; high-risk exchange/jurisdiction and gambling categories also require review.
- The migration and code changes are local only. The migration has NOT been applied to production because the production migration crosswalk/rehearsal remains incomplete. PostgreSQL 17 execution is still pending; the current Windows Administrator token prevents the local PG17 harness from starting.
- LTC remains unavailable in production: the asset/network registry is still disabled, onchainScreening=false, Didit KYT flags are not enabled, no live LTC screening response has been verified, and the custody signer/attestor still explicitly prohibit LTC mainnet signing. No deposit, withdrawal, sweep, signer, Didit setting, Render environment or production database was changed.
- Local regression coverage added for the global KYT interlock, UTXO evidence identity, Didit category mapping and both database credit triggers.


Didit response handling follows the documented distinction between wallet_sanctioned (the wallet itself attributed to sanctions) and sanctions_hit (which can also mean exposure through counterparties). Exposure-only sanctions therefore go to manual review; direct wallet attribution blocks. The adapter requires both booleans and fails unavailable if either is missing.


Didit requires custom_values.aml_screening_status=COMPLETED before a result can be accepted; APPROVED transaction status alone is insufficient. Didit's documented automatic transaction-hash retries cover Ethereum, BNB Chain, Polygon, Base, Arbitrum, Optimism and Tron, not Litecoin. An unindexed LTC hash therefore remains unavailable/uncredited until a later explicit screening attempt returns COMPLETED.


The adapter reads the canonical sanctions booleans from the transaction response custom_values (wallet_sanctioned and sanctions_hit), requires them to be present, and rejects disagreement with provider_results payload sanctions_hit. It does not infer direct wallet sanctions from exposure-only sanctions_hit.


## LTC open-source option review

- GraphSense is the credible open-source Litecoin analytics candidate (MIT licensed, LTC adapter available), but it is an investigation/analytics stack, not a free hosted commercial KYT feed. Its current production reference uses one master plus eight worker nodes with 256 GB RAM per node, Cassandra/Spark, and large NVMe storage; address/entity attribution is driven by TagPacks. This is not deployable on the project's free-tier budget and does not supply a free sanctions/attribution SLA. It is not substituted for Didit.
- Didit managed crypto screening explicitly lists LTC support at $0.15 per screening. Its connected-provider rate is $0.02 per screening only when Wayones supplies an existing commercial provider key. The connected Didit account currently has $10 credit, but the provider preference must still be verified as Merkle Science before a live test; no screening transaction was created during this audit.
- Didit does not automatically retry unindexed LTC transaction hashes. The application requires COMPLETED status and keeps deposits uncredited on PENDING/FAILED/unindexed results; a later worker attempt must obtain a new completed screening before credit.


## 2026-12-22 PublicAML free-tier and LTC cost correction

- Current PublicAML documentation confirms the v2 address-enrichment API is free, needs no key or signup, and has no paid tier. Anonymous `/v2/enrich` is documented at 100 address units/hour/IP; an optional free Basic Key raises the published quota to 2,000 units/hour/key. The connected Render service's missing `KYT_SCREENING_API_KEY` is therefore not a hard integration blocker.
- PublicAML's current published chain coverage is BTC, ETH, BNB/BSC and TRON (Solana labels only); it does not cover Litecoin. The existing adapter uses the free v2 enrichment + chain-verified participant evidence. The deprecated `/v1/tx-enrich` path remains blocked in production.
- Didit managed crypto screening lists LTC support at USD 0.15 per screening. The connected account has USD 10 credit, but this is not a free recurring plan; its provider preference must be verified as Merkle Science before a live test. LTC remains disabled under the free-only constraint.
- GraphSense is MIT-licensed and supports Litecoin, but its documented self-host architecture requires a Spark/Cassandra cluster (one master plus eight workers in its reference deployment) and manually managed TagPacks; it is not a free-tier hosted KYT/sanctions feed and is not adopted.
- PublicAML is an informational risk signal, not legal compliance certification or a contractual SLA. Do not claim regulatory AML compliance based solely on this free provider.


Live read-only PublicAML keyless smoke test (2026-12-22): POST /v2/enrich using a published public sanctions fixture (Ethereum) returned score 100.0, CRITICAL, legal_status=sanction, label Lazarus Group without an API key. This verifies endpoint reachability and a known sanctions classification only; it does not verify clean-address behavior, LTC coverage, transaction-history completeness, or a production clean-deposit flow. No user wallet was queried and no funds or production settings were touched.
