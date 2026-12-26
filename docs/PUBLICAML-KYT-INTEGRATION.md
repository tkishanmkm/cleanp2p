# WAYONES PublicAML KYT integration

## Scope

WAYONES uses PublicAML for two distinct checks on supported networks:

1. Address-level risk enrichment with POST https://intelapi.publicaml.org/v2/enrich. Deposits screen all independently verified source addresses; withdrawals screen the destination address before a balance reservation.
2. Transaction-level enrichment with POST https://intelapi.publicaml.org/v1/tx-enrich. A deposit must also screen the exact verified transaction, network, block and WAYONES receiving deposit address (the provider focus_address). The inbound focus result is direction-aware: risky_inbound is inspected for deposits.

The transaction-level endpoint remains present in PublicAML's provider API specification and returned a live response during integration verification, but the provider marks /v1/tx-enrich deprecated, recommends v2, and currently publishes no sunset date. The public-facing API documentation prominently documents address screening but does not expose a supported transaction-hash v2 replacement. This makes transaction-level KYT an operational dependency that needs monitoring and provider confirmation before a high-volume launch. Do not silently substitute address enrichment for transaction-level screening.

## Fail-closed deposit credit rule

For each deposit, the confirmation worker independently verifies the chain transaction and confirmations, screens every source wallet, then screens the exact transaction with the verified receiver address and block number. It persists both provider references and decisions before invoking the canonical credit RPC.

The database interlock allows confirmation/credit only when the audit record:
- is an APPROVED PublicAML address-screening result,
- is tied to the exact user, operation, tx hash, chain/network, asset and verified source address,
- includes a transaction-level provider reference and allow verdict,
- matches the same on-chain block number and receiving deposit address, and
- is recent (15 minutes; bounded clock skew).

Any timeout, rate limit, unsupported chain, missing block, not-found response, mismatched hash/network/block/receiver, provider warning, incomplete participant/transfer data, or unknown risk value is SCREENING_UNAVAILABLE and must not authorize credit. High/elevated risk is held for review; sanctions or block verdicts are rejected. The sweeper repeats both checks before it signs or broadcasts a consolidation.

## Coverage and rate limiting

PublicAML's documented /v1/tx-enrich chain values are bitcoin, ethereum, bsc, and tron. Litecoin is not covered and is disabled by the canonical asset-network migration. Do not enable LTC or another unsupported network under this provider.

The provider's current API guide reports an anonymous heavy-endpoint budget of 20 units/hour per client IP, including /v1/tx-enrich. Send KYT_SCREENING_API_KEY as X-API-Key when a provider-issued key is available; authentication removes the anonymous IP limit, but a key may itself have a provider-assigned quota. Monitor 429 and latency; both fail closed. A 20-per-hour anonymous ceiling is not a suitable throughput assumption for a commercial custodial launch.

## Required release controls

- Keep PRODUCTION_FUNDS_CAPABILITIES.onchainScreening disabled until release review.
- Apply the canonical asset-network registry migration and PublicAML KYT audit/credit-gate migration only after a verified production backup/export and restore rehearsal.
- Run the PostgreSQL 17 rehearsal and full project test suite on the exact release commit.
- Obtain a provider-issued API key/quota appropriate to expected volume and obtain written confirmation of transaction endpoint support / successor API.
- Keep deposits, withdrawals, sweep and settlement switches off until the migration is deployed, the live signer is operational, and full end-to-end production rehearsal passes.

## Provider references

- PublicAML API overview: https://publicaml.org/api/
- PublicAML API reference: https://intelapi.publicaml.org/
- Address API: POST https://intelapi.publicaml.org/v2/enrich
- Transaction API (deprecated/no sunset published): POST https://intelapi.publicaml.org/v1/tx-enrich
