# Step 84 and Step 10 — service-secret hygiene and Render metadata audit (2026-11-29)

## Scope and method

Repository `tkishanmkm/cleanp2p`, branch `main`; production Supabase `paxonesflow` (`eaiwgfxoiwxepinvcykg`); Render service `wayones` (`srv-dc1eip942hec73a581n0`). Source inspection scanned 647 TS/TSX/JS files and extracted secret-like process environment references. The local file `C:\Users\theki\OneDrive\Documents\test env\Paxones.env` was parsed in memory only to compare key presence, byte-length gate and value equality. No secret value, prefix, suffix, digest or raw length was emitted or stored in the report.

## Positive findings

- Local secret-bearing env file exists outside the repository. `.gitignore` explicitly ignores `.env` and `.env.*`; `git check-ignore` confirmed `.env`, `.env.local`, `.env.production` are ignored. `git ls-files` returned no tracked `.env` or private key/certificate files; only `.env.example` is tracked.
- The code's `isStrongInternalSecret` helper rejects placeholders/whitespace and requires at least 32 UTF-8 bytes. The targeted local worker/cron secrets that are present pass the length gate; this is not proof of randomness, uniqueness, rotation, or safe storage.
- Current Render metadata confirms service `wayones` is attached to `https://github.com/tkishanmkm/cleanp2p`, branch `main`, Free plan, Singapore, `https://wayones.onrender.com`, one instance, not suspended, with Node/Bun build/start commands. `autoDeploy=yes` and trigger `commit` mean a future main commit/push may automatically deploy. No push was performed.

## Confirmed local configuration gaps / concerns

- Targeted local secret keys absent: `USER_2FA_ENCRYPTION_KEY`, `ADMIN_2FA_ENCRYPTION_KEY`, `B2_PRIVATE_DATA_ENCRYPTION_KEY`, `KYC_DATA_ENCRYPTION_KEY`, and `WALLET_PROVISIONING_SECRET`. These are not optional placeholders in their respective code paths: the 2FA, private-B2 and KYC encrypt/decrypt helpers fail closed if their dedicated 32-byte encryption keys are missing; wallet provisioning refuses the internal service-secret path if its credential is not configured.
- `Paxones.env` has no equivalent dedicated key for those features locally. The two 2FA keys must be distinct cryptographically random 32-byte values; B2 and KYC encryption keys are separate 32-byte hex values; provisioning bearer must match the Vault-side `wallet_provisioning_bearer` configuration.
- Read-only production Vault check returned `vault.secrets` row count 0. This does not disclose or prove the absence of Render environment variables, but no Vault-backed provisioning bearer was found in Supabase Vault.
- The local file has `CRON_SECRET`, `CRON_SECRET_KEY`, and `WORKER_SECRET` set to identical values. Source routes accept overlapping combinations of these names across cron, admin reconciliation, withdrawal dispatch and worker endpoints. This creates a shared credential blast radius; it may be legacy compatibility, but should be replaced by route/service-specific credentials after deployment coordination.
- Some provider-specific values (for example Alchemy signing and B2 access-key entries) are present but do not meet the generic 32-byte heuristic. This heuristic is intended for internal tokens; provider-issued credentials should be checked against the provider's own required format rather than judged by this generic test.
- `Paxones.env` is under a OneDrive path, not a dedicated secret manager. It is outside Git but not demonstrated to be an approved production secret store.

## Production verification limits

- Render `get_service` metadata does not return environment variable names or values. The available Render MCP tools do not expose a read-only environment-variable listing. Render CLI is not installed on the Windows machine. Therefore Render secrets, environment groups, and the deployed values for 2FA/B2/KYC/provisioning cannot be confirmed in this audit.
- No environment variable was created, overwritten, deleted, rotated or redeployed. Do not use the local file as authority for deployed production values.
- Required release tasks: inspect Render Environment/Environment Groups key names and presence without displaying values; confirm all dedicated keys are present, correctly formatted and distinct; confirm the Supabase Vault provisioning bearer exists and matches the deployed environment credential without printing either; replace shared CRON/WORKER credential aliases with dedicated service tokens in a coordinated change; store secret backups/rotation records in the owner's approved vault/secret manager.

## Result

Step 84 remains OPEN because deployed Render configuration and approved secret-store custody cannot be verified, dedicated local encryption/provisioning keys are missing, and multiple worker/cron aliases share one credential. Step 10 remains OPEN because service metadata is verified but deployed environment/health and any custom domain are not. No database mutation, Render mutation, secret generation/rotation, commit, push or deploy occurred.