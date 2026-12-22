# WAYONES — Custodial Wallet Final Audit & Architecture Verdict

**Audit Date:** 2026-12-16  
**Repository:** `tkishanmkm/cleanp2p` (`C:\Users\theki\wayones-release-audit-20261215`)  
**Audited Branch:** `wayones/production-hardening-20261215` (incorporating Phase I, Phase II, and Phase III remediation)  
**Production Supabase:** `eaiwgfxoiwxepinvcykg` (`paxonesflows`, PostgreSQL `17.6.1.166`, `tier_free`, 338 applied migrations)  
**Staging Supabase:** `tazvjyrdondcrdrkggqe` (`cleanp2p-staging`, 9 applied migrations — not schema-equivalent)  
**Live Render Service:** `wayones` (`https://wayones.onrender.com`, currently serving `origin/main` `445458fd` with `x-powered-by: Next.js`)

```text
WAYONES COMMERCIAL CUSTOMER-FUNDS STATUS: NOT READY
```

---

## 1. Executive Summary

Local source engineering, chain-specific signing policy enforcement (`src/lib/custody/non-exportable-signer.ts`), independent chain protobuf/PSBT/EIP-1559 verification (`src/lib/blockchain/tron-protobuf-signer.ts`, `src/lib/blockchain/chain-signing-rehearsal.ts`, `src/jobs/sweeperWorker.ts`, `src/lib/blockchain/tron.ts`), fail-closed KYT pre-gate (`src/lib/compliance/onchain-kyt-screening.ts` wired into `src/lib/services/withdrawalService.ts`), multi-instance PostgreSQL rate limiting (`src/lib/security/api-rate-limit.ts` across 29 critical endpoints + `20261216102000`), platform-guard active admin RPC checks (`src/lib/platform-guard.ts`), canonical asset-network registry (`20261216100000`), legacy 4-row orphan quarantine (`20261216101000`), hardened `expire_p2p_trade` (`20261216103000`), and full disposable PostgreSQL 17 custodial lifecycle & adversarial tests have been implemented and verified locally.

Customer-funds activation remains **BLOCKED** and safety switches remain **CLOSED** because external infrastructure/vendor dependencies are still unprovisioned:
1. External HSM / Cloud KMS / institutional MPC signing endpoint (`PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner = false`) and signed key ceremony (`hot_wallet_config = 0` in production).
2. Live commercial KYT / sanctions API credentials and compliance policy sign-off (`PRODUCTION_FUNDS_CAPABILITIES.onchainScreening = false`).
3. Independent secondary TRON RPC endpoint (`TRON_SECONDARY_RPC_URL`) deployed alongside funded testnet end-to-end broadcasts across BTC, LTC, ETH, USDT ERC20, USDT BEP20, and USDT TRC20.
4. Live administrative containment (`prevent_transfers = false` and `prevent_new_trades = false` on `paxonesflows` while Render runs `445458fd`; no authenticated admin session available on this host to toggle without bypassing auth).
5. Supabase `tier_free` upgrade/snapshot/restore drill prior to applying `2026121609*` and `2026121610*` migrations (`exec-sql` v9 removal via CLI/Dashboard + HIBP leaked password protection), Render tier upgrade & PR #112 deploy, `test:financial-integration` schema-faithful disposable PostgREST DB, and Didit Stage G (`WAYONES_DISABLE_DIDIT_KYC=true`).

---

## 2. Custodial Architecture Diagram

```mermaid
flowchart TB
    U["Authenticated User / Merchant"] -->|"TLS + Middleware + Distributed Rate Limit"| API["Next.js App Router APIs"]
    API -->|"wallet / provision-address"| HD["HD Public-Only XPUB Engine (index >= 1)"]
    HD -->|"Canonical Owner Lock"| UDA[("user_deposit_addresses & deposit_addresses")]
    UDA -->|"4 Legacy Rows Quarantined"| LEG[("legacy_quarantined_deposit_addresses")]
    API -->|"withdrawal request"| KYT["Fail-Closed KYT Gate (screenOnchainOperation)"]
    KYT -->|"APPROVED only"| RSV["Atomic PG Reservation (request_withdrawal_idempotent)"]
    RSV -->|"Ledger & in_withdrawal"| WA[("wallet_assets + ledger_entries")]
    API -->|"P2P / Internal Transfer"| LED["Postgres SECURITY DEFINER Tx (FOR UPDATE)"]
    LED --> WA
    CRON["Leased Workers & Crons (Currently Inactive 17/18/19)"] -->|"Canonical Finality + Quorum"| CHAIN["Chain RPCs (BTC/LTC/ETH/BSC/TRON Quorum)"]
    CHAIN -->|"Confirmation Lease"| DEP["process_deposit_atomic_with_lease -> ledger_entries"]
    CRON -->|"Intent Construction + Policy Gate"| POL["verifySigningIntentPolicy + Envelope Re-Parse"]
    POL -->|"BLOCKED until provisioned"| HSM["Non-Exportable HSM / KMS / MPC Boundary"]
    HSM -->|"Verified Signed Bytes -> Persist -> Broadcast"| CHAIN
```

---

## 3. Ten-State Balance & Asset Accounting Taxonomy

Customer accounting uses `public.wallet_assets`, `public.ledger_entries`, `public.onchain_deposits`, `public.onchain_withdrawals`, and swap/sweep operational tables as the authoritative financial record — never unverified frontend values or raw RPC queries alone:

| # | Logical Balance Concept | Authoritative Database / Operational Representation | Notes / Enforced Invariant |
|---|---|---|---|
| 1 | **Customer Account Balance (Settled Total)** | `wallet_assets.balance` | Must match signed net sum of settled `ledger_entries` per `(user_id, asset_symbol)`. Never negative (`CHECK (balance >= 0)`). |
| 2 | **Available Spendable Balance** | Derived in atomic SQL RPCs from `balance` less `locked_balance`, `reserved_balance`, `ad_reserved_balance`, `in_escrow`, `in_withdrawal` (per operation model) | Verified under `FOR UPDATE` row locks before transfer, ad/trade escrow lock, or withdrawal reservation. |
| 3 | **Locked Balance** | `wallet_assets.locked_balance` | Administrative/compliance freeze locks; non-spendable (`CHECK >= 0`). |
| 4 | **Reserved Balance** | `wallet_assets.reserved_balance` | Pending general internal holds / queued operations. |
| 5 | **Ad Inventory Reserved Balance** | `wallet_assets.ad_reserved_balance` | Inventory reservation for active SELL advertisements (SELL ad interlock currently active). |
| 6 | **Locked P2P Escrow** | `wallet_assets.in_escrow` + `trades` / escrow rows | Locked during P2P trade; mutually exclusive settlement (`RELEASED` vs `CANCELLED`/`REFUNDED`) prevents double spend. |
| 7 | **Pending Outgoing (Withdrawal Reserve)** | `wallet_assets.in_withdrawal` + `onchain_withdrawals` | Reserved atomically before dispatch; settled once with canonical receipt/Merkle proof, or refunded strictly on definitive pre-broadcast / EVM-TRON revert evidence (never auto-refunded once UTXO txid exists). |
| 8 | **Pending Incoming Funds** | `onchain_deposits` (`status` before `CREDITED`, below required confirmations) | Shown as pending only; NEVER credited to `wallet_assets.balance` or spendable until finality depth and canonical block membership hold. |
| 9 | **On-Chain Hot Wallet / Operational Inventory & Gas Reserves** | `hot_wallet_config`, `gas_funding_operations`, `deposit_sweeps`, `tron_resource_delegations` | Tracked on-chain + DB lease/nonce (`hot_wallet_nonces`, `network_gas_expense`); `0` rows in production. |
| 10 | **Cold / Non-Custodial Reserve & Quarantined Legacy Inputs** | Cold wallets (external HSM/MPC/multisig) + `legacy_quarantined_deposit_addresses` (`20261216101000`) | Quarantined addresses log late sightings without crediting customer balances; unprovisioned cold custody tracked outside hot keys. |

---

## 4. Exact Phase III Source-File Inventory

| Module | File Path | Purpose |
|---|---|---|
| **Signing Policy & KMS Gateway** | `src/lib/custody/non-exportable-signer.ts` | `SECP256K1_ORDER`, `SECP256K1_HALF_ORDER`, `LITECOIN_MAINNET_PARAMS`, `isCanonicalLowSEcdsa`, `verifySigningIntentPolicy` (calldata `approve` block, KYT ID check, daily/tx caps, allowlist, dual non-support admin 2FA >\$2,000, UTXO/TRON binding), `verifyReconstructedSignedEnvelope`, `RemoteKmsSignerAdapter` |
| **TRON Protobuf Signer** | `src/lib/blockchain/tron-protobuf-signer.ts` | Canonical `txPbToRawDataHex` SHA-256 signing digest, low-S 65-byte `r\|\|s\|\|v` generation, secp256k1 key recovery to Base58Check address, `verifyTronSignedWithdrawalPayload` |
| **BTC/LTC PSBT & EVM Rehearsal** | `src/lib/blockchain/chain-signing-rehearsal.ts` | Independent BIP174 P2WPKH PSBT builder/verifier (`BTC`/`LTC`) and EIP-1559 tx signer (`ETH`/`ERC20`/`BEP20`) accepting an external `Secp256k1DigestSigner` |
| **Chain Verification & Quorum** | `src/lib/blockchain/tron.ts`, `src/jobs/sweeperWorker.ts` | `prepareSignedTrc20Transfer` digest+recovery checks, `probeAndVerifyTronQuorum` genesis block + distinct host + height convergence, BTC/LTC PSBT `setVersion(2)`/`setLocktime(0)`/`0xfffffffd`/`validateSignaturesOfAllInputs` |
| **KYT Pre-Screening** | `src/lib/compliance/onchain-kyt-screening.ts`, `src/lib/services/withdrawalService.ts` | `evaluateKytRiskPolicy` (rejects malformed/NaN scores, sanctions, unrecognized levels fail-closed), `screenOnchainOperation` wired prior to `request_withdrawal_idempotent` |
| **Auth / Guard / Error Safety** | `src/lib/platform-guard.ts`, `src/app/api/wallet/withdraw/route.ts`, `src/lib/security/api-rate-limit.ts` | Removed caller-supplied `userRole === 'admin'` fallback, enforced hold/ban/suspension checks + `is_active_admin_identity`, scrubbed raw `err.message`, wired `enforceApiRateLimit` across 29 critical endpoints |
| **PG 20261216 Migrations** | `supabase/migrations/20261216090000*.sql`..`20261216103000*.sql` | Trade-chat guard fix, atomic user block, feedback read lock, canonical `asset_networks`, 4-row orphan quarantine, distributed rate limit, `expire_p2p_trade` admin hardening |

---

## 5. Authoritative Verification Scope & Gate Posture

- All local code fixes, TypeScript/ESLint/Next/worker builds, 29-route distributed rate limit wiring, 6-asset PG17 custodial lifecycle rehearsals (`rehearsal-custodial-lifecycle.pg17.mjs`), Phase II migration rehearsals (`rehearsal-20261216-infra-migrations.pg17.mjs`), custody attack tests (`custody-attack-and-kyt-rehearsal.test.ts`, `custody-chain-signing-psbt-evm-tron.test.ts`, `custody-signer-kyt-tron-quorum.test.ts`), and Playwright UI/WCAG checks are executed directly on local branch `wayones/production-hardening-20261215` (see `local-audit-logs/` for the post-edit quality-gate report).
- Production activation gates 1–9 remain **CLOSED** (`WAYONES COMMERCIAL CUSTOMER-FUNDS STATUS: NOT READY`). No production write, mainnet broadcast, or secret material exposure occurred.
