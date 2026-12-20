# Production custody Vault RPC export-control audit — 2026-12-20

## Finding

**The deployed production `main` code can currently retrieve exportable custody secrets through the Supabase Vault RPC.** The live `public.get_wallet_custody_vault_secret(text)` is owned by `postgres`, SECURITY DEFINER, has an empty search path and is executable by `service_role` only. The production `main` commit `445458fd1e053df2b6eb1213ad93d636576ac539` does not yet contain the candidate's production guard inside `readSecretFromVaultOrTestEnv`; with its service-role configuration, the older code can request all Vault allowlist entries.

Read-only catalog inspection found these secret names present in `vault.secrets`: deposit HD mnemonic, EVM/TRON/BTC/LTC hot-wallet private keys, and the corresponding four public hot-wallet address records. **No private-key or mnemonic values were selected or read.**

## Current financial containment

Read-only production checks at this audit time:

- `platform_settings.withdrawals_enabled = false`.
- `platform_settings.global_kill_switch_active = true`.
- `system_settings.prevent_withdrawals = true`.
- `wallets = 0`; `wallet_assets = 0`; non-zero balance rows = 0; sum available balance = 0; sum in-withdrawal = 0.
- `ledger_entries = 0`; `onchain_deposits = 0`; `onchain_withdrawals = 0`; `withdrawals = 0`.
- All four stored public hot-wallet addresses returned zero supported-asset balances from their public chain APIs: BTC, LTC, ETH, BNB, USDT (ERC20/BEP20) and TRX/USDT (TRC20). BTC/LTC mempool balance was also zero; TRON public account response showed no token entries.
- No private key was used to sign, no transaction was broadcast, and no balances or controls were changed.

These zero-balance checks reduce the immediate migration risk but do not amount to a complete historical address reconciliation, chain archive review, or proof that every possible token/chain is empty. Keep the kill switch and all deposit/withdrawal/sweep/broadcast gates closed.

## Candidate database-side guard

Candidate migration: `supabase/migrations/20261220360000_deny_exportable_custody_vault_secret_reads.sql`.

It preflights the live function signature, owner, SECURITY DEFINER status, empty `search_path`, existing service-role-only ACL and expected old body. It then replaces the function body with a stricter allowlist:

- Denied to the application service role: `wayones_deposit_hd_mnemonic`, `wayones_evm_hot_wallet_private_key`, `wayones_tron_hot_wallet_private_key`, `wayones_btc_hot_wallet_private_key`, `wayones_ltc_hot_wallet_private_key`.
- Still available to the application service role: public EVM/TRON/BTC/LTC hot-wallet addresses and the read-only TRON provider API key.

The RPC remains owned by `postgres`, SECURITY DEFINER with empty search path, and service-role-only. It does not delete, alter or rotate any Vault entry. The candidate throws SQLSTATE `42501` with a non-secret error code for exportable signer material. It is idempotent and has strict pre/post checks; no ACL widening or new table/policy is introduced.

Candidate disposable rehearsal: `tests/rehearsal-custody-vault-deny-exportable-secrets.pg17.mjs` creates synthetic test-only secrets, verifies that the old implementation can retrieve a mock key, applies the migration twice, verifies the five exportable secrets are denied, verifies public addresses and the TRON API key remain available, and checks role ACL/owner/SECDEF/search-path invariants.

## Verification status and production application

- The migration prefix validator now scans 686 local files with 686 unique valid prefixes.
- Test file syntax check and `git diff --check` pass.
- The local disposable PostgreSQL 17 test is skipped on this Windows session because the connected account is in the local Administrators group; this is **not** counted as a local rehearsal pass.
- Hosted disposable PostgreSQL 17 execution is required before applying this migration to production. The workflow path filters include `supabase/migrations/**` and `tests/rehearsal-*.pg17.mjs`, so pushing the candidate migration/test will trigger the hosted matrix.
- **Production has not yet received this migration.** The production migration ledger is already behind the candidate branch, and the broader semantic migration crosswalk is incomplete. Do not apply the rest of the candidate migration backlog or deploy the branch as a single batch.
- Apply this targeted safety migration to production only after the new hosted PostgreSQL 17 rehearsal passes and the Supabase migration-record behavior is confirmed. After application, query the RPC definition and ACLs, and execute a service-role-context assertion that all five exportable secret names raise `42501` without selecting or returning the secret values. Verify addresses and read-only TRON API access remain intact.

## Remaining custody blockers

Blocking exportable secret retrieval does not complete custodial signing. Production still needs independently hosted non-exportable signer peers, production mTLS, HSM/KMS key wrapping/attestation, operator DKG/refresh ceremony, public-key/address reconciliation, rotation/recovery evidence and a funded end-to-end test before custody signing can be enabled. The source-controlled `nonExportableSigner` and `onchainScreening` capabilities remain false.

No production SQL, migration, ACL, Vault value, secret, Render environment, deployment, Didit setting, key material, balance, or financial release control was changed while preparing this guard.
## Hosted CI wiring and preflight correction

- Initial hosted PG17 runs 31 (`50580900200`) and 32 (`50580920781`) completed successfully: migration prefix preflight 686/686; custody approval contracts 14/14; existing custody migration rehearsal 1/1; full existing PG17 matrix 34/34, zero failures/skips. Their logs showed the explicit `test:pg17` list did not include the new Vault-specific rehearsal, so these runs do NOT verify the new migration.
- Corrected the old-body preflight to match the exact live source expression `v_secret_name := NULLIF(pg_catalog.btrim(p_secret_name), '')`; it also requires both the signed service-role JWT and current role guard strings before replacing the old function.
- Added the Vault regression test to the explicit `package.json` `test:pg17` command, added a dedicated workflow step, and added `package.json`/`package-lock.json` to the PG17 workflow path filter so test script changes trigger this workflow.
- Candidate package JSON parsing, rehearsal JavaScript syntax, migration prefix validation (686/686), and `git diff --check` all passed after this wiring correction. Local PostgreSQL remains skipped under the current Windows Administrator identity.
- A new hosted PG17 run on the corrected commit is required. The new regression is not yet claimed passed.
## Additional direct Vault schema privileges — strengthened candidate

An ACL audit found `service_role` also has `USAGE` on schema `vault` and direct `SELECT`/`DELETE` on both `vault.secrets` and `vault.decrypted_secrets`. It also has EXECUTE on Vault helper functions such as `vault.create_secret` and `vault.update_secret`. The application source search found no direct Vault-schema client use; existing application access is through reviewed public SECURITY DEFINER wrappers. The deployed `main` source uses those public wrappers for its custody and provider secrets.

The candidate migration is strengthened to revoke all `service_role` privileges on schema `vault` and all privileges on the two secret objects after replacing the custody read RPC. Public wrappers remain available because they are SECURITY DEFINER owned by `postgres` and execute against Vault as their owner. This closes direct SELECT/DELETE access independent of PostgREST's exposed-schema configuration, while keeping public address and TRON API-key retrieval through the approved public RPC.

The PG17 regression now sets up the same baseline direct grants, proves the baseline service role can read/delete in the synthetic fixture, applies the migration twice, then proves direct read and delete are denied, service_role no longer has vault schema usage/table privileges, and the public SECURITY DEFINER wrapper still returns only the public address/TRON API key. The five private-key/mnemonic RPC requests remain denied.

This stronger ACL version supersedes the earlier RPC-only draft. It has not yet been run in hosted PG17 or applied to production.
## Vault schema/default-privilege confirmation

A second read-only catalog pass confirmed the `vault` schema is owned by `supabase_admin`, grants `USAGE` only to `service_role` and `postgres` beyond the owner, and has **no `pg_default_acl` entries** for the Vault schema or global defaults. No role memberships were found that would re-inherit Vault access for `service_role` after revocation. The candidate now revokes schema usage and both direct table ACLs; no default-privilege adjustment is required based on the current live catalog.

The live source/ACL inventory found the following `public` SECURITY DEFINER wrappers also read Vault internally: `get_wallet_custody_runtime_readiness`, `get_wallet_provider_probe_configuration`, `get_wallet_tron_provider_api_key`, `verify_deposit_confirmation_worker_signature`, `finalize_due_account_deletions`, `invoke_account_deletion_media_cleanup`, and `schedule_account_deletion_media_cleanup`. Their owners are `postgres`; they continue to access Vault as their definer owner, not as `service_role`. App source code contains no direct `vault.*` SQL or Vault function RPC calls. The service role must use the public approved wrappers.

This validates the scope of the candidate direct-access revoke: remove `service_role` from the `vault` namespace but retain existing `public` SECURITY DEFINER functions and their reviewed ACLs. The production migration remains unapplied pending a new hosted PostgreSQL 17 run on this stronger revision.
## Managed-object ownership and explicit revoke semantics

The production Vault schema and both secret objects are owned by `supabase_admin`, not by `postgres`. Production `postgres` is not marked `rolsuper`, but the live ACL explicitly grants it grant-option (`*`) for schema `USAGE`, table `SELECT`/`DELETE`, and Vault helper-function `EXECUTE`. The candidate now revokes only those exact extant privileges, rather than issuing a broad `REVOKE ALL` against managed objects:

- `REVOKE USAGE ON SCHEMA vault FROM service_role`.
- `REVOKE SELECT, DELETE ON TABLE vault.secrets, vault.decrypted_secrets FROM service_role`.
- `REVOKE EXECUTE` on the three reviewed helper signatures `_crypto_aead_det_decrypt`, `create_secret`, and `update_secret` from service_role.

Preflight requires the exact observed grants and rejects unexpected schema CREATE or table INSERT/UPDATE/TRUNCATE/REFERENCES/TRIGGER privileges. Postflight asserts all targeted table/schema/function privileges are false. The PG17 synthetic fixture now creates these three helper functions, grants them to service_role, proves they are executable in the baseline, and checks that all three grants are gone after applying the migration twice. This reduces the risk of requiring ownership transfer or relying on broad privileges the migration role does not hold.
## Hosted failure analysis and Supabase ownership-model fixture correction

- Hosted run 37 on commit `515b59ce` failed in the new Vault test at the migration postcondition with `CUSTODY_VAULT_SECRET_RPC_POSTCONDITION_FAILED`. Its disposable fixture had made `postgres` the owner/superuser for Vault objects and did not reproduce the live managed-owner grant chain. It also initially granted `PUBLIC EXECUTE` on helper functions by PostgreSQL default, unlike production, where helper execution is explicitly granted to service_role and postgres only.
- The fixture is now corrected: disposable cluster bootstrap role `bootstrap` creates `supabase_admin` (Vault object owner), non-superuser `postgres` (LOGIN/CREATEDB/CREATEROLE/BYPASSRLS), and `service_role`; `supabase_admin` owns Vault schema/tables/functions and grants `postgres` explicit grant options matching the live ACL. PUBLIC EXECUTE is explicitly revoked from all synthetic Vault helper functions. The public custody SECURITY DEFINER wrapper is created as `postgres`.
- The test then closes the bootstrap connection and applies the migration through the non-superuser `postgres` connection, asserting it is not superuser and is BYPASSRLS/CREATEROLE; it reconnects as the disposable `bootstrap` only to emulate PostgREST switching request roles when asserting `service_role`, `anon` and `authenticated` behavior.
- This fixture correction has passed JavaScript syntax, package/workflow inclusion and migration-prefix checks. The local execution is still intentionally skipped by the Windows Administrators safety guard. New hosted PG17 execution on the corrected fixture is pending; no new hosted pass is claimed yet.
## Public SECURITY DEFINER wrapper review

Read-only production function-body inspection covered every function referencing `vault.secrets` or `vault.decrypted_secrets`. The only public, service-role-callable wrapper whose return type is the direct secret `text` is `public.get_wallet_custody_vault_secret(text)`; the candidate replaces its allowlist so the five mnemonic/private-key names throw `42501` and only the four public addresses plus TRON provider API key are returned.

`public.get_wallet_custody_runtime_readiness()` mentions the five signer secret names but checks presence in `vault.secrets` and returns blocker names, booleans/counts and presence metadata only; it does not return secret values. `public.get_wallet_provider_probe_configuration()` returns backend RPC endpoint configuration, `public.get_wallet_tron_provider_api_key()` returns the dedicated TRON API credential, and `public.verify_deposit_confirmation_worker_signature(...)` uses a separate Vault HMAC secret internally but returns only a boolean. Their owners are `postgres`, SECURITY DEFINER, empty search_path; direct Vault rights needed by those wrappers remain with `postgres` after the app-role revocation.

`finalize_due_account_deletions`, `invoke_account_deletion_media_cleanup`, and `schedule_account_deletion_media_cleanup` also read Vault internally but currently have no EXECUTE permission for `service_role`. Source and function-body review found no other service-role callable SECURITY DEFINER function returning the deposit mnemonic or hot-wallet private keys.