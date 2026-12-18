# PublicAML production-contract verification — 2026-12-18

## Purpose

Record the current PublicAML public API contract and a live, read-only verification from the WAYONES engineering workstation. This is provider integration evidence, not a legal/compliance approval or proof that all KYT cases are covered.

## Public documentation findings

Official PublicAML documentation currently states:

- PublicAML explicitly permits production use by wallets, exchanges, OTC desks and DeFi interfaces; the public API is free, has no paid tier, and does not require an API key for basic use.
- The current address endpoint is `POST https://intelapi.publicaml.org/v2/enrich`. It accepts up to 100 addresses per request, with one rate-limit unit per address.
- Anonymous traffic is rate-limited by client IP and split by endpoint cost. Current docs show 100 units/hour for standard address lookups and 20 units/hour for heavy graph/transaction endpoints. A free read-only key can be issued through the PublicAML Telegram bot's `/api` flow; documented free-key quota is 2,000 units/hour per key. Authenticated requests remove the anonymous IP bucket, subject to the key's assigned quota.
- Transaction screening remains documented at `POST /v1/tx-enrich`. The v1 API family is deprecated/legacy but is still documented as supported; no provider removal date was found in the current documentation. WAYONES must monitor the response `Deprecation` / recommended-version headers and revalidate before future releases.
- Documented chain coverage includes BTC, ETH, BSC and TRON; Litecoin is not covered. Solana address labels are partial and transaction graph screening is not supported by the same endpoint contract.
- PublicAML describes its output as a risk signal, not a legal verdict or substitute for the operator's own KYC/AML/compliance program. Unknown/unscored addresses must not be treated as clean.

Sources:
- https://publicaml.org/api/
- https://publicaml.org/terms/
- https://intelapi.publicaml.org/

## Live read-only API verification

No WAYONES customer wallet or customer transaction was submitted. Only public sample addresses and a public sample transaction from PublicAML's own documentation were used.

### Address screening

Request: `POST /v2/enrich`, two ETH sample addresses, `include=["risk","axes"]`, no API key.

Result: HTTP 200, request ID `req_079eda0f`.

| Public sample | Result |
|---|---|
| Published OFAC/Lazarus example | score 100.0, CRITICAL, scored=true, legal_status=sanction, asset_control=issuer-freeze |
| Published Binance example | score 0.0, LOW, scored=true, no sanction or issuer-freeze finding |

This verifies live address-screening connectivity and basic response parsing against current provider output. It does not establish coverage for every address, complete graph history, freshness SLA or all issuer-freeze cases.

### Transaction screening

Request: `POST /v1/tx-enrich`, public sample transaction from PublicAML's own API documentation, ETH, block `26303416`, focus address from that sample, and `include=["economics","risk","participants","transfers"]`.

Result: HTTP 200, request ID `req_ccbf3762`; `found=true`; chain and transaction hash matched; block matched; transaction risk score 100.0 / HIGH; focus wallet had one risky inbound entry; response contained one transfer and two participants. The response also contained one warning.

WAYONES's current adapter rejects any non-empty `warnings` array as `KYT_TRANSACTION_PARTIAL_PROVIDER_RESULT`. Therefore this sample correctly remains a fail-closed result; it is not counted as a clean/approved transaction-screening acceptance. A complete, warning-free, known-clean transaction fixture/live response is still needed before the transaction path can be accepted for production credit.

## WAYONES integration assessment

- The adapter uses `/v2/enrich` for address screening and `/v1/tx-enrich` for transaction-hash screening.
- It validates exact chain, hash, block and focus-wallet identity; rejects missing, partial, unscored, malformed and mismatched responses; and fails closed on provider warnings.
- It screens UTXO input/sender sets and binds deposit transaction evidence to the exact receiver/output identity.
- Litecoin remains disabled because provider coverage is absent.
- Render previously had no `KYT_SCREENING_API_KEY` variable name. This does not prevent basic calls, but anonymous heavy-endpoint quota is only 20 units/hour per client IP. For a production worker pool, obtain a free read-only key and configure `KYT_SCREENING_API_KEY` to avoid the shared anonymous IP bucket; the published free quota is 2,000 units/hour per key. This key is optional for basic API calls, not an assertion of provider SLA.
- Keep `onchainScreening=false` and deposit credit disabled until the clean transaction path is fully verified, the key/quota is provisioned for expected volume, provider coverage and operational fallbacks are approved, and the legal/compliance program is independently validated.

## Release conclusion

**PublicAML basic production permission and live endpoint connectivity are now verified.** The former assumption that no commercial-use permission or live response had been confirmed is superseded by this review.

**KYT is not yet approved as the sole compliance control or as a production deposit-credit release.** The transaction API is legacy/deprecated, the live transaction sample carried a warning and was rejected by the adapter, no production API key/quota is configured, and PublicAML itself disclaims being a replacement for the operator's own regulated compliance program.

No production environment variable, secret, migration, webhook, financial setting or customer-fund operation was changed.

## Additional graph endpoint observation — 2026-12-18

A read-only `POST /v1/address-transactions` request against the provider-published high-activity Binance ETH sample address (direction=out, limit=1) timed out at the client after 25 seconds and returned no result. No address history was retrieved. This is not proof of a provider-wide outage, but it shows that a heavy graph-history query can exceed WAYONES's bounded timeout even with a one-row page request. The current WAYONES adapter does not depend on this endpoint for its core address/transaction screen; it remains a diagnostic/coverage limitation. Do not retry aggressively; observe provider rate limits and preserve fail-closed behavior.
