# WAYONES canonical-domain cutover and environment sequencing

**Status:** prepared before custom-domain purchase/configuration. The current canonical origin remains `https://wayones.onrender.com`.

## Decision

Do not connect a custom domain or populate the complete production environment yet. The source must first be promoted as a clean, reviewed release; database-backed financial testing, signer/KYT integrations, abuse controls, health monitoring, backup/recovery operations and provider readiness remain open. A domain purchase is optional brand protection, not a release prerequisite. Keep the current Render hostname as the only active origin until the chosen domain is registered, DNS/TLS is ready and all callbacks have been changed together.

## Canonical origin implementation

The release source now resolves the public origin from `NEXT_PUBLIC_SITE_URL`, then `NEXT_PUBLIC_APP_URL`, with `https://wayones.onrender.com` as the fallback. The value must be a bare HTTPS origin in production (no path, credentials, query, fragment or nonstandard port). HTTP is accepted only for localhost during development. It is never derived from the inbound `Host` header.

The shared resolver is used for OAuth/email URL generation, layout metadata, sitemap and robots metadata. The origin is a `NEXT_PUBLIC_*` value and Next.js inlines public environment values into the production build, so a domain change requires a fresh Render build/deploy; changing only a runtime variable without rebuilding is insufficient for browser bundles and generated metadata.

## Safe cutover sequence after release approval

1. Register the selected domain and place DNS under a managed DNS/WAF provider. Keep the existing Render hostname available during verification; do not enable customer funds during cutover.
2. Attach the domain to the Render web service and confirm the provider-issued DNS records and valid HTTPS certificate. Require HTTPS and choose one canonical host (`www` or apex); redirect the alternate host to it.
3. Set both `NEXT_PUBLIC_SITE_URL` and `NEXT_PUBLIC_APP_URL` to the exact canonical HTTPS origin in the Render build environment. Run a fresh deployment only from a reviewed release commit.
4. Update Supabase Auth Site URL and redirect allowlist, including `<origin>/auth/callback`, and update Google/Discord OAuth redirect/provider settings as required by the Supabase Auth configuration.
5. Update Didit application website, terms, privacy, redirect allowlist and callback URL (`<origin>/dashboard/kyc/callback`). Update the disabled webhook destination URL to `<origin>/api/webhooks/didit`; verify a signed provider test before enabling KYC. Keep Didit KYC disabled until the correct published KYC+AML workflow, billing/quota, region policy and signed deliveries are verified.
6. Verify email trade URLs and logo, sitemap, robots, Open Graph metadata, reset-password links, OAuth popup `postMessage` origin and all redirects use only the chosen origin. Check old-origin links do not become an open redirect or bypass the canonical host policy.
7. Enable managed WAF/rate rules and monitor them before public traffic. Keep Render's origin hostname protected against direct-origin bypass where the platform supports a safe origin restriction; never trust arbitrary `X-Forwarded-For` headers.
8. Re-run build, typecheck, browser tests, auth redirects, provider callbacks, health checks and public security-header checks on the custom domain. Only then retire obsolete callbacks and old canonical links.

## Environment setup phases

### Phase A ? reviewed application deployment

After the clean release is approved, configure only the app's core values in Render: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` (server-only), `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_APP_URL`, and any already-provisioned independent admin/user encryption keys. Validate presence and distinctness via the protected diagnostics route; never print values or put secrets in source control/chat. `NEXT_PUBLIC_*` values are public and must never contain service keys.

### Phase B ? feature-specific integrations

Configure only after each integration is ready: B2 object storage, hCaptcha + Supabase Auth CAPTCHA, independent email Edge Function SMTP/auth secret, chain provider endpoints and provider-issued API keys, Alchemy webhook signing, and Didit API/workflow/webhook credentials. Each credential belongs in its documented provider/Render/Supabase secret store. Avoid duplicate legacy aliases and coordinated-secret rotation without identifying every caller.

### Phase C ? custody and financial execution

Do not populate exportable hot-wallet private keys or mnemonics in the ordinary app environment as a substitute for independent non-exportable HSM/KMS/MPC signing. Do not set public-xpub/provisioning, deposit credit, sweep broadcast, withdrawal broadcast/settlement, UTXO withdrawal, internal financial settlement or other worker approvals until the offline key ceremony, signer policy, on-chain KYT, schema-matched DB tests and chain test vectors have independently passed. Keep all money-moving Cron dispatch paused and customer-fund switches disabled.

## Health-check distinction

Use `GET /api/health` as the Render service liveness/health-check path: it only confirms the web process responds and discloses no secrets. Do **not** use `/api/ready` as an instance liveness probe: that endpoint is configuration readiness and intentionally returns 503 when service-role configuration or public-xpub configuration is missing/disabled. `/api/ready` is not a custody or database/worker certification either.

## Current work boundary

This document and the canonical-origin code changes are local to the release worktree. They have not been committed, pushed, merged or deployed. No custom domain was bought or connected, and no production secrets or feature flags were changed for this domain work.


## Render environment name-only inventory (2026-12-16)

The Render service environment API was queried for variable **names only**; no values, key material or secrets were read. It returned direct service keys for the Supabase URL, anon key and service-role key; both canonical URL aliases; hCaptcha site and server keys; public xpub variables; selected BTC/LTC/TRON backup-provider values; and worker feature-gate names. `PORT` is platform-managed. The inventory contained no `DIDIT_*` variables, which is consistent with the intentional KYC disable state.

The direct service list did not show these groups of names: `ADMIN_2FA_ENCRYPTION_KEY`, `USER_2FA_ENCRYPTION_KEY`, `KYC_DATA_ENCRYPTION_KEY`, `B2_PRIVATE_DATA_ENCRYPTION_KEY`; Backblaze B2 credentials; `EMAIL_FUNCTION_AUTH_SECRET`; Alchemy webhook signing key; and several primary chain RPC/finality/conflict-proof endpoints (including `ETH_RPC_URL`/`EVM_RPC_URL`, `BSC_RPC_URL`, `TRON_RPC_URL`, `BTC_RPC_URL`, and the BTC/LTC finality and conflict-proof endpoints). The Render list-names API omits variables inherited from linked environment groups, so this is a direct-service-name observation, not proof that a value is absent from every group or external secret store. Values were not inspected or validated.

Do not generate replacement encryption keys to fill the apparent gaps. First confirm whether these keys already protect enrolled 2FA/KYC/private-object records and, if so, preserve their exact versions and plan recovery/rotation. Configure provider-only and chain endpoint variables only once the matching providers and their test fixtures are approved. Didit remains intentionally last and disabled pending application/workflow/compliance/billing/signature readiness.
