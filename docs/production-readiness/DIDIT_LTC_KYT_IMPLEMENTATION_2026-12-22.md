# Didit Litecoin KYT Integration ? 22 December 2026

## Provider coverage verified

Didit's official Crypto Wallet and Address Screening API documentation lists Litecoin (`LTC`) in managed wallet and transaction-hash screening coverage. The managed provider is Merkle Science at **$0.15 per successful screening**. Connected provider keys incur a $0.02 Didit infrastructure fee per answered screening, in addition to the provider's own contract charges.

Official references:
- https://docs.didit.me/transaction-monitoring/aml-screening
- https://docs.didit.me/transaction-monitoring/wallet-screening
- https://help.didit.me/transactions-monitoring/wallet-screening

## Application routing

- LTC deposits use Didit `POST /v3/transactions/` after the chain verifier proves the exact UTXO transaction, output amount, block, block hash, receiving address and participant set. The request is `INBOUND`, `currency_kind=crypto`, `currency=LTC`, `crypto_chain=LTC`, and includes the transaction hash.
- LTC withdrawals use Didit `POST /v3/wallet-screening/` against the exact destination address before balance reservation. This is the pre-transfer screening path documented by Didit.
- The LTC route does not call PublicAML, whose current adapter deliberately has no documented Litecoin support. Other supported networks retain their existing PublicAML route.
- If the Didit key is absent, the existing GraphSense Litecoin adapter remains a review-only fallback; it cannot approve a deposit. If Didit is configured but returns unavailable, the route does not downgrade to GraphSense.
- A Didit transaction response is accepted only when the transaction ID, LTC currency, direction, exact payment-method address, `custom_values.aml_screening_status=COMPLETED`, unique `TRANSACTION_SCREENING` provider result, transaction hash, blockchain, sanctions flag, score and severity all match the expected evidence.
- Pending transaction records retain Didit's transaction UUID so subsequent checks retrieve the same record instead of blindly creating duplicates. Duplicate/ambiguous create responses fail closed.
- Wallet-screening responses do not provide a PEP result; PEP remains an identity/KYC AML control, not an invented wallet-screening field.

## Important provider limitation

Didit documents automatic background retries for newly indexed transaction hashes on Ethereum, BNB Chain, Polygon, Base, Arbitrum, Optimism and Tron. Litecoin is not in that retry list. An LTC hash that is not yet indexed is not screened and is not charged; the deposit must remain held for review/reconciliation. The current adapter can retrieve an existing transaction by UUID but does not pretend that a GET causes Didit to re-run the LTC analysis.

## Production gates and owner setup

- `PRODUCTION_FUNDS_CAPABILITIES.onchainScreening` remains `false`; the direct LTC code path is not a production release authorization.
- The local safety migration `20261222062441_disable_ltc_onchain_deposit_credit.sql` remains a protective gate until a live Didit integration and end-to-end deposit-credit rehearsal are independently verified. It has not been applied to production by this work.
- Owner-side Didit setup remains required: enable Transaction Monitoring for the live application, choose the managed Merkle Science provider (or a contracted BYOK provider), provision `DIDIT_API_KEY`, and set `DIDIT_ENVIRONMENT=live` in the production secret store.
- No live provider call was made; tests use mocked responses. Provider-account configuration, real screening, webhook delivery and billing remain unverified.
- The $0.15 KYT lookup is separately billed from identity verification. If the $0.70 verification ceiling is intended to include both identity and KYT, the combined cost must be recalculated before launch.

## Local verification

- `npm run test:didit-kyt`: 22 tests passed, 0 failed.
- `npm run typecheck`: passed.
- Existing PublicAML, chain-verification, confirmation-worker and deposit-credit gate tests: 40 passed, 0 failed.
- No production deployment, database migration, secret, financial flag or customer-fund operation was changed.
