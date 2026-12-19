# WAYONES — Live Custody, KYT, and Financial Release Gate Audit

**Audit date:** 2026-12-19  
**Mode:** Read-only production inspection; no production data or configuration changed.  
**Source branch snapshot:** `wayones/full-app-production-closure-20261219` at `4151ee14f7610fe0a96f3e1eaf1a7cdd1c11bc85`  
**Live Render service:** `wayones` (`srv-dc1eip942hec73a581n0`), `https://wayones.onrender.com`

## Executive result

**NOT MAINNET READY. Keep the global kill switch and all financial/P2P release gates closed.**

The live service is still on the old `main` deployment from 2026-12-12, not the current hardening branch. Production has no recorded on-chain KYT screening evidence and no custody signer operations. The application branch deliberately keeps `onchainScreening=false` and `nonExportableSigner=false` until real provider and hardware-backed signer evidence exists.

## 1. Live deployment

Read-only Render inspection returned:

- Configured branch: `main`; auto-deploy on commit enabled.
- Latest listed live deploy: `445458fd1e053df2b6eb1213ad93d636576ac539`, deployed 2026-12-12.
- Plan: Free; one instance; Singapore; Node runtime; no health-check path.
- Direct environment-name inventory includes `KYT_PROVIDER_NAME`, `KYT_SCREENING_API_URL`, Didit integration variable names, and legacy hot-wallet/mnemonic secret names.
- The direct environment-name inventory does **not** include `KYT_SCREENING_API_KEY` or the direct signer endpoint/HMAC/key-ID/KMS KEK names. Values were not read. Render omits variables inherited from linked environment groups, so their absence from this direct list is not proof that they are absent from the effective environment.
- The service inventory showed no separate WayOnes background-worker or cron service. `RUN_STANDALONE_WORKER` is present by name, but its value was not read.
- The deployed Git tree does not contain `src/lib/security/production-funds-readiness.ts` or `src/lib/custody/non-exportable-signer.ts`. Its legacy custody-vault implementation still contains exportable private-key/mnemonic retrieval code paths.

**Consequence:** do not use the currently deployed `main` build for real-funds operation. This proves a deployment divergence and a legacy code capability, not that a Vault record was read or funds moved.

## 2. Live Supabase state

Project `eaiwgfxoiwxepinvcykg` (`paxonesflows`) is `ACTIVE_HEALTHY`, PostgreSQL `17.6.1.166`.

Current read-only counts:

| Object | Rows |
|---|---:|
| `wallets` | 0 |
| `wallet_assets` | 0 |
| `ledger_entries` | 0 |
| `onchain_deposits` | 0 |
| `onchain_withdrawals` | 0 |
| `custody_signer_operations` | 0 |
| `onchain_kyt_screenings` | 0 |

The production migration ledger has **370 rows**, latest version `20261218122210`. The current repository snapshot contains later 2026-12-19 security migrations (latest local filename version `20261219205000`) that are not represented by this production ledger. The migration-reconciliation report already documents bootstrap history, MCP execution timestamps, recovered production-only migration SQL, and a substantial local-only set requiring classification. **Do not treat a simple filename/count difference as an executable pending-migration list and do not bulk-apply migrations.**

## 3. Financial and P2P release controls

Live values:

- `platform_settings.global_kill_switch_active = true`
- `platform_settings.withdrawals_enabled = false`
- `platform_settings.utxo_withdrawals_enabled = false`
- `system_settings.prevent_new_ads = true`
- `system_settings.prevent_new_trades = true`
- `system_settings.prevent_transfers = true`
- `system_settings.prevent_withdrawals = true`
- `private.production_p2p_release_gate.new_p2p_trades_enabled = false`
- `private.production_p2p_release_gate.p2p_advertisements_enabled = false`

These are closed as intended. No release flag was changed.

## 4. KYT — live evidence and access boundary

- `public.onchain_kyt_screenings` exists, has forced RLS enabled, and currently contains **zero rows**.
- Table grants are restricted to `postgres` and `service_role`; `service_role` has only `SELECT` and `INSERT`. No `anon` or `authenticated` table grant was found. There are no table policies.
- Supabase's `rls_enabled_no_policy` advisor finding for this table is therefore not, by itself, evidence of browser-role access. The grants and forced-RLS boundary are the material access facts; do not add broad client policies just to silence the linter.
- The current branch readiness report states `PRODUCTION_FUNDS_CAPABILITIES.onchainScreening = false`. PublicAML contract verification recorded a deprecated transaction-enrichment endpoint, partial/warning responses rejected fail-closed, no confirmed warning-free live transaction fixture, no published SLA, and no verified LTC coverage. LTC remains disabled.
- Render's direct variable-name list has `KYT_PROVIDER_NAME` and `KYT_SCREENING_API_URL`, but not `KYT_SCREENING_API_KEY`. Linked environment-group values were not inspected.

**KYT verdict:** integration code is fail-closed and tested, but production KYT is not operationally attested. Zero screening rows plus an unverified credential/SLA/clean transaction fixture means do not enable deposits, withdrawals, or sweeps that depend on the screening gate.

## 5. Custody signer — live evidence

- `public.custody_signer_operations` exists but has **zero rows**.
- Current branch retains `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner = false`.
- The documented signer gateway contract requires HTTPS/HMAC request authentication, replay protection, canonical intent binding, chain-specific transaction reconstruction, and signing in a non-exportable HSM/KMS/MPC boundary.
- No real signer gateway provisioning, hardware key ceremony, address/public-key reconciliation, recovery/rotation drill, or funded test-chain end-to-end signing proof has been established in the inspected live state.
- Direct Render environment-name inventory did not show the endpoint/HMAC/key-ID/KMS KEK settings. Linked environment groups remain unverified.

**Signer verdict:** code boundary exists and its fail-closed tests passed in the branch; production signer provisioning and attestation remain incomplete. Do not change the feature capability flag to true.

## 6. Worker schedules

Live `cron.job` state:

| Job ID | Schedule | Active |
|---:|---|---|
| 17 — deposit sweeper | Every 5 minutes | No |
| 18 — withdrawal worker | Every 5 minutes | No |
| 19 — deposit confirmation | Every minute | No |

For jobs 17 and 18, the latest recorded successful run was 2026-12-16 04:00 UTC; each has 1,437 run records in the 30-day history window. Job 19 has no run row in that window. Non-financial jobs 1, 13, 14, 15, and 16 are active. Do not activate financial workers until the provider, signer, release migration, operational monitoring, and reconciliation gates pass.

## 7. Current Supabase security advisor items

The current security advisor returned:

- 18 `authenticated_security_definer_function_executable` findings.
- 4 `rls_enabled_no_policy` findings: `private.production_p2p_release_gate`, `public.account_deletion_cleanup_queue`, `public.onchain_kyt_screenings`, and `public.trade_chat_limit_requests`.
- Leaked-password protection disabled.
- Insufficient MFA options.

The KYT and release-gate findings have restricted grants as documented above. The remaining advisor results need function-by-function authorization review; do not mechanically revoke legitimate authenticated RPCs without checking their caller and internal actor checks. Auth leaked-password protection and MFA options require an owner-approved Auth dashboard configuration change.

## 8. Required next work, in safe order

1. Select and contract a production KYT provider with a published service-level commitment and supported coverage for every enabled chain. Provision its credential in the effective Render environment; verify address and transaction screening, clean complete responses, timeout/rate-limit handling, and fail-closed behavior. Keep LTC disabled until its own coverage is proven.
2. Provision the real non-exportable signer gateway/HSM/MPC service. Configure endpoint, HMAC identity, key identifier, KMS KEK and TLS/mTLS material in the secret manager. Complete hardware-backed key ceremony, public-address reconciliation, recovery/rotation drill, and funded test-chain signing/broadcast/reconciliation tests.
3. Reconcile the branch's local-only and recovered production migration sets against actual live object definitions and privileges. Rehearse the selected forward-only migrations against a schema-matched isolated PostgreSQL 17 database; the existing staging project is not schema-compatible. Obtain and verify an external backup/restore artifact before any production DDL.
4. Deploy the hardening branch only through a controlled release after signer/KYT gates and migration verification pass. Do not repoint the live Render service to the branch yet.
5. Only after all independent checks pass, obtain explicit release-owner authorization to change the financial flags and worker schedules. Reconcile legacy key material and pending operations before retiring any old secrets.

## 9. Change log and limits

No production SQL writes, migration applications, secret reads, environment changes, Render branch changes, deployments, worker schedule changes, balance mutations, or P2P release-flag changes were made during this audit. The SQL used for production checks was read-only and aggregate-only where operational rows were counted. This report is evidence from the inspected state at the audit time; linked Render environment groups and secret values remain outside the inspection.
