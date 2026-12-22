# Didit KYT Readiness ? 2026-12-21

## Current connected account observations

- Live application has the Transactions product enabled.
- The API key and application ID are configured in the Render environment by name; secret values were not read.
- The Didit account reports $10 monthly free credit, no automatic refill and no payment method.
- Current usage is zero recorded transactions. The transaction rule list is empty. The existing KYC webhook is disabled and has zero deliveries.
- Account pricing reports $0.15 per crypto AML screening and $0.001 per monitored transaction. Four participant screens are capped at $0.604 per operation in code. The free credit is shared with KYC workflows and is not a scalable commercial capacity guarantee.

## Implemented source contract

- src/lib/didit-config.ts exposes a separate KYT configuration gate so disabling Didit KYC does not silently enable or disable on-chain screening.
- src/lib/compliance/onchain-kyt-screening.ts now routes Litecoin requests to Didit's managed transaction API when both explicit flags are true. Inbound deposits require the exact verified transaction hash, receiving address and block evidence. Pre-transfer withdrawals and sweeper refreshes screen every participant address, with a four-address hard cap.
- The adapter accepts only the Merkle Science provider result for LTC and requires exact hash/address binding, numeric risk score, severity and explicit sanctions result. It applies the existing risk policy and fails closed on missing provider output, duplicate IDs, rate limits, provider errors or depleted credit.
- DIDIT_KYT_ENABLED=false and DIDIT_KYT_PROVIDER_CONFIGURED=false are the safe defaults. Production funds capability remains source-controlled onchainScreening=false.

## Not verified / release blockers

1. Managed screening provider preferences have not been independently verified in the Didit console.
2. No live LTC test has been submitted; no billable live API call was made during this work. The adapter uses synchronous provider_results and does not rely on a webhook for the immediate decision.
3. The transaction product has no configured rules. The adapter evaluates provider screening results itself; rule-based transaction status is not relied upon.
4. Free credit is limited and shared with identity verification. The app must fail closed when credit is exhausted; no top-up or paid plan is authorized.
5. Production KYT remains unreleased until provider preferences, a controlled live test, coverage, latency and SLA are independently verified.

No secrets, customer addresses, transaction identifiers or personal KYC data are included in this report.


## 2026-12-22 implementation correction

- The shared source-controlled on-chain screening interlock now runs before provider selection, so the Didit LTC adapter cannot be reached in production while onchainScreening=false even if both Didit KYT env flags are set.
- LTC deposit evidence is required to be a UTXO proof and must exactly match the transaction hash, block number/hash, deposit address and complete independently verified participant set. The confirmation worker now labels Litecoin evidence correctly.
- A local migration, 20261222100000_litecoin_didit_kyt_deposit_credit_gate.sql, allows the database deposit-credit triggers to accept Didit only for LTC/LTC and only with pinned Didit policy/contract versions, APPROVED canonical outcome, SHA-256 response digest and unexpired evidence. Other networks remain PublicAML-only. This migration is not applied to production and does not enable LTC.
- Risk mapping is aligned to the provider's categories: sanctions/prohibited categories block; stolen funds/ransomware/high-risk exchange or jurisdiction require review.
- Local Didit suite: 46/46 passed after these changes. The separate UTXO and migration contract tests also passed. Full production-hardening suite and final typecheck are being rerun; PG17 database execution remains unverified due the Windows Administrator-token limitation.
- LTC still cannot move funds: asset/network disabled, global on-chain screening release false, Didit flags off, no live LTC response verified, and Rust custody signer / policy attestor retain explicit LTC mainnet blocks. No production configuration or database mutation occurred.


Didit response handling follows the documented distinction between wallet_sanctioned (the wallet itself attributed to sanctions) and sanctions_hit (which can also mean exposure through counterparties). Exposure-only sanctions therefore go to manual review; direct wallet attribution blocks. The adapter requires both booleans and fails unavailable if either is missing.


Didit requires custom_values.aml_screening_status=COMPLETED before a result can be accepted; APPROVED transaction status alone is insufficient. Didit's documented automatic transaction-hash retries cover Ethereum, BNB Chain, Polygon, Base, Arbitrum, Optimism and Tron, not Litecoin. An unindexed LTC hash therefore remains unavailable/uncredited until a later explicit screening attempt returns COMPLETED.


The adapter reads the canonical sanctions booleans from the transaction response custom_values (wallet_sanctioned and sanctions_hit), requires them to be present, and rejects disagreement with provider_results payload sanctions_hit. It does not infer direct wallet sanctions from exposure-only sanctions_hit.


## LTC open-source option review

- GraphSense is the credible open-source Litecoin analytics candidate (MIT licensed, LTC adapter available), but it is an investigation/analytics stack, not a free hosted commercial KYT feed. Its current production reference uses one master plus eight worker nodes with 256 GB RAM per node, Cassandra/Spark, and large NVMe storage; address/entity attribution is driven by TagPacks. This is not deployable on the project's free-tier budget and does not supply a free sanctions/attribution SLA. It is not substituted for Didit.
- Didit managed crypto screening explicitly lists LTC support at $0.15 per screening. Its connected-provider rate is $0.02 per screening only when Wayones supplies an existing commercial provider key. The connected Didit account currently has $10 credit, but the provider preference must still be verified as Merkle Science before a live test; no screening transaction was created during this audit.
- Didit does not automatically retry unindexed LTC transaction hashes. The application requires COMPLETED status and keeps deposits uncredited on PENDING/FAILED/unindexed results; a later worker attempt must obtain a new completed screening before credit.
