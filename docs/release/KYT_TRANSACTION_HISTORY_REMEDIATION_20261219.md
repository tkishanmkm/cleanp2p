# WAYONES — Current KYT Transaction-Screening Remediation

**Date:** 2026-12-19  
**Branch:** `wayones/full-app-production-closure-20261219`  
**Branch head at this update:** `87180a6fdaaa93c982857cf7d7dc202d174b86b8`  
**Production changes:** None. All live checks in this remediation were read-only/provider HTTP requests.

## Decision

**The production deposit-credit path now binds independently verified chain evidence to the current PublicAML `/v2/enrich` address-risk endpoint. It does not call either deprecated v1 transaction/history endpoint. The KYT release capability remains disabled.**

The production deposit-credit path composes the existing server-side chain-verification workers with PublicAML's current `/v2/enrich` endpoint. The chain verification, not a provider graph, supplies the transaction hash, canonical block identity, exact focus output/event, and source participant set. PublicAML supplies current address risk for every independently verified participant. This is chain-verified participant screening, not a provider-issued transaction verdict or a contractual, independent transaction-monitoring service. Provider terms, service-level commitment, production data coverage and controlled clean transaction validation remain release requirements.

## Implementation

Added `VerifiedOnchainTransactionEvidence` to the KYT aggregator contract and integrated it into the deposit confirmation worker. `src/lib/compliance/publicaml-transaction-history.ts` remains isolated as a bounded legacy/review adapter and is not called by the production transaction-credit path.

Before a confirmed deposit can be credited, the production worker:

1. The worker independently verifies the transaction hash, confirmation depth, exact credit-bearing output/event, canonical block number and block hash, destination/focus wallet, amount and token contract.
2. EVM native deposits bind the transaction and canonical receipt; ERC-20 deposits bind the exact canonical `Transfer` log. For ERC-20, both the actual token sender from `topics[1]` and the EVM transaction initiator are included, covering router/relayer transactions.
3. TRON deposits bind the exact confirmed `Transfer` event, transaction, block, contract, destination, amount and event index; the sender is extracted from the verified event.
4. BTC deposits require a complete set of 1–100 transaction inputs, with a `prevout.scriptpubkey_address` for every input. The worker includes every source address; incomplete inputs fail closed.
5. The worker constructs `VerifiedOnchainTransactionEvidence` containing the verification method, exact transaction hash, block number/hash, focus destination, token contract and all discovered participants. The aggregator revalidates the fields and completeness against its own request inputs.
6. The aggregator calls only `POST /v2/enrich` for the bounded source-plus-focus participant set (maximum 100) and requires every address to have an exact matching, scored record with a known risk level. Missing/not-found/unscored/unknown participants, warnings, degradation and provider errors fail closed or to review.
7. Sanctions, matching USDT issuer freezes and critical exposure block; elevated exposure and ambiguous freeze/high-risk categories require review. A clean result is possible only when all chain and participant checks pass.
8. The canonical chain-evidence object is hashed into the stored KYT audit digest. The screening record therefore binds the provider response to the verified chain transaction context without pretending that `/v2/enrich` issues a transaction verdict.

Missing or mismatched transaction hash/block/block hash/focus/method/token, incomplete participant sets, more than 100 participants, missing or unscored enrichment results, degraded responses, sanctions ambiguity, provider errors, rate limits, malformed records and unsupported chains fail closed or require review. The production transaction-credit branch does not call `/v1/address-transactions` or `/v1/tx-enrich`.

The direct legacy `screenPublicAmlTransaction()` wrapper refuses production use of `/v1/tx-enrich`. The v1 transaction-history adapter is not imported into the production aggregator and remains only for isolated legacy fixtures/review diagnostics. Production transaction-credit requests with no server-verified chain evidence return `UNAVAILABLE` (`KYT_TRANSACTION_CHAIN_EVIDENCE_REQUIRED`); there is no deprecated-v1 fallback.

## Current PublicAML evidence

- The current API documents address enrichment and address history for Bitcoin, Ethereum, BNB Smart Chain, and TRON. Litecoin is not supported by this provider mapping and remains unavailable.
- A live request to `/v2/enrich` for PublicAML's known sanctions fixture returned the matching Ethereum address, numeric risk score 100, critical risk, a sanctions classification, and an issuer-freeze classification. This confirms endpoint reachability and parsing of a known adverse fixture; it is not a clean customer-wallet attestation.
- A live `/v1/address-transactions` request for the same public fixture returned transaction-history rows with transaction hashes, block numbers, direction, sender/recipient and counterparty fields. The response had `has_more=true`. Current API reference specifies cursor paging through `next_cursor` and a page limit of 100; the adapter now follows cursors only until the exact transaction's transfer group is closed, bounded to 10 pages. The live adapter run also detected the endpoint's `Deprecation: true` response marker. The API still lists this v1 route but recommends v2; no v2 address-history equivalent or published Sunset date was found. The raw endpoint does not return a clean AML transaction verdict; participant enrichment is performed separately, and a deprecation marker without a Sunset date forces `REVIEW`.
- A combined live end-to-end adverse fixture succeeded: exact public transaction hash and block matched, the focus address and sender were both scored by `/v2/enrich`, the focus address was identified as sanctioned, and the transaction composition returned `BLOCK` / critical / score 100. The response carried `Deprecation: true` without Sunset, which means the aggregator still forces manual review for non-blocked transactions.
- A follow-up request for a high-activity public Binance sample address timed out at the 20-second client bound; it was not retried. No controlled, known-clean live deposit or withdrawal transaction was verified end-to-end through history matching and participant enrichment in this run.
- No published contractual SLA, signed service agreement, independent assurance report, provider escalation commitment, or guaranteed completeness/freshness for all production graph paths has been established from this integration work. Public API reachability is not provider-grade operational assurance. The live v1 deprecation marker also means the history path is not eligible for an automatic production approval.

## Verification

- Chain-verification + PublicAML focused regression command: **46/46 passed** across chain verification, TRON, UTXO, confirmation-worker and PublicAML suites.
- New specific EVM KYT-source test proves a separate transaction relayer and ERC-20 `Transfer` sender are both included in the screening source set.
- New UTXO fixture verifies multi-input participant coverage and rejects any missing prevout source address.
- Full TypeScript project check: **passed**; `git diff --check`: **passed**.
- Full `bun run test:production-hardening`: **passed, exit code 0, 82.27 seconds**. This includes the new 19-test chain-verification group, 27 PublicAML/chain-evidence tests, custody threshold/MPC, remote attestor/mTLS, worker, KYT deposit-credit, P2P and MFA/TOTP suites.
- Separate Rust verification previously passed formatting, all 13 Rust tests, Clippy with warnings denied, release-mode signer binary build, and cross-language local three-peer Node/Rust DKG/refresh/repair/signing E2E. A newer Rust test-only update was added later and has not yet been rerun at the latest branch head.
- A live sanctions fixture request succeeded as noted above. This is not equivalent to a live clean transaction approval, full coverage, or an SLA.

## Production state and release limits

The current branch keeps `PRODUCTION_FUNDS_CAPABILITIES.onchainScreening=false`. Production's `onchain_kyt_screenings` table had zero rows during the read-only audit. The live Render service is still deployed from the older `main` branch and does not contain this code. Production migration reconciliation is not complete.

Do not enable on-chain screening or deposits, sweeps, withdrawals, or any other funds movement on the strength of these tests alone. Before release, obtain controlled real-chain fixtures for each enabled chain, test incoming and outgoing transfers (including token contracts and multi-input UTXO transactions), verify address-history completeness/pagination and sanctions feed freshness, validate timeout/rate-limit behavior and alerting, and establish acceptable provider terms/operational support. Keep Litecoin disabled until a separate KYT provider and its coverage are validated.

No production SQL, environment, secret, deployment, worker, schedule, custody key, wallet, balance, or release-flag changes were made.

## Follow-up — sweep-time KYT re-screening and current release verification

A call-site audit after introducing mandatory chain-verified transaction evidence found the deposit sweeper still passed the original transaction hash and focus address without a `VerifiedOnchainTransactionEvidence` envelope. This correctly failed closed, but would also have blocked legitimate sweeps. The sweeper now treats the original confirmed-deposit KYT approval as the chain-evidence source and requires that the approved audit row contain the complete participant set. It then performs a fresh `/v2/enrich` address-risk re-screen of every persisted source participant and the receiving wallet before it persists the sweep-time decision and before any signing/broadcast. It does not submit a stale transaction hash/focus without the proof envelope, and it does not mislabel the new address-only refresh as a fresh transaction-level approval. Incomplete/old participant audit records fail closed, rather than falling back to only one source wallet.

Focused regression: `node --test tests/kyt-deposit-credit-gate.test.mjs` — **4/4 PASS**. Full project hardening after this change: `bun run test:production-hardening` — **PASS, exit code 0, 73.24 seconds**. It includes the updated sweeper participant refresh, chain-verification and PublicAML adversarial tests, custody/MPC, attestor/mTLS, rate limiting/MFA, P2P authorization and release interlocks.

Rust signer verification was also completed on the current signer source: rustfmt check PASS; Cargo all-target tests PASS (4 library + 13 integration, 0 failed; 247.81 seconds); Clippy with warnings denied PASS; optimized release binary build PASS (12,231,168 bytes); cross-language local three-peer Rust/Node DKG/refresh/repair/signing E2E PASS (1/1, 26.87 seconds). Full signer details are recorded in `docs/release/CUSTODY_SIGNER_RUST_VERIFICATION_20261219.md`.

**Release remains NOT MAINNET READY.** The verified code now has chain-bound deposit KYT and a current address-risk re-screen before sweeps, but PublicAML has no verified commercial SLA/provider support or sufficient capacity guarantee for the intended production workload; no clean live full transaction has been proven through the new chain-verification path; no production screening records exist; and Litecoin remains unsupported. Production non-exportable signer peers/HSM/KMS are not provisioned. Keep `onchainScreening=false`, `nonExportableSigner=false`, and all financial controls closed.
