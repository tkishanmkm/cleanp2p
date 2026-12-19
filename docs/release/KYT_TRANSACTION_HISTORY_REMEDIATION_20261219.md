# WAYONES — Current KYT Transaction-Screening Remediation

**Date:** 2026-12-19  
**Branch:** `wayones/full-app-production-closure-20261219`  
**Branch head at this update:** `73a4788b3e985893bfc068c5baa8dc569eb53eab`  
**Production changes:** None. All live checks in this remediation were read-only/provider HTTP requests.

## Decision

**The production code path no longer relies on PublicAML's deprecated `/v1/tx-enrich` transaction-verdict endpoint. PublicAML's currently listed `/v1/address-transactions` route is also flagged deprecated in live responses; it is accepted only as review evidence while no Sunset date exists. The KYT release capability remains disabled.**

The new production composition uses the currently published PublicAML address-history endpoint plus participant enrichment. The current endpoint reference documents `next_cursor` pagination; each page is capped at 100, the adapter follows the cursor only as far as needed to close the target transaction's contiguous transfer group, and it rejects missing/repeated cursors or exhaustion of its ten-page budget. It is intentionally not described as a contractual or independently certified transaction-monitoring service. Provider terms, service-level commitment, production data coverage, and controlled clean transaction validation remain release requirements.

## Implementation

Added `src/lib/compliance/publicaml-transaction-history.ts`, integrated into `screenTransactionWithEvidenceAggregator` for `NODE_ENV=production`.

For a transaction that requires full screening, the adapter:

1. Calls `POST /v1/address-transactions` for the transaction's focus address and supported chain using the provider's maximum page size of 100.
2. Follows the response `next_cursor` until the target transaction's contiguous transfer group is complete, with a hard limit of 10 pages (1,000 records); missing/repeated cursors and an exhausted page budget fail closed.
3. Requires every provider response address and chain to exactly match the requested subject.
4. Finds the exact transaction hash and verified block number in the address history across the completed pages.
5. Requires the transfer direction to match deposit (incoming) or withdrawal/sweep (outgoing). It does not accept a direction-only fallback when explicit from/to endpoints are supplied.
6. Validates the configured token contract when the transaction is a token transfer.
7. Checks history coverage/degraded/warning indicators and rejects incomplete responses or any response carrying a Sunset header. A live `Deprecation: true` marker without Sunset is preserved for manual review only.
8. Builds the transaction participant set from observed endpoints/counterparties and requires every independently expected counterparty to be present.
9. Calls `POST /v2/enrich` for every participant in one bounded batch (maximum 100) and requires complete, scored records with known risk levels.
10. Blocks sanctions / relevant USDT issuer-freeze signals and critical exposure; escalates elevated exposure, non-USDT freeze ambiguity, and high-risk identity categories to review.
11. Returns a normalized transaction evidence response to the existing policy/audit pipeline. Raw history edges are never used as a clean risk score by themselves.

Missing transaction history, wrong hash/block/focus/token, unknown or unscored participants, missing entities, history gaps, degraded responses, rate limits, provider errors, malformed data, a published Sunset header, missing/repeated cursors, a 10-page bound exhaustion, and unsupported chains fail closed. A `Deprecation: true` response without a Sunset date can contribute to manual review only; it cannot clear the production KYT gate.

The direct legacy `screenPublicAmlTransaction()` wrapper refuses production use of `/v1/tx-enrich`. That deprecated endpoint remains only in isolated non-production fixtures for historical compatibility. Production calls take the new history-plus-enrichment branch.

## Current PublicAML evidence

- The current API documents address enrichment and address history for Bitcoin, Ethereum, BNB Smart Chain, and TRON. Litecoin is not supported by this provider mapping and remains unavailable.
- A live request to `/v2/enrich` for PublicAML's known sanctions fixture returned the matching Ethereum address, numeric risk score 100, critical risk, a sanctions classification, and an issuer-freeze classification. This confirms endpoint reachability and parsing of a known adverse fixture; it is not a clean customer-wallet attestation.
- A live `/v1/address-transactions` request for the same public fixture returned transaction-history rows with transaction hashes, block numbers, direction, sender/recipient and counterparty fields. The response had `has_more=true`. Current API reference specifies cursor paging through `next_cursor` and a page limit of 100; the adapter now follows cursors only until the exact transaction's transfer group is closed, bounded to 10 pages. The live adapter run also detected the endpoint's `Deprecation: true` response marker. The API still lists this v1 route but recommends v2; no v2 address-history equivalent or published Sunset date was found. The raw endpoint does not return a clean AML transaction verdict; participant enrichment is performed separately, and a deprecation marker without a Sunset date forces `REVIEW`.
- A combined live end-to-end adverse fixture succeeded: exact public transaction hash and block matched, the focus address and sender were both scored by `/v2/enrich`, the focus address was identified as sanctioned, and the transaction composition returned `BLOCK` / critical / score 100. The response carried `Deprecation: true` without Sunset, which means the aggregator still forces manual review for non-blocked transactions.
- A follow-up request for a high-activity public Binance sample address timed out at the 20-second client bound; it was not retried. No controlled, known-clean live deposit or withdrawal transaction was verified end-to-end through history matching and participant enrichment in this run.
- No published contractual SLA, signed service agreement, independent assurance report, provider escalation commitment, or guaranteed completeness/freshness for all production graph paths has been established from this integration work. Public API reachability is not provider-grade operational assurance. The live v1 deprecation marker also means the history path is not eligible for an automatic production approval.

## Verification

- New focused adapter tests: **7/7 passed**, including cursor-boundary completion, absent/repeated cursor rejection, and the 10-page cap.
- Existing PublicAML adapter and Stage 6 adversarial tests plus the new pagination/deprecation tests: **21/21 passed** on the latest focused run.
- Full `bun run test:production-hardening` after the cursor-pagination implementation and Stage 7 reason-code alignment: **passed, exit code 0, 59.62 seconds**. This final run includes the updated seven-test adapter group (21/21 aggregate PublicAML tests), custody threshold/MPC, remote attestor/mTLS, worker, KYT deposit-credit, P2P and MFA/TOTP suites.
- Full TypeScript project check completed with exit code 0 after cursor-pagination changes; `git diff --check` passed, the local branch was clean at the tested commit, and the final full production-hardening command completed exit 0.
- A live sanctions fixture request succeeded as noted above. This is not equivalent to a live clean transaction approval, full coverage, or an SLA.

## Production state and release limits

The current branch keeps `PRODUCTION_FUNDS_CAPABILITIES.onchainScreening=false`. Production's `onchain_kyt_screenings` table had zero rows during the read-only audit. The live Render service is still deployed from the older `main` branch and does not contain this code. Production migration reconciliation is not complete.

Do not enable on-chain screening or deposits, sweeps, withdrawals, or any other funds movement on the strength of these tests alone. Before release, obtain controlled real-chain fixtures for each enabled chain, test incoming and outgoing transfers (including token contracts and multi-input UTXO transactions), verify address-history completeness/pagination and sanctions feed freshness, validate timeout/rate-limit behavior and alerting, and establish acceptable provider terms/operational support. Keep Litecoin disabled until a separate KYT provider and its coverage are validated.

No production SQL, environment, secret, deployment, worker, schedule, custody key, wallet, balance, or release-flag changes were made.
