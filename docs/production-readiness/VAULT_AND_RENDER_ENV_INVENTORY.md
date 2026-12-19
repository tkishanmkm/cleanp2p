# WAYONES — Supabase Vault & Render Environment Inventory (Names Only)

**Document Date:** 2026-12-18  
**Confidentiality Rule:** Zero secret values, mnemonics, private keys, API tokens, HMAC keys, or decrypted Vault records are queried or displayed here. Only metadata names, code consumers, presence, classification, and decommission dependencies are recorded.

---

## 1. Supabase Vault Inventory (`eaiwgfxoiwxepinvcykg`, 26 Metadata Records)

Verified from read-only `vault.secrets` metadata (names & descriptions only; `vault.decrypted_secrets` was NEVER accessed).

| Vault Secret Name | Expected Consumer | Present in Vault | Classification | Rotation / Decommission Dependency |
|---|---|---|---|---|
| `wayones_app_base_url` | Worker / Edge callback URLs | Yes | Required | Keep aligned with canonical origin `https://wayones.onrender.com` |
| `wayones_project_url` | Edge functions / cron SQL helpers | Yes | Required | Points to Supabase project URL |
| `wayones_deposit_hd_mnemonic` | Legacy HD address derivation (`deposit-address-service` / legacy workers) | Yes | **Legacy Exportable Key** | **Do NOT delete yet.** First export/reconcile every derived historical address, check balances/UTXOs/delegations, complete non-exportable custody signer ceremony, migrate hot wallets, verify recovery. |
| `wayones_btc_hot_wallet_private_key` | Legacy BTC withdrawal/sweep signing | Yes | **Legacy Exportable Key** | Blocked in production by `assertLegacyExportableSigningDisabled`. Retire only after HSM/MPC BTC key ceremony & UTXO reconciliation. |
| `wayones_evm_hot_wallet_private_key` | Legacy ETH/BSC withdrawal/sweep/gas signing | Yes | **Legacy Exportable Key** | Blocked in production. Retire only after HSM/MPC EVM key ceremony, ERC20/BEP20 & native sweep reconciliation. |
| `wayones_tron_hot_wallet_private_key` | Legacy TRON TRC20/TRX withdrawal/sweep/delegation | Yes | **Legacy Exportable Key** | Blocked in production. Retire only after HSM/MPC TRON key ceremony & staked/delegated Energy/Bandwidth recovery verification. |
| `wayones_ltc_hot_wallet_private_key` | Legacy LTC signing | Yes | **Legacy / Disabled Chain** | LTC financial capabilities remain disabled (`BLOCKED`). Reconcile/sweep any historical LTC funds before archival removal. |
| `wayones_btc_hot_wallet_address` | Withdrawal/sweep source address config | Yes | Required (Legacy Hot Wallet) | Replace with non-exportable signer cluster address during custody migration |
| `wayones_evm_hot_wallet_address` | Withdrawal/sweep source address config | Yes | Required (Legacy Hot Wallet) | Replace with non-exportable signer cluster address during custody migration |
| `wayones_tron_hot_wallet_address` | Withdrawal/sweep source address config | Yes | Required (Legacy Hot Wallet) | Replace with non-exportable signer cluster address during custody migration |
| `wayones_ltc_hot_wallet_address` | LTC hot wallet address config | Yes | Disabled Chain | LTC remains disabled; keep for historical audit until retired |
| `wayones_btc_primary_api` | Bitcoin UTXO / explorer primary feed | Yes | Required | Confirm HTTPS SLA & quorum parity with `wayones_btc_secondary_api` |
| `wayones_btc_secondary_api` | Bitcoin independent UTXO / finality feed | Yes | Required | Independent host verification required before BTC deposits/withdrawals |
| `wayones_eth_rpc_url` | Ethereum JSON-RPC primary | Yes | Required | Commercial/authenticated HTTPS mainnet RPC |
| `wayones_eth_rpc_secondary_url` | Ethereum independent JSON-RPC secondary | Yes | Required | Distinct provider host from primary |
| `wayones_bsc_rpc_url` | BSC JSON-RPC primary | Yes | Required | Commercial/authenticated HTTPS mainnet RPC |
| `wayones_bsc_rpc_secondary_url` | BSC independent JSON-RPC secondary | Yes | Required | Distinct provider host from primary |
| `wayones_tron_rpc_url` | TRON primary RPC / TronGrid host | Yes | Required | Paired with `wayones_tron_api_key` |
| `wayones_tron_api_key` | TronGrid API credential (`TRON_GRID_API_KEY`) | Yes | Required | Keep secret; rotate via TronGrid console |
| `wayones_ltc_primary_api` | Litecoin primary feed | Yes | Optional / Disabled Chain | Not active while LTC KYT/custody remain disabled |
| `wayones_ltc_secondary_api` | Litecoin secondary feed | Yes | Optional / Disabled Chain | Not active while LTC KYT/custody remain disabled |
| `wayones_deposit_confirmation_worker_token` | Internal worker auth (`/api/workers/confirmations`) | Yes | Required (Legacy Cron Overlap Guarded) | Cron jobs 17/18/19 currently inactive |
| `wayones_deposit_sweeper_worker_token` | Internal worker auth (`/api/workers/sweeper`) | Yes | Required | Separate from generic cron secret |
| `wayones_withdrawal_worker_token` | Internal worker auth (`/api/workers/withdrawals`) | Yes | Required | Separate from generic cron secret |
| `wayones_wallet_cron_apikey` | Postgres `pg_cron` Supabase HTTP header | Yes | Required | Matches Supabase project anon/service gateway policy |
| `wayones_wallet_cron_token` | Postgres `pg_cron` worker Bearer secret | Yes | Required | Used by DB cron triggers (`cron.job`) |

*(Note: `.env.example` also references Vault name `wallet_provisioning_bearer` for `WALLET_PROVISIONING_SECRET`; **not present** in `vault.secrets` under that name — must be created separately if automated background address provisioning is ever re-enabled.)*

---

## 2. Render Web Service vs Candidate Code Environment Inventory

> Verified externally observed Render service-level variables vs `src/` & `.env.example` requirements (Antigravity has no Render MCP plugin and did not inspect live Render values or linked Render Environment Groups).

| Variable Category | Exact Variable Names Required by Candidate Codebase | Observed Live Render State (Service-Level) | Status & Action Needed |
|---|---|---|---|
| **Non-Exportable Custody Signer** | `CUSTODY_SIGNER_ENDPOINT`, `CUSTODY_SIGNER_HMAC_SECRET`, `CUSTODY_SIGNER_KEY_ID`, `CUSTODY_KMS_KEK_ID` | **Absent** at service level | Must be provisioned only when external MPC/HSM vendor is contracted (`nonExportableSigner = false` until then). |
| **On-Chain KYT (`PublicAML`)** | `KYT_PROVIDER_NAME`, `KYT_SCREENING_API_URL`, `KYT_SCREENING_API_KEY` | **Absent** at service level | Provision commercial API key & verified SLA (`onchainScreening = false` until then). |
| **Independent TRON Quorum** | `TRON_SECONDARY_RPC_URL` (distinct host from `TRON_RPC_URL` / `TRON_BACKUP_RPC_URL`) | **Absent / Unverified** at service level | Required for finalized TRC20 confirmations before credit/sweep. |
| **Didit KYC (`Gogoanim`)** | `WAYONES_DISABLE_DIDIT_KYC`, `DIDIT_ENVIRONMENT`, `DIDIT_API_URL`, `DIDIT_API_KEY`, `DIDIT_APPLICATION_ID`, `DIDIT_WORKFLOW_ID`, `DIDIT_WEBHOOK_SECRET`, `DIDIT_WEBHOOK_PREVIOUS_SECRET`, `KYC_DOCUMENT_FINGERPRINT_SECRET` | Unverified in full / Old `main` active | Pin `DIDIT_WORKFLOW_ID=5558747f-8c69-4ade-8313-79de853de022` & keep `WAYONES_DISABLE_DIDIT_KYC=true` until candidate deploy + DB migration + sandbox webhook test pass. |
| **Supabase Auth MFA Enforcement** | `REQUIRE_SUPABASE_MFA_AAL2` *(optional strict flag; enrolled TOTP users already enforce `aal2` automatically)* | New in Stage 5 | Leave unset or `"false"` until existing admins/users enroll Supabase TOTP; verified TOTP users automatically enforce `aal2`. |
| **Distributed Rate Limiting & Proxy Trust** | `RATE_LIMIT_TRUSTED_PROXY_HOPS`, `RATE_LIMIT_TRUSTED_PROXY_CIDRS`, `RATE_LIMIT_TRUST_CLOUDFLARE_HEADERS`, `RATE_LIMIT_TRUST_X_REAL_IP`, `RATE_LIMIT_BUCKET_PEPPER` | New in Stage 2/5 | Defaults safely fail closed / bind Render proxy edge; set `RATE_LIMIT_BUCKET_PEPPER` before live rollout. |
| **Key Rotation Envelopes** | `USER_2FA_ENCRYPTION_KEY_PREVIOUS`, `ADMIN_2FA_ENCRYPTION_KEY_PREVIOUS`, `B2_PRIVATE_DATA_ENCRYPTION_KEY_PREVIOUS`, `KYC_DATA_ENCRYPTION_KEY_PREVIOUS` | Optional during rotation | Populate only during zero-downtime key-rotation windows. |
| **Legacy Exportable Hot-Wallet Keys** | `DEPOSIT_HD_MNEMONIC`, `BTC_HOT_WALLET_PRIVATE_KEY`, `EVM_HOT_WALLET_PRIVATE_KEY`, `TRON_HOT_WALLET_PRIVATE_KEY`, `LTC_HOT_WALLET_PRIVATE_KEY` | **Present** in legacy Render env inventory | Production signing blocked by `assertLegacyExportableSigningDisabled`. Retain safely until legacy address inventory, balance reconciliation, and HSM/MPC cutover succeed. |
| **Node Runtime Pin** | `NODE_VERSION` / `.node-version` (`24.20.0`) & `package.json` `engines.node` | Requires Render rebuild off candidate | Candidate repo pins `24.20.0` (OpenSSL `>= 3.5.7`) needed for Node crypto & FIPS 203/204/205 readiness. |

---

## 3. Decommission Rule for Legacy Exportable Keys

Never delete `wayones_deposit_hd_mnemonic` or `wayones_*_hot_wallet_private_key` (in Render or Supabase Vault) until **all** of the following checks are signed off:
1. Inventory of every address ever derived from `wayones_deposit_hd_mnemonic` (`wallets`, `wallet_assets`, `crypto_deposit_addresses`, `legacy_quarantined_deposit_addresses`).
2. Zero residual native or token balances and zero unclosed TRON Energy/Bandwidth delegations verified on primary + secondary RPC feeds.
3. Non-exportable HSM/MPC signer cluster is live, attested, backed up via tested quorum recovery drill, and reconciled against new hot-wallet addresses.
4. Encrypted offline archive / dual-custodian backup sealed and retention-logged.
