# WAYONES — Current KYT Transaction-Screening Remediation

**Date:** 2026-12-19  
**Branch:** `wayones/full-app-production-closure-20261219`  
**Current code snapshot:** `0f6a25c29eaa3539367d20ef9ff1da17c5f79215`  
**Production changes:** None. All live checks in this remediation were read-only/provider HTTP requests.

## Decision

**The production code path no longer relies on PublicAML's deprecated `/v1/tx-enrich` transaction-verdict endpoint. PublicAML's currently listed `/v1/address-transactions` route is also flagged deprecated in live responses; it is accepted only as review evidence while no Sunset date exists. The KYT release capability remains disabled.**

The new production composition uses current PublicAML address history plus participant enrichment. It is intentionally not described as a contractual or independently certified transaction-monitoring service. Provider terms, service-level commitment, production data coverage, and controlled clean transaction validation remain release requirements.

## Implementation

Added `src/lib/compliance/publicaml-transaction-history.ts`, integrated into `screenTransactionWithEvidenceAggregator` for `NODE_ENV=production`.

For a transaction that requires full screening, the adapter:

1. Calls `POST /v1/address-transactions` for the transaction's focus address and supported chain.
2. Requires the provider response address and chain to exactly match the requested subject.
3. Finds the exact transaction hash and verified block number in the address history.
4. Requires the transfer direction to match deposit (incoming) or withdrawal/sweep (outgoing). It does not accept a direction-only fallback when explicit from/to endpoints are supplied.
5. Validates the configured token contract when the transaction is a token transfer.
6. Checks history coverage/degraded/warning indicators and rejects incomplete or deprecated endpoint responses.
7. Builds the transaction participant set from observed endpoints/counterparties and requires every independently expected counterparty to be present.
8. Calls `POST /v2/enrich` for every participant in one bounded batch (maximum 100) and requires complete, scored records with known risk levels.
9. Blocks sanctions / relevant USDT issuer-freeze signals and critical exposure; escalates elevated exposure, non-USDT freeze ambiguity, and high-risk identity categories to review.
10. Returns a normalized transaction evidence response to the existing policy/audit pipeline. Raw history edges are never used as a clean risk score by themselves.

Missing transaction history, wrong hash/block/focus/token, unknown or unscored participants, missing entities, history gaps, degraded responses, rate limits, provider errors, malformed data, a published Sunset header, and unsupported chains fail closed. A `Deprecation: true` response without a Sunset date can contribute to manual review only; it cannot clear the production KYT gate.

The direct legacy `screenPublicAmlTransaction()` wrapper refuses production use of `/v1/tx-enrich`. That deprecated endpoint remains only in isolated non-production fixtures for historical compatibility. Production calls take the new history-plus-enrichment branch.

## Current PublicAML evidence

- The current API documents address enrichment and address history for Bitcoin, Ethereum, BNB Smart Chain, and TRON. Litecoin is not supported by this provider mapping and remains unavailable.
- A live request to `/v2/enrich` for PublicAML's known sanctions fixture returned the matching Ethereum address, numeric risk score 100, critical risk, a sanctions classification, and an issuer-freeze classification. This confirms endpoint reachability and parsing of a known adverse fixture; it is not a clean customer-wallet attestation.
- A live `/v1/address-transactions` request for the same public fixture returned transaction-history rows with transaction hashes, block numbers, direction, sender/recipient and counterparty fields. The response had `has_more=true`. The live adapter run also detected the endpoint's `Deprecation: true` response marker. The API still lists this v1 route but recommends v2; no v2 address-history equivalent or published Sunset date was found. The raw endpoint does not return a clean AML transaction verdict; participant enrichment is performed separately, and a deprecation marker without a Sunset date forces `REVIEW`.
- No controlled, known-clean live deposit or withdrawal transaction was verified end-to-end through history matching and participant enrichment in this run.
- No published contractual SLA, signed service agreement, independent assurance report, provider escalation commitment, or guaranteed completeness/freshness for all production graph paths has been established from this integration work. Public API reachability is not provider-grade operational assurance. The live v1 deprecation marker also means the history path is not eligible for an automatic production approval.

## Verification

- New focused adapter tests: **5/5 passed**.
- Existing PublicAML adapter and Stage 6 adversarial tests plus new tests: **19/19 passed**.
- Full `bun run test:production-hardening`: **passed, exit code 0, 51.36 seconds**. The run included the new adapter suite, custody/KYT policy, deposit credit gate, release interlocks, worker configuration, MFA and P2P security suites.
- Full TypeScript project check was invoked after pulling the branch and emitted no TypeScript diagnostics. The terminal output did not expose a separate exit-code line for that command; the full production-hardening script itself exited 0.
- A live sanctions fixture request succeeded as noted above. This is not equivalent to a live clean transaction approval, full coverage, or an SLA.

## Production state and release limits

The current branch keeps `PRODUCTION_FUNDS_CAPABILITIES.onchainScreening=false`. Production's `onchain_kyt_screenings` table had zero rows during the read-only audit. The live Render service is still deployed from the older `main` branch and does not contain this code. Production migration reconciliation is not complete.

Do not enable on-chain screening or deposits, sweeps, withdrawals, or any other funds movement on the strength of these tests alone. Before release, obtain controlled real-chain fixtures for each enabled chain, test incoming and outgoing transfers (including token contracts and multi-input UTXO transactions), verify address-history completeness/pagination and sanctions feed freshness, validate timeout/rate-limit behavior and alerting, and establish acceptable provider terms/operational support. Keep Litecoin disabled until a separate KYT provider and its coverage are validated.

No production SQL, environment, secret, deployment, worker, schedule, custody key, wallet, balance, or release-flag changes were made.
