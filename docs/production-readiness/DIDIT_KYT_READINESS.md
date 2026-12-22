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
