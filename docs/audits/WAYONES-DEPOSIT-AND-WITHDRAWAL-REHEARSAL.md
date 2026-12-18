# WAYONES — Deposit & Withdrawal Custodial Rehearsal Report

**Rehearsal Date:** 2026-12-16  
**Harness:** Disposable Local PostgreSQL `17.6` (`tests/rehearsal-custodial-lifecycle.pg17.mjs`, `tests/rehearsal-20261216-infra-migrations.pg17.mjs`) + Withdrawal & KYT Regression Suites

---

## 1. Rehearsal Scope & Truthfulness Boundary

- **Proved Against Real PostgreSQL 17 Engine:**
  - From-zero HD wallet & canonical 6-asset deposit address provisioning (`deriveAllDepositAddressesFromXpubs` with synthetic test-only xpubs, `user_wallet_index_seq`, `derivation_index >= 1`, EVM shared address mapped cleanly between `ETH` -> `'ETH'` and `USDT` -> `'ERC20'`/`'BEP20'`).
  - Cross-user address collision & duplicate `(user_id, asset_code, network_code)` constraint enforcement.
  - Full 6-asset deposit credit cycle (`BTC`, `LTC`, `ETH`, `USDT_ERC20`, `USDT_BEP20`, `USDT_TRC20`), immutable `ledger_entries` pairing, duplicate webhook/replay rejection (`ALREADY_CREDITED` / unique `(network, tx_hash, output_index)`), and `USDT_BEP20` chain-reorg reversal via compensating `DEPOSIT_REORG_REVERSAL` ledger debit (netting `USDT` back from `150.00000000` to `125.00000000` with immutable audit history preserved).
  - Real `20261216101000_archive_legacy_orphaned_deposit_addresses.sql` execution quarantining the 4 legacy `8925fed8-...` rows (`derivation_index = 327`, `xpub_fingerprint IS NULL`), trigger blocking re-activation, and `record_legacy_quarantined_deposit_event` recording a late `'BTC'` sighting without crediting any user wallet balance.
  - `20261216102000_distributed_api_rate_limiting.sql` under 10-way concurrent caller burst (`5` allowed, `5` rate-limited atomically).
  - 8-role adversarial access matrix on `20261216103000_harden_expire_p2p_trade_admin_identity.sql` (anon denied, customer denied, spoofed `raw_app_meta_data->>'role'='admin'` denied, suspended customer denied, `support_admin` denied, active `full_admin` allowed, `service_role` allowed, repeat expiry idempotent/no double refund).
- **Verified in Withdrawal & KYT Code Suites:**
  - `src/lib/services/withdrawalService.ts`: canonical `asset_networks` `NUMERIC` coercion (`min_withdrawal`), strict precision validation, USD limit bounds (`$4,000` single / `$10,000` 24h), and fail-closed `screenOnchainOperation(...)` gate executed before `request_withdrawal_idempotent` (`WITHDRAWAL_KYT_REJECTED` / `SCREENING_UNAVAILABLE`).
  - `src/app/api/wallet/withdraw/route.ts`: distributed rate limit enforced (`enforceApiRateLimit`) and raw internal `err.message` redacted in 500 JSON responses.
- **What Remains Blocked / Unrehearsed Outside Local Engine:**
  - Real remote Supabase PostgREST HTTP execution (`bun run test:financial-integration`) skipped until a schema-faithful remote disposable DB/Supabase Pro branch is available (`cleanp2p-staging` has only 9 migrations).
  - Live funded testnet chain scans, Sweep -> Gas Funding -> HSM Sign -> Broadcast -> Finality settlement E2E across all 6 test networks pending external HSM/KMS signer, KYT vendor keys, secondary TRON RPC, and testnet faucet funding.

---

## 2. Support Matrix of Six Target Asset / Network Pairs

| Pair | Asset Code | DB `asset_networks` Network Code | Deposit `user_deposit_addresses` Network Code | Decimals | Required Confirmations (Spec / Local Suite) |
|---|---|---|---|---|---|
| Bitcoin | `BTC` | `BTC` | `BTC` | `8` | `3` |
| Litecoin | `LTC` | `LTC` | `LTC` | `8` | `6` |
| Ethereum | `ETH` | `ERC20` | `ETH` (shares `0x...` address) | `18` | `12` |
| Tether (Ethereum) | `USDT` | `ERC20` | `ERC20` | `6` | `12` |
| Tether (BNB Chain) | `USDT` | `BEP20` | `BEP20` | `18` | `15` |
| Tether (TRON) | `USDT` | `TRC20` | `TRC20` | `6` | `19` (solidified block) |

> **Legacy Drift Reconciliation Note:** Production schema history showed `user_deposit_addresses` indexes use `(user_id, upper(btrim(network_code)))` where `ETH` native deposits map to `network_code = 'ETH'` while canonical `asset_networks` and `withdrawalService.ts` represent native Ethereum withdrawals under `asset_code = 'ETH', network_code = 'ERC20'`. Both mappings are documented explicitly in migrations and regression suites.
