# Production custody Vault RPC export-control audit — 2026-12-20

## Finding and disposition

**The deployed production `main` build contains an exposed service-role Vault accessor that can return the deposit mnemonic and hot-wallet private keys.** Production `main` SHA `445458fd1e053df2b6eb1213ad93d636576ac539` predates the candidate app-side guard. The live `public.get_wallet_custody_vault_secret(text)` is `postgres`-owned, `SECURITY DEFINER`, has an empty `search_path`, and is executable by `service_role` only. Its deployed allowlist includes the five exportable signer secrets as well as four public addresses and the read-only TRON API key.

Read-only inspection confirmed the secret *names* exist in `vault.secrets`. No private-key, mnemonic or API-key value was selected, printed or copied.

## Production financial containment

Read-only production snapshot at audit time:

- `platform_settings.withdrawals_enabled = false`.
- `platform_settings.global_kill_switch_active = true`.
- `system_settings.prevent_withdrawals = true`.
- `wallets = 0`; `wallet_assets = 0`; non-zero balance rows = 0; sum available balance = 0; sum in-withdrawal = 0.
- `ledger_entries = 0`; `onchain_deposits = 0`; `onchain_withdrawals = 0`; `withdrawals = 0`.
- The four stored public wallet addresses showed zero supported native/token balances from public chain APIs for BTC, LTC, ETH, BNB, TRON and USDT at the observation time; BTC/LTC mempool balances were zero and the TRON public account response had no token entries.

These observations are not complete historical address reconciliation or proof about every possible token/chain. No key was used, no transaction signed/broadcast, no customer balance moved and no financial control changed. Keep all deposits, withdrawals, sweeps, signing and broadcast gates closed.

## Supabase-managed Vault grants: important platform limitation

Production catalog inspection confirmed the `vault` schema, secret tables and helper functions are owned/granted by `supabase_admin`, not by project role `postgres`. The standard Vault setup grants `service_role` schema `USAGE`, table `SELECT`/`DELETE` and helper-function `EXECUTE`; `postgres` receives the same privileges with grant option. The direct ACL entries show `supabase_admin` as grantor.

Supabase's current knowledge-base guidance explicitly says these grants cannot be revoked by project `postgres`: the grantor is `supabase_admin`, not `postgres`; PostgreSQL records the original grantor and the role cannot revoke another role's grants. The knowledge base also says `vault` is not an exposed Data API schema and cannot be added through the Dashboard's Exposed Schemas setting. Normal API clients therefore cannot query Vault directly, even though the managed grants remain. Data API requests can reach Vault only if Vault is exposed or an exposed-schema function running as `service_role` reads from Vault.

Reference: https://supabase.com/kb/troubleshooting/revoking-privileges-on-storage-pg_cron-vault-and-extension-objects-has-no-effect-916576 (updated 2026-11-04). PostgreSQL grant/revoke behavior: https://www.postgresql.org/docs/current/sql-revoke.html.

Do not add ineffective `REVOKE` statements for the Supabase-managed Vault objects. Previous disposable PG17 versions attempted this and correctly failed their postconditions because the grants remain. The current candidate preserves and reports the managed Vault grants rather than claiming they were removed.

## Effective candidate hotfix: close the exposed public RPC

Applied production migration file: `supabase/migrations/20261220053225_deny_exportable_custody_vault_secret_reads.sql`.

Supabase's migration-apply service recorded the applied production version as `20261220053225`; this is the service-generated timestamp, not the originally prepared `20261218122211`. It is a single hotfix, not a batch deployment of the remaining migration backlog. Do not run `db push` until the other pending migrations have been semantically reconciled and ordered.

Preflight verifies the exact public RPC signature, `postgres` ownership, `SECURITY DEFINER`, empty `search_path`, service-role-only execution ACL and the expected old deployed function-body fragments. It refuses unexpected function drift. It then replaces only `public.get_wallet_custody_vault_secret(text)` with an explicit allowlist:

- **Denied** with SQLSTATE `42501`, error code `CUSTODY_EXPORTABLE_SIGNING_DISABLED`: `wayones_deposit_hd_mnemonic`, `wayones_evm_hot_wallet_private_key`, `wayones_tron_hot_wallet_private_key`, `wayones_btc_hot_wallet_private_key`, `wayones_ltc_hot_wallet_private_key`.
- **Still allowed** through this service-role RPC: the public EVM/TRON/BTC/LTC wallet addresses and read-only TRON provider API key.
- Unknown names, blank names and ambiguous duplicate secret records fail closed.

Postflight verifies `postgres` ownership, `SECURITY DEFINER`, empty `search_path`, the five-key deny marker, allowlist shape, and service-role-only execution. The migration does not alter Vault-managed ACLs or Vault secret values. It is idempotent.

This is an **application boundary hotfix**, not a claim that Vault is non-exportable or that a real HSM-backed threshold signer exists. The trusted database owner and Supabase platform administrators remain privileged.

## Public SECURITY DEFINER wrapper review

Read-only inspection covered all production functions whose definitions reference `vault.secrets` or `vault.decrypted_secrets`. The only public, service-role-callable accessor returning an arbitrary Vault value was `public.get_wallet_custody_vault_secret(text)`; the candidate narrows that function.

`public.get_wallet_custody_runtime_readiness()` checks secret presence and returns blocker/count metadata only. `public.get_wallet_provider_probe_configuration()` returns backend RPC endpoint configuration. `public.get_wallet_tron_provider_api_key()` returns the dedicated read-only provider credential. `public.verify_deposit_confirmation_worker_signature(...)` reads a separate HMAC secret internally and returns a boolean. Account-deletion Vault-backed wrappers inspected do not grant execution to `service_role`. No other exposed service-role function returning the mnemonic or private hot-wallet keys was found.

These are read-only source/catalog findings; the function inventory should be repeated after a production deployment or schema change.

## Disposable PG17 regression

`tests/rehearsal-custody-vault-deny-exportable-secrets.pg17.mjs` creates synthetic test-only Vault values and a Supabase-like role layout (`supabase_admin` owns Vault objects; non-superuser `postgres` applies the migration; `service_role` has the same Supabase-managed Vault grants). It verifies:

- Baseline public custody RPC would return a synthetic mock private key before the migration.
- The migration is applied twice by the non-superuser `postgres` role (idempotency).
- All five exportable signer secret names fail through the service-role public RPC with `42501` / `CUSTODY_EXPORTABLE_SIGNING_DISABLED`.
- Public wallet address and the mock read-only TRON API credential remain available through the approved public RPC.
- `anon` and `authenticated` cannot execute the custody RPC.
- Supabase-managed Vault grants remain present as expected and are **not** represented as revoked.
- The function retains `postgres` ownership, `SECURITY DEFINER`, empty `search_path` and service-role-only execution.

Local execution is skipped on this Windows session because the logged-in identity belongs to the local Administrators group; this is not a local PG17 pass. Hosted run 47 (`50586061401`) and run 48 (`50586093644`) on candidate `308f8384` both passed the dedicated Vault export-control rehearsal 1/1 and the full PG17 matrix 35/35 (zero failures/skips).

## Migration-ledger and rollout safety

Production now has **371** applied migration entries. The new record is `20261220053225 / deny_exportable_custody_vault_secret_reads`; the preceding applied head was `20261218122210`. Supabase's apply service assigned the new version using its current timestamp. Many local migrations remain pending between the preceding head and this hotfix timestamp; the migration ledger must be semantically reconciled before any future `db push`.

**This single hotfix has been applied to production.** Independent postflight confirmed the RPC remains postgres-owned, `SECURITY DEFINER`, empty `search_path`, and service-role-only (`anon` and `authenticated` execution false). The stored function definition contains the denial marker and explicit guards for all five mnemonic/private-key names plus the public address allowlist. No Vault value or managed Vault ACL was changed. No Render deployment, Didit activation, wallet balance, or financial release switch was changed.

## Remaining custody blockers

Even after this RPC guard is applied, production still needs independently operated non-exportable signer peers, production mTLS identities, HSM/KMS key wrapping and attestation, operator DKG/refresh ceremony, public-key/address reconciliation, independent rotation/recovery drill and funded end-to-end evidence. `nonExportableSigner` and `onchainScreening` remain false. Commercial mainnet custody is NOT READY.
## Render runtime and legacy environment-variable path review

Read-only Render inspection found the `wayones` service still deploys production `main` SHA `445458fd1e053df2b6eb1213ad93d636576ac539` on the Free plan. The environment-name inventory includes `SUPABASE_SERVICE_ROLE_KEY` plus legacy lowercase names for the mnemonic and four private keys; values were not retrieved.

Exact source review of deployed `main`'s `src/lib/security/custody-vault.ts` found no direct `process.env` read matching any lowercase `wayones_*_private_key` or `wayones_deposit_hd_mnemonic` variable name anywhere in `src/`. The helper selects Supabase Vault whenever service-role config exists. If the custody RPC returns an error for a private key or mnemonic, the function throws `CUSTODY_VAULT_RPC_ERROR` and does not fall back to environment variables. Its canonical uppercase env fallback (`DEPOSIT_HD_MNEMONIC`, `EVM_HOT_WALLET_PRIVATE_KEY`, etc.) is only reached when no Supabase service config exists and is explicitly rejected when `NODE_ENV=production`.

Therefore, with the currently named Render `SUPABASE_SERVICE_ROLE_KEY` configuration, the active deployed custody access path goes through the newly guarded Supabase RPC; the lowercase Render secret names are not read by this main-code path. Their values were not inspected, changed, rotated or deleted. Treat them as dormant legacy secret copies pending a complete worker/consumer inventory and coordinated removal/rotation rather than removing them during the database hotfix.