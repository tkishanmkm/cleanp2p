# WAYONES UTXO mainnet provider-quorum audit

Date: 2026-12-11
Scope: read-only production telemetry and local-only remediation
Production Supabase project: `eaiwgfxoiwxepinvcykg`

## Production observations

The deployed `wallet-cron-runner` Edge Function is ACTIVE at version 11. The active Supabase Cron job `wayones-wallet-readonly-reconciliation` invokes it every five minutes. This worker performs read-only chain/provider observations and reports `financial_mutations = 0` and `broadcasts = 0`; it does not authorize wallet activation or financial workers.

A read-only review of the latest 100 `internal.wallet_cron_runs` records for `read_only_reconciliation` found:

| Chain | Provider quorum | Degraded tip mismatch | Notes |
|---|---:|---:|---|
| Ethereum | 100/100 | 0 | Both mainnet RPC sources responding |
| BNB Smart Chain | 100/100 | 0 | Both mainnet RPC sources responding |
| Bitcoin | 89/100 | 11/100 | Both sources responded; tip heights differed by 1 block in reviewed mismatch records |
| Litecoin | 79/100 | 21/100 | Both sources responded; tip heights differed by 1–2 blocks in reviewed mismatch records |
| TRON | 100/100 solidified-height observations | 0 unavailable | One TronGrid source; this is not independent-provider quorum |

All 100 recorded reconciliation runs succeeded, with zero nonzero financial mutation counts and zero nonzero broadcast counts. The Bitcoin/Litecoin mismatch records had two provider responses and zero provider transport failures. The deployed code sampled each provider's moving tip and tip hash independently, so different heights/hashes can arise when a new block lands between requests. The telemetry indicates a tip-sampling race is plausible; it does not establish a real chain fork or prove every mismatch was false.

The API-key boolean in the TRON telemetry was false for 52 of the 100 historical records and true for 48. The latest 20 records all report the key configured. The service-only `get_wallet_tron_provider_api_key()` function exists, is owned by `postgres`, is `SECURITY DEFINER` with empty `search_path`, and is executable by `service_role` but not `anon`, `authenticated`, or `PUBLIC`. The matching Vault secret name occurs exactly once in `vault.secrets` and `vault.decrypted_secrets`. No secret value was retrieved. The historical unkeyed records predate the period where the latest 20 reports show the key consistently configured; this is not currently showing as an ongoing missing-key condition.

## Local remediation

The deployed exact-tip comparison was replaced locally with shared helper `supabase/functions/_shared/utxo-provider-quorum.mjs` and an Edge Function wrapper:

1. Query both provider tip heights.
2. Require two valid provider responses.
3. Set `common_height = min(provider_tip_heights) - 10` so both sources are compared at one common block at least ten blocks behind the lower observed tip.
4. Retrieve both block hashes at that exact height and require valid 64-character hashes that match.
5. Keep the independent tip-height spread limit at three blocks. Larger divergence is still reported as degraded.
6. Fail closed if either common-height hash cannot be retrieved, if the hashes disagree, or if there is insufficient chain depth.

The BlockCypher request retains the provider base URL and adds `/blocks/{height}?txstart=1&limit=1`; the Mempool/LitecoinSpace path resolves `/blocks/tip/height` to `/block-height/{height}` at the same allowlisted HTTPS host. Provider URLs are still host-allowlisted before use. The summary never exposes raw block hashes or API credentials.

## Public API spot checks

On the authorized Windows workstation, both public API pairs were queried at a shared historical height ten blocks below the sampled tip. Bitcoin (Mempool + BlockCypher) and Litecoin (LitecoinSpace + BlockCypher) each returned the requested block height, valid hashes, and matching hashes. Only PASS/boolean results were emitted; raw hashes were not printed or saved.

## Validation

- UTXO quorum unit tests: 7/7 passed.
- Provider contract tests: 6/6 passed.
- Combined custody, chain-aware monitor, sweep/withdrawal gates, finality, worker-auth and provider regression suite: 49/49 passed.
- Edge Function esbuild bundle: passed.
- Standalone strict TypeScript check of the Edge Function and imported helper: passed using a temporary local declaration shim for the Deno global.
- `node --check` on the shared helper: passed.
- No project dependency or lockfile changes were made for the local Edge Function check.

Native Deno 2.9.9 validation was subsequently completed: `deno check` passed for the Edge Function and the shared helper. The shared helper also passed `deno fmt --check` after formatting. The full Edge Function file itself does not pass `deno fmt --check`; the unmodified `HEAD` version fails that same check, so this is a pre-existing formatting baseline rather than a regression. The Edge Function also bundles with esbuild.

## Deployment boundary

- Production Edge Function is ACTIVE at version 12 with the common-buried-height comparison deployed.
- The revised helper and Edge Function source are deployed in Supabase Edge Function version 12.
- The five-minute read-only cron schedule was inspected only; it was not edited or manually invoked.
- No production/staging data, Vault secrets, cron schedules, table schema, wallet configuration, or financial state was changed.
- No deposit, sweep, withdrawal, signing, or broadcast worker was enabled.
- No commit, push, or Render deploy was performed. Supabase Edge Function version 12 was deployed directly.

## Remaining release gates

1. Version 12 deployment and the first scheduled BTC/LTC common-height quorum run passed. Continue observing a suitable sample window for stability.
2. Perform an independent server-side attestation that each Vault hot-wallet private key derives the configured public address without exposing either value. This has not yet been performed in production.
3. Finish the original `public.hot_wallet_config` historical DDL reconciliation / baseline recovery described in the companion chain-aware hot-wallet configuration audit.
4. Create operator-reviewed per-network threshold values and config rows only after schema and custody attestation are approved. The table is currently empty.
5. Keep financial dispatch, deposits, sweeps and withdrawals disabled until the entire readiness gate passes. BTC/LTC on-chain withdrawal payout signing remains a separate implementation blocker.

## Final pre-deployment recheck

A native Deno 2.9.9 CLI was obtained through the temporary npm execution cache (no repository package or lockfile changes were introduced by that CLI). Native `deno check` passed for both `supabase/functions/wallet-cron-runner/index.ts` and `supabase/functions/_shared/utxo-provider-quorum.mjs`. The shared helper was formatted and passed `deno fmt --check`; the existing Edge Function's full-file formatter check still fails, and the original committed file at `HEAD` fails the same check, so the file was not wholesale reformatted.

Historical pre-deployment telemetry at 2026-12-10 20:05 UTC and 20:10 UTC showed Bitcoin and Litecoin provider quorum under version 11. Earlier intermittent tip mismatches were consistent with a moving-tip sampling race; version 12 now compares both providers at one shared buried height.

The production Edge Function is ACTIVE at version 12. The first post-deployment scheduled run at 2026-12-10 20:20:06 UTC passed with matching BTC/LTC common-height hashes and zero financial mutations or broadcasts.

## Production deployment record

The read-only `wallet-cron-runner` Edge Function was deployed to production project `eaiwgfxoiwxepinvcykg` as version 12 on 2026-12-10 at approximately 20:17:02 UTC. Supabase reports the function `ACTIVE`, `verify_jwt=false` (unchanged; the handler validates its own cron token), and deployment bundle SHA-256 `f4564e1bc257bce047cc173ff7196fbae8db95242ca8f2df78918ebdb7a6e583`. A post-deploy source inspection confirmed the entrypoint import, the shared helper's common-height hash comparison, and the ten-block depth / three-block tip-spread parameters are present in the deployed bundle. The deployment package contained only the Edge Function entrypoint, the shared read-only UTXO quorum helper, and the function's existing empty-import `deno.json`.

The scheduled `wayones-wallet-readonly-reconciliation` job remains active on its existing five-minute schedule. At the first post-deployment DB observation (2026-12-10 20:17:31 UTC), the last completed scheduled run was 20:15 UTC and therefore predated version 12. A subsequent run using the new `common_height`, `common_height_hashes_match`, and `tip_height_delta` fields is required to complete post-deployment runtime verification. No manual run was forced and no cron schedule was changed.

No database DDL, Vault data, wallet configuration, financial dispatch, deposits, sweeps, withdrawals, signing, or broadcasting were changed by this deployment.

A post-deployment HTTP probe sent a valid read-only task body without the cron-token header and received HTTP 401 `unauthorized`, confirming the deployed endpoint still rejects unauthenticated requests before running reconciliation. This did not submit a valid token, claim a lease, or run financial work.

## First version-12 scheduled run and custody preflight

The first scheduled reconciliation after version 12 completed successfully at 2026-12-10 20:20:06 UTC. BTC and LTC both reported `provider_quorum`; each included a common-height result with matching provider hashes and a zero-block tip-height delta. The overall provider state was `provider_quorum_tron_single_source` (TRON remains single-source solidified-height observation). The run recorded `financial_mutations=0` and `broadcasts=0`. The five-minute cron dispatch succeeded and remains active.

A read-only Vault metadata check returned booleans only and did not return secret values. All four hot-wallet private-key and public-address secret pairs are present. Key strings pass the expected basic shape checks: 64-hex format for EVM/TRON and compressed mainnet WIF shape for BTC/LTC (including Litecoin's distinct WIF prefix). Each Vault public address matches the corresponding public address in the local DPAPI backup's public metadata. No key, address, mnemonic, or other secret value was emitted by the check.

Local regression tests `custody-vault-integration.test.ts` and `hot-wallet-address-binding.test.ts` passed 11/11. These tests verify the code's independent credential-validation logic and mismatch fail-closed behavior using test fixtures.

**Remaining attestation limitation:** the live Vault private keys have not yet been cryptographically derived in a production server-side execution and compared to their Vault public addresses. The custody secret RPC is intentionally restricted to `service_role`; the direct SQL tooling context is `postgres` and the RPC rejected the call with `Service role required`. The SQL check therefore verified presence, basic format, and the Vault-address-to-local-public-metadata comparison only. It did not prove the private-key-to-address match for the actual production values. Keep all funding, activation, deposit, sweep, and withdrawal gates disabled until this separate read-only attestation passes.
