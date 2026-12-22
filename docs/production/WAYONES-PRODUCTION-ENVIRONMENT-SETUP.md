# WAYONES — Production Environment Variable Setup (Names Only)

**Date:** 2026-12-16  
**Security Rule:** Never print, copy, commit, or request secret values in logs, chat, or documentation. This checklist specifies **variable names, scope, and validation constraints only**.

---

## 1. Render Web & Worker Runtime Environment Names

### Public / Next.js Build-Time & Public Config
| Variable Name | Purpose & Constraints |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Authoritative production HTTPS Supabase project URL (`https://eaiwgfxoiwxepinvcykg.supabase.co`) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Public anon key strictly distinct from service-role key |
| `NEXT_PUBLIC_SITE_URL` | Canonical production HTTPS origin (`https://wayones.onrender.com` or approved custom domain) |
| `NEXT_PUBLIC_HCAPTCHA_SITE_KEY` | hCaptcha sitekey matching Supabase Auth CAPTCHA setup |
| `SUPABASE_AUTH_CAPTCHA_ENABLED` | Set `'true'` strictly once Supabase Auth CAPTCHA verification is live |

### Privileged Server & 2FA Keys (Secret — Never `NEXT_PUBLIC_*`)
| Variable Name | Purpose & Constraints |
|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase service-role secret (Render & server-only) |
| `USER_2FA_ENCRYPTION_KEY` | Dedicated 256-bit (32-byte) key for customer TOTP AES-256-GCM; NEVER rotate without migration plan if users are enrolled |
| `ADMIN_2FA_ENCRYPTION_KEY` | Dedicated 256-bit (32-byte) key for admin TOTP AES-256-GCM + HKDF session/recovery pepper |
| `B2_PRIVATE_DATA_ENCRYPTION_KEY` | Dedicated 256-bit (64 hex chars) key for `PAXONES_B2_PRIVATE_V1` AES-256-GCM encryption |

### Backblaze B2 Media Storage (Server-Only)
| Variable Name | Purpose & Constraints |
|---|---|
| `B2_APPLICATION_KEY_ID` | Private Backblaze B2 key ID scoped to private bucket |
| `B2_APPLICATION_KEY` | Private Backblaze B2 application key |
| `B2_BUCKET_NAME` | Private bucket name (public enumeration disabled) |
| `B2_BUCKET_REGION` | Region code (e.g., `us-east-005`) |
| `B2_ENDPOINT` | Strict `https://s3.<region>.backblazeb2.com` (`lib/b2.ts` rejects non-Backblaze hosts) |

### Custodial XPubs, RPC Providers & Worker Auth
| Variable Name | Purpose & Constraints |
|---|---|
| `DEPOSIT_BTC_XPUB`, `DEPOSIT_LTC_XPUB`, `DEPOSIT_ETH_XPUB`, `DEPOSIT_TRX_XPUB` | **Public account-level xpubs ONLY** (verified by `/api/ready`; zero private keys/mnemonics in app env) |
| `WITHDRAWAL_WORKER_SECRET` | Dedicated secret for withdrawal/cron dispatch authentication |
| `ALCHEMY_WEBHOOK_SIGNING_KEY` | Raw-body HMAC verification key for Alchemy EVM deposit webhooks |
| `ETH_RPC_URL`, `BSC_RPC_URL`, `BTC_RPC_URL`, `LTC_RPC_URL`, `TRON_FULLNODE_URL`, `TRON_SECONDARY_RPC_URL`, `TRON_API_KEY` | Primary & independent secondary RPC endpoints (`TRON_SECONDARY_RPC_URL` must use a distinct host for two-provider TRON quorum) |
| `CUSTODY_SIGNER_ENDPOINT`, `CUSTODY_SIGNER_HMAC_SECRET`, `CUSTODY_SIGNER_KEY_ID` | External non-exportable HSM/KMS/MPC signing gateway credentials (never expose in `NEXT_PUBLIC_*`) |
| `KYT_PROVIDER_NAME`, `KYT_SCREENING_API_URL`, optional `KYT_SCREENING_API_KEY` | PublicAML v2 KYT settings (keyless free API; optional free key increases rate limits; `onchainScreening` remains false until live verified) |
| `ACCOUNT_DELETION_CLEANUP_SECRET`, `LEDGER_RECONCILIATION_SECRET`, `MARKET_PRICE_CRON_SECRET` | Separate high-entropy cron route bearer/HMAC credentials |

### Release Safety & Didit Final-Stage Flags
| Variable Name | Safe Default / Current Rule |
|---|---|
| `WAYONES_DISABLE_DIDIT_KYC` | Keep `'true'` until Gate 9 (owner Didit billing, published workflow, webhook verification) passes |
| `DIDIT_API_KEY`, `DIDIT_WEBHOOK_SECRET`, `DIDIT_WORKFLOW_ID`, `DIDIT_APP_ID`, `DIDIT_CALLBACK_URL` | Leave unset/disabled until owner executes Gate 9 |
| `RESEND_API_KEY` / SMTP Email Vars | Transactional email credentials matching verified domain SPF/DKIM/DMARC |

---

## 2. Supabase Vault & HSM/KMS Readiness Note
- Custody signer keys must NOT remain plaintext in ordinary Render environment variables or exportable Vault entries before customer funds are enabled; provision KMS/HSM/MPC signer endpoints & credentials strictly for isolated signer processes per Gate 3.
