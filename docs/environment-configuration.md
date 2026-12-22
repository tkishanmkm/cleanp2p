# WAYONES environment configuration guide

This guide separates application variables from Supabase Edge Function secrets and provider-owned credentials. It contains names and instructions only; do not commit secret values.

## Deployment targets

- GitHub repository: tkishanmkm/cleanp2p
- Release branch: main
- Render service: wayones on the Free plan
- Supabase production project: paxonesflow (eaiwgfxoiwxepinvcykg)
- Current public application URL: https://wayones.onrender.com

The source now resolves a single canonical public origin from `NEXT_PUBLIC_SITE_URL`, then `NEXT_PUBLIC_APP_URL`, with the Render URL as a safe fallback. Both variables must contain the exact same bare HTTPS origin in production (for example `https://app.example.com`, with no path/query/fragment). A custom domain is not required for development or the current Render-hosted site. Do not set these values to an unverified domain: first attach the domain to Render, complete DNS and TLS, and then change both values together. Because Next.js compiles `NEXT_PUBLIC_*` values into client bundles and generated metadata, changing them requires a fresh build/deploy. Keep Supabase Auth, OAuth, Didit, password-reset, webhook and provider callbacks aligned with that canonical origin before switching traffic.

Set server secrets in the Render Environment page and Edge Function secrets in Supabase. Do not put secrets in NEXT_PUBLIC_* variables, browser code, source control, screenshots, or chat. Never put private/service-role keys or wallet signing keys in any NEXT_PUBLIC_* variable.

## Required / core app settings

| Variable | Purpose / owner | Guidance |
|---|---|---|
| NEXT_PUBLIC_SUPABASE_URL | Supabase project API URL | Set to the production project URL above. |
| NEXT_PUBLIC_SUPABASE_ANON_KEY | Supabase public anon key | Obtain from the Supabase API Keys page; never substitute the service-role key. |
| SUPABASE_SERVICE_ROLE_KEY | Privileged server-side database access | Must be the private service-role key from the production Supabase project, stored only in Render server environment. Never generate a random replacement. |
| NEXT_PUBLIC_SITE_URL | Canonical app origin / Didit callback base | Set to https://wayones.onrender.com. |
| NEXT_PUBLIC_APP_URL | Compatibility alias for app origin | Keep equal to NEXT_PUBLIC_SITE_URL if both are used. |
| NEXT_PUBLIC_HCAPTCHA_SITE_KEY | Browser hCaptcha key | Obtain from hCaptcha; public key only. |
| HCAPTCHA_SECRET_KEY | Server-side hCaptcha verification | Obtain from hCaptcha; keep private. |
| SUPABASE_AUTH_CAPTCHA_ENABLED | Whether Supabase Auth CAPTCHA enforcement is enabled | Keep false until Supabase Auth CAPTCHA and hCaptcha secret are configured in the Supabase dashboard. |
| NEXT_PUBLIC_ALCHEMY_API_KEY | Optional browser-facing Alchemy app key | Provider-issued; do not generate. |

Optional server aliases read by the Supabase server client are SUPABASE_URL and SUPABASE_ANON_KEY. Prefer the NEXT_PUBLIC_SUPABASE_* values already consumed by the app. NODE_ENV is runtime-managed by Next.js and should not be manually set on Render.

## Internal application / worker authentication

These are high-entropy shared tokens, not encryption keys. Generate a value only after checking that the corresponding integration does not already have one configured. Reuse the same value only across the exact caller/callee pair; keep different purposes separate.

| Variable | Used for | Generation |
|---|---|---|
| CHAIN_INGEST_SECRET | Internal chain-ingest route | Can be generated with the PowerShell helper. |
| CRON_SECRET_KEY | Internal cron route authentication; CRON_SECRET is a compatibility alias | Can be generated with the helper. Configure the actual name expected by the scheduler. |
| DEPOSIT_WORKER_SECRET | Deposit/indexer worker authentication | Can be generated with the helper after checking caller configuration. |
| WITHDRAWAL_WORKER_SECRET | Withdrawal dispatch worker authentication | Can be generated with the helper after checking caller configuration. Keep withdrawal feature gates disabled until the workflow is fully validated. |
| `WAYONES_P2P_EXPIRY_WORKER_SECRET` | Optional dedicated trade-expiry worker authentication | Can be generated with the helper if this dedicated credential is used. |
| `ACCOUNT_DELETION_CLEANUP_SECRET` | Dedicated account-deletion cleanup cron authentication | Separate high-entropy token matching the cleanup cron caller. |
| `LEDGER_RECONCILIATION_SECRET` | Dedicated ledger reconciliation cron authentication | Separate high-entropy token for `/api/cron/reconcile*`. |
| `MARKET_PRICE_CRON_SECRET` | Dedicated price-refresh cron authentication | Separate high-entropy token for `/api/cron/update-prices`. |
| GAS_ORACLE_SECRET | Internal gas-oracle route | Can be generated with the helper. |
| EMAIL_FUNCTION_AUTH_SECRET | Authenticates the app-to-send-email Edge Function call | Can be generated with the helper; the exact same value must be set in the app and the Supabase Edge Function. |
| BLOCKCHAIN_WEBHOOK_SECRET | Webhook authentication, where the sending provider supports a custom shared secret | Do not assume this replaces a provider signature key. Verify the receiving route contract first. |
| WALLET_PROVISIONING_SECRET | Internal wallet-provisioning route | Do not generate/set until its Vault counterpart and caller contract are reconciled. Current code comment names Vault secret wallet_provisioning_bearer, but that name was absent from the production Vault name-only inventory at the time of this audit. |
| WORKER_SECRET | Legacy fallback accepted by withdrawal dispatch | Compatibility only; prefer the dedicated secret. |

The PowerShell helper generates candidates for the internal secrets marked “Can be generated”. It does not deploy or configure them. The current local PowerShell environment cannot prove whether Render, Supabase, or another caller already has an active value. Confirm remote settings before using a generated candidate. Never overwrite a live credential without a planned coordinated rotation.

## Encryption keys — never regenerate during routine setup

| Variable | Purpose | Format |
|---|---|---|
| ADMIN_2FA_ENCRYPTION_KEY | Administrator TOTP secret encryption | 32 bytes; code accepts 64 hex chars, 32 UTF-8 bytes, or canonical Base64. |
| USER_2FA_ENCRYPTION_KEY | User TOTP secret encryption | 32 bytes; code accepts 64 hex chars, 32 UTF-8 bytes, or canonical Base64. |
| KYC_DATA_ENCRYPTION_KEY | Private KYC object encryption | 32 bytes encoded as 64 hexadecimal characters. |
| B2_PRIVATE_DATA_ENCRYPTION_KEY | Private Backblaze B2 object encryption | Dedicated 32-byte key encoded as 64 hexadecimal characters. |

These keys can protect existing encrypted records and objects. Never replace them just to make a deployment pass. A change requires a verified backup, key-version/migration plan, and tested decrypt/re-encrypt process. Do not store these values in source control or generate replacements without an explicit key-rotation plan.

## Custodial wallet / blockchain — provider or controlled key ceremony required

| Variable | Source / instruction |
|---|---|
| DEPOSIT_HD_MNEMONIC | Root deposit derivation secret; create and store through an offline custody key ceremony. Never generate with this generic helper or paste into chat. |
| EVM_HOT_WALLET_ADDRESS, EVM_HOT_WALLET_PRIVATE_KEY | EVM custody address/key pair; independently verify address derivation and signing policy. |
| TRON_HOT_WALLET_ADDRESS, TRON_HOT_WALLET_PRIVATE_KEY | TRON custody address/key pair; do not reuse EVM private keys. |
| BTC_HOT_WALLET_ADDRESS, BTC_HOT_WALLET_PRIVATE_KEY | Bitcoin custody address/key pair. |
| LTC_HOT_WALLET_ADDRESS, LTC_HOT_WALLET_PRIVATE_KEY | Litecoin custody address/key pair. |
| EVM_XPUB, TRON_XPUB, BTC_XPUB, LTC_XPUB, PUBLIC_PLATFORM_XPUB | Public derivation material; verify network, account path, ownership and multiple derivation fixtures before enabling address provisioning. Xpubs are not private keys but still disclose wallet activity. |
| PUBLIC_XPUB_DERIVATION_ENABLED | Address-derivation gate; keep false until derivation fixtures have been independently validated. |

Never create wallet mnemonics/private keys from the helper, never share them in chat, and never enable payouts solely because the variables exist.

## Blockchain endpoints, provider keys and contracts

| Variable | Guidance |
|---|---|
| ETH_RPC_URL, EVM_RPC_URL, BSC_RPC_URL, TRON_RPC_URL, BTC_RPC_URL | RPC endpoints; obtain from selected providers and verify network/chain ID. BTC_RPC_URL is read by the central config helper but was missing from the previous example file. |
| BTC_MEMPOOL_API, BTC_SECONDARY_UTXO_API, LTC_MEMPOOL_API, LTC_SECONDARY_UTXO_API | Public/explorer API endpoints; defaults exist for some entries. Verify current provider service and limits. |
| ALCHEMY_WEBHOOK_SIGNING_KEY | Alchemy-issued webhook signing key; never randomly generate. |
| USDT_CONTRACT_ERC20, USDT_CONTRACT_BEP20, USDT_CONTRACT_TRC20 | Token contract identifiers. Verify against authoritative mainnet contracts; code contains fixed payout-contract safeguards, so do not override casually. |
| BTC_NETWORK | Network selector; use the intended network only after test-chain validation. |

## Backblaze B2 object storage

Canonical names: B2_APPLICATION_KEY_ID, B2_APPLICATION_KEY, B2_BUCKET_NAME, B2_BUCKET_REGION, and B2_ENDPOINT. The provider supplies key IDs, application keys, bucket and endpoint information. Do not generate these.

Compatibility aliases read by the current storage helper include B2_ACCESS_KEY_ID, B2_KEY_ID, B2_SECRET_ACCESS_KEY, B2_APP_KEY, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_BUCKET_NAME, B2_REGION, AWS_REGION, and AWS_ENDPOINT_URL. Prefer the canonical B2 names, not multiple competing aliases. B2_BUCKET_ID is present in the example inventory but should be verified against the actual code path before treating it as a runtime requirement.

## Didit KYC, email and hCaptcha provider settings

- Didit provider-owned values: DIDIT_API_KEY, DIDIT_WORKFLOW_ID, DIDIT_APPLICATION_ID, DIDIT_WEBHOOK_SECRET, KYC_DOCUMENT_FINGERPRINT_SECRET (required >= 32-byte HMAC-SHA256 key for private duplicate-document fingerprinting in `public.kyc_identity_fingerprints` without storing raw document numbers on `profiles`); optional DIDIT_API_URL defaults to the approved Didit endpoint. DIDIT_WEBHOOK_PREVIOUS_SECRET is only for the documented key-rotation overlap window.
- Supabase send-email Edge Function secrets: EMAIL_FUNCTION_AUTH_SECRET, SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, SMTP_FROM. SMTP values belong in Supabase Edge Function secrets, not browser-visible variables. The email auth secret must match the app-side caller secret.
- hCaptcha values: NEXT_PUBLIC_HCAPTCHA_SITE_KEY (public) and HCAPTCHA_SECRET_KEY (server-side), both provider-issued.
- OAuth client IDs/secrets and callback allowlists are managed in Google/Discord/Supabase dashboards; they are not generated by this script and should not be placed in NEXT_PUBLIC_* unless a provider explicitly documents a public client ID.

## Supabase Edge Function runtime values

Supabase Edge Functions read SUPABASE_URL and either SUPABASE_SECRET_KEYS (preferred platform-provided service API key object) or the legacy SUPABASE_SERVICE_ROLE_KEY fallback. These may be injected by the Supabase runtime; do not create a fake replacement. The send-email function reads its six email/auth secrets as listed above.

## Feature flags — keep disabled until release gates are met

- `ENABLE_WITHDRAWALS=false`
- `ENABLE_UTXO_WITHDRAWALS=false`
- `PUBLIC_XPUB_DERIVATION_ENABLED=false`
- `WAYONES_WORKER_ENABLE_CONFIRMED_SWEEP_MONITOR=false` unless the observation-only monitor is deliberately enabled and its cron validated.
- `SUPABASE_AUTH_CAPTCHA_ENABLED=false` until the Auth CAPTCHA integration is confirmed complete.
- `PAXONES_ATOMIC_ADMIN_BALANCE_ENABLED=false` (Render server env; keep disabled until isolated DB rehearsal passes)
- `PAXONES_ATOMIC_DISPUTE_SETTLEMENT_ENABLED=false` (Render server env; keep disabled until isolated DB rehearsal passes)
- `PAXONES_ATOMIC_DISPUTE_SPLIT_SETTLEMENT_ENABLED=false` (Render server env; keep disabled until isolated DB rehearsal passes)

## Additional worker, UTXO, TRON, and gas-funding variables

| Variable | Purpose / owner | Storage | Validation |
|---|---|---|---|
| `DEPOSIT_SWEEPER_CRON_SECRET` | Dedicated deposit-sweeper cron auth | Render server env + Vault (`wayones_deposit_sweeper_worker_token`) | 64-hex high-entropy token; never reuse `CRON_SECRET_KEY` |
| `RUN_STANDALONE_WORKER` | Enables the optional standalone `dist/worker.js` loop | Local/isolated worker host only; not the target production scheduler | Keep unset/false for production. The approved target is Supabase Cron dispatch, not a Render wallet worker. Do not enable this flag without an explicit architecture change approval |
| `BTC_CONFLICT_PROOF_API`, `BTC_FINALITY_API`, `BTC_MEMPOOL_BACKUP_API`, `BTC_REQUIRED_CONFIRMATIONS` | UTXO conflict/finality/quorum endpoints & depth | Render / worker server env | HTTPS allowlisted hosts; `BTC_REQUIRED_CONFIRMATIONS` integer >= 3 |
| `LTC_CONFLICT_PROOF_API`, `LTC_FINALITY_API`, `LTC_MEMPOOL_BACKUP_API`, `LTC_REQUIRED_CONFIRMATIONS` | LTC conflict/finality/quorum endpoints & depth | Render / worker server env | HTTPS allowlisted hosts; `LTC_REQUIRED_CONFIRMATIONS` integer >= 6 |
| `TRON_BACKUP_RPC_URL`, `TRON_SECONDARY_RPC_URL`, `TRON_EVENT_SERVER`, `TRONGRID_API_URL` | TRON primary/secondary quorum & event endpoints (mainnet only) | Render / worker server env | HTTPS mainnet hosts; distinct host from primary `TRON_RPC_URL` required for two-source TRON quorum |
| `CUSTODY_SIGNER_ENDPOINT`, `CUSTODY_SIGNER_HMAC_SECRET`, `CUSTODY_SIGNER_KEY_ID` | External non-exportable HSM/KMS/MPC remote signer gateway | Render / worker server env | Separate mTLS/HMAC signing authority; must never be exposed in `NEXT_PUBLIC_*` or browser bundles |
| `KYT_PROVIDER_NAME`, `KYT_SCREENING_API_URL`, optional `KYT_SCREENING_API_KEY` | PublicAML v2 KYT (keyless; free key only raises throughput) | Render / worker server env | API key is optional; provider outage/partial evidence fails closed; keep source `onchainScreening` capability disabled until live screening and compliance review are verified |
| `EVM_GAS_FUNDING_BUFFER_BNB`, `EVM_GAS_FUNDING_BUFFER_ETH`, `GAS_FUNDING_COOLDOWN_SECONDS`, `GAS_FUNDING_DAILY_LIMIT_BNB`, `GAS_FUNDING_DAILY_LIMIT_ETH`, `GAS_FUNDING_DAILY_MAX_OPS`, `HOT_WALLET_BNB_MIN_RESERVE`, `HOT_WALLET_ETH_MIN_RESERVE`, `HOT_WALLET_TRX_MIN_RESERVE` | Gas-funding safety caps & hot-wallet reserves | Render / worker server env | Positive numeric bounds; enforced by `sweeperWorker` |

These switches do not replace runtime, provider, database and test readiness checks. Never enable mainnet withdrawals as part of an environment-variable setup exercise.

## Audit on Windows PowerShell 5.1 / PowerShell 7

From the repository root, run:

    powershell -ExecutionPolicy Bypass -File .\scripts\audit-environment.ps1

The script scans source/config code for environment-variable references, compares them with .env.example, and checks the current PowerShell process for variable names only. It skips .env and every .env.* file, and never prints variable values.

To generate local candidates for the limited set of internal shared tokens:

    powershell -ExecutionPolicy Bypass -File .\scripts\audit-environment.ps1 -GenerateSafeSecrets

The script writes generated candidates to %LOCALAPPDATA%\Wayones\env-audit\ in a folder restricted to the current Windows user, SYSTEM and local Administrators. It prints only variable names and the output path, not the values. The file is a local handoff artifact; review remote settings before configuring anything. It deliberately does not generate encryption keys, mnemonics, xpubs, wallet addresses/private keys, provider credentials, Supabase service-role keys, OAuth credentials, SMTP credentials, or B2 credentials.

Scope limitation: This is a static source/config scan, not proof that a third-party dashboard or Supabase Vault contains a correct value. Dynamic property access, external provider settings, and dashboard-only secrets require separate verification.

## Supabase Auth and Edge Function owner checklist

- **Leaked-password protection (`auth_leaked_password_protection`):** Currently disabled in Supabase Auth. Check your Supabase plan terms before enabling HaveIBeenPwned password checks (do not upgrade plans without explicit owner approval).
- **MFA options (`auth_insufficient_mfa_options`):** Enable additional Supabase Auth MFA methods (e.g., TOTP) in the Supabase Auth dashboard if required alongside the application's encrypted 2FA flows.
- **Retired `exec-sql` Edge Function:** Deployed version 9 (`verify_jwt=true`) is a retired HTTP 410 stub with zero local callers. Delete it from the Supabase dashboard only when explicitly approved by the owner.
- **Internal worker-table RLS migration:** Applied to production on 2026-12-15 as `20261215064453_enable_rls_on_internal_worker_tables`. Production postflight verified restrictive RLS on all five internal worker tables. The older `20261211180000_enable_rls_on_internal_worker_tables.sql` source was superseded; do not apply it. Always check the current production migration ledger before any future schema rollout.
