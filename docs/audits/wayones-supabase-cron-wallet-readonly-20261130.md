# WAYONES Supabase-native wallet Cron setup and verification — 2026-11-30

## Scope

This setup deliberately does not use Render. It uses the user's production Supabase project `paxonesflow` (`eaiwgfxoiwxepinvcykg`) with PostgreSQL `pg_cron`, `pg_net`, Vault, and a Supabase Edge Function.

## Production migrations applied

The following canonical migration versions are present in the production ledger and mirrored in the active local migration directory:

- `20261129195105_require_utxo_finality_proof`
- `20261129195108_persist_tron_sweep_amount_with_signed_payload`
- `20261129195111_freeze_persisted_sweep_amount`
- `20261129195113_publish_owner_scoped_deposit_history_realtime`
- `20261129195245_confirmed_sweep_finality_monitor`
- `20261129195550_wayones_wallet_cron_readonly_runner`
- `20261129195851_wayones_wallet_readonly_reconciliation_cron`

The previous draft migration filenames were moved to `supabase/migrations-archive`; their contents were preserved. The finality, TRON, amount-immutability and Realtime tests now reference the canonical applied versions.

## Vault and worker authentication

Vault contains these three secret names (values are intentionally not emitted or logged):

- `wayones_project_url`
- `wayones_wallet_cron_apikey` (publishable API key; not worker authorization)
- `wayones_wallet_cron_token` (dedicated random 256-bit worker credential)

The worker token is generated inside PostgreSQL, written to Vault, and only its SHA-256 digest is stored under the private `internal` schema. The database validator compares the digest in constant time. The Edge Function requires the custom `x-wayones-cron-token` header before it claims a worker lease.

The `internal` schema is not exposed to `anon`, `authenticated`, or `service_role`. Its tables have no direct grants to browser or API roles. The four public RPC wrappers are owned by `postgres`, `SECURITY DEFINER`, use an empty search path, reject non-service-role callers, and grant execute only to `service_role`.

## Deployed Supabase Edge Function

- Function: `wallet-cron-runner`
- Status: ACTIVE, version 1
- JWT gateway verification: disabled intentionally because the function validates its dedicated Vault-backed token itself.
- Allowed task: `read_only_reconciliation` only.
- Assets checked: BTC, ETH, LTC, USDT.
- Checks: wallet ledger reconciliation, withdrawal-total reconciliation, and open finality incident listing.
- It does not invoke deposit-credit, sweep-signing, broadcast, withdrawal-dispatch, refund, or escrow-settlement RPCs.
- It records bounded summaries only; no user IDs, addresses, balances, transaction hashes, or secret values are persisted in the Cron run log.

## Supabase Cron schedule and live verification

Active job:

- Name: `wayones-wallet-readonly-reconciliation`
- Job ID: 14
- Schedule: `*/15 * * * *` (every 15 minutes)
- Database role: `postgres`
- The stored job command reads all values by Vault secret name at execution time; it does not embed a raw API key or worker token.

The first manual Vault-backed `pg_net` invocation returned HTTP 200. The first actual `pg_cron` scheduled run was also verified in `cron.job_run_details` as `succeeded` at 2026-11-29 20:00:00 UTC. The corresponding application run ledger shows `succeeded`.

First-run summary:

- Assets checked: BTC, ETH, LTC, USDT
- Ledger rows scanned: 0
- Ledger anomalies: 0
- Withdrawal reconciliation assets checked: 4
- Open finality incidents: 0
- Financial mutations: 0
- Broadcasts: 0
- Worker lease: released

This is a successful read-only reconciliation and scheduler health check. It does **not** prove deposit discovery, provider finality scanning, sweep broadcasts, withdrawal broadcasting, or customer settlement.

## Wallet safety gates

After the migrations and Cron deployment, production still reports:

- `platform_settings.withdrawals_enabled = false`
- `platform_settings.global_kill_switch_active = true`
- `system_settings.prevent_withdrawals = true`

These flags were not changed. No financial mutation, chain broadcast, deposit credit, withdrawal, or escrow settlement was performed.

## Remaining work before custodial production readiness

1. Configure and attest production-mainnet RPC endpoints and hot-wallet public-address derivation fixtures for EVM, TRON, BTC and LTC. Production `hot_wallet_config` currently has no rows and Vault had no chain-provider or custody secrets before this Cron bootstrap.
2. Implement and test Supabase Edge workers for deposit discovery/confirmation, chain finality observation, gas funding, sweep signing/broadcast/recovery, and withdrawal receipt/reconciliation. The current Cron task is read-only; it is not a replacement for those financial workers.
3. Run full schema-matched database lifecycle tests, including deposit idempotency/reorg/credit, withdrawal reservation/broadcast/refund/settlement, UTXO reservation/merkle proofs, EVM nonce/gas funding, TRON resource and receipt proof, and trade escrow lock/release/refund.
4. Verify the KYC/Didit webhook, 2FA lifecycle, RPC caller inventory, security advisories, migration provenance and release review.
5. Keep withdrawals and all broadcast/settlement approvals disabled until the above evidence is complete and independently reviewed.

The 100-step wallet checklist has not been marked complete. This report records the completed Supabase scheduler foundation only.


## 2026-11-30 Supabase provider-quorum and finality-observation extension (Edge Function v10)

The active Supabase Cron job remains wayones-wallet-readonly-reconciliation (job ID 14, every 15 minutes, Vault-backed invocation). The deployed wallet-cron-runner Edge Function is version 10 and is mirrored in the local supabase/functions/wallet-cron-runner/index.ts.

### Mainnet read-only provider checks

Vault stores the following public read-only endpoints:

- Ethereum: PublicNode + dRPC (chain ID 0x1).
- BNB Smart Chain: BNB Chain official seed + DefiBit (chain ID 0x38).
- Bitcoin: mempool.space + BlockCypher BTC-main.
- Litecoin: LitecoinSpace + BlockCypher LTC-main.
- TRON: TronGrid mainnet solidified API. No API key exists yet, so this is one source only and is reported as solidified_single_source_unkeyed.

The v10 live invocation returned HTTP 200. Ethereum/BSC provider heights agreed within zero blocks, BTC/LTC tip hashes and heights matched, and TRON was correctly marked single-source/unkeyed. Provider health is a connectivity check, not a key-ceremony or transaction-finality attestation.

### Confirmed-sweep monitor

The same scheduled task now claims at most 20 already-CONFIRMED rows from the dedicated confirmed_sweep_finality_monitor queue. EVM/BSC checks require two provider receipt+canonical-block agreement and chain-specific depth; BTC/LTC checks require two-provider transaction inclusion block identity and confirmation depth; TRON uses the solidified transaction API with its key. Results are persisted only to the observation queue/incident tables. It never changes sweep_operations, deposits, UTXO reservations, wallet balances, or any financial ledger. A canonical EVM block hash differing from the receipt's block hash is recorded as a suspected reorg incident.

The v10 live run reported 0 confirmed sweeps to inspect, 0 open finality incidents, 0 financial mutations and 0 broadcasts. This is expected because production sweep_operations currently has zero rows.

### Current live blocker report

- No Auth users or profiles.
- No wallets, wallet assets or user-wallet rows.
- No active hot-wallet configuration.
- Four previously active orphan deposit-address records were quarantined after a transactional preflight proved they were unreferenced by deposits or sweeps. They are now inactive with status orphaned.
- No active owned deposit addresses remain.
- Missing Vault secret names: wayones_tron_api_key; wayones_deposit_hd_mnemonic; EVM/TRON/BTC/LTC hot-wallet private keys; corresponding EVM/TRON/BTC/LTC public hot-wallet address bindings.
- No independent key-ceremony/xpub/address fixtures were provided.

Financial safety remains unchanged: withdrawals disabled, global kill switch active, withdrawal prevention true. No customer deposit was credited, no sweep or withdrawal broadcast occurred, and no escrow settlement was performed. The 100-step completion checklist is not marked complete; production custody remains blocked until user-owned signing/key material, active wallet fixtures/configuration and full lifecycle tests exist.

## 2026-11-30 follow-up verification — Cron, signer boundaries and wallet recovery contracts

- Checked the live Supabase database clock (07:07:27 UTC) and the latest six scheduled Cron executions. All six completed with status `succeeded`; the most recent was 07:00 UTC. Job 14 remains the 15-minute read-only reconciliation schedule.
- The latest stored run summary reports ETH chain ID 1, BSC chain ID 56, BTC and LTC two-provider tip hash/height agreement. TRON remains `solidified_single_source_unkeyed` because `wayones_tron_api_key` is absent. The run scanned four withdrawal assets, found zero ledger anomalies and zero open finality incidents, and performed zero financial mutations and zero broadcasts.
- Rechecked the Vault secret-name inventory only (no values): the dedicated `wayones_wallet_cron_token` and publishable API key exist. The private worker auth row is active, references Vault, and stores a 32-byte token digest only. No chain signing keys, deposit mnemonic or hot-wallet address bindings are present in Vault.
- Rechecked production fixture counts: Auth users, profiles, wallets, wallet assets, user-wallet mappings, active owned deposit addresses and active hot-wallet configs are all zero. Four historical orphan deposit addresses remain quarantined. Custody readiness remains blocked.
- Focused local regression verification: hot-wallet chain-config/custody-only, provider quorum, Cron runner and finality-observer contracts **PASS 25/25**; EVM/TRON signer-binding and custody-only runtime tests via `tsx` **PASS 5/5**; wallet sweep/gas-funding/nonce/finality/withdrawal proof and recovery contracts **PASS 108/108**; SECURITY DEFINER hardening **PASS 5/5**; Step 83/84/85/90 boundary/audit/logging contracts **PASS 28/28**. The first direct Node invocation of TypeScript tests failed because Node's ESM resolver did not resolve extensionless TypeScript imports; rerunning those tests with the repository's `tsx` runner passed. No test failure indicates a wallet implementation defect.
- `git diff --check` exits 0. Checkout remains `main` at `2e58902b`; the pre-existing dirty worktree was preserved. No commit, push, deployment, key read, key generation, wallet creation, deposit credit, withdrawal, signing, broadcast, or financial mutation occurred.
- Step 84 remains OPEN pending a complete audit of every active runtime's internal credentials and confirmation that production service secrets are stored only in approved stores. The Cron worker credential itself now has verified high-entropy Vault-backed storage. Steps 61 and 27 remain OPEN because actual hot-wallet key/address binding and approved custody derivation fixtures are absent. Do not mark the wallet production-ready or enable financial workers until those prerequisites and isolated lifecycle tests are satisfied.

- Follow-up whole-project TypeScript check: `bun run typecheck` **PASS** (exit 0). No environment placeholders were created because the verified read-only checks require none; dummy signing keys would not establish mainnet custody and could create accidental-use risk.

## Hot-wallet signer identity separation — 2026-11-30

- Removed the generic `HOT_WALLET_PRIVATE_KEY` fallback from the EVM signer, TRON signer, EVM gas-funding sweeper and TRON gas-funding/sweep signer resolution. EVM signing now requires `EVM_HOT_WALLET_PRIVATE_KEY` plus explicit `EVM_HOT_WALLET_ADDRESS`; TRON signing requires `TRON_HOT_WALLET_PRIVATE_KEY` plus explicit `TRON_HOT_WALLET_ADDRESS`. Cross-chain generic address aliases were removed from the active EVM/TRON signer, sweeper, reconciliation and system config paths. BTC/LTC address aliases were left unchanged.
- Updated the TRON verification utility to require the TRON-specific key and configured public address, and to fail on any address mismatch rather than merely warn. Removed the deprecated generic private-key field and generic EVM public-address alias from `.env.example`.
- Ran a local, no-output secret validation against the user's existing `Paxones.env`: the EVM key derives the configured EVM address; the TRON key derives the configured TRON address; the two chain keys are distinct. The legacy generic key equals the EVM key and is not used by the updated application code. No key or address value was printed, copied, or changed. This validates the local file only; it does not prove that keys are in production Vault or deployed worker environments.
- Tests: hot-wallet chain config contracts **4/4 PASS**; runtime signer/address binding **2/2 PASS**; custody-only static contracts **5/5 PASS**; custody-only runtime guards **3/3 PASS**. Total **14/14 PASS**. `bun run typecheck` and `git diff --check` both PASS.
- Remaining: confirm production Vault key custody and signer isolation; configure the missing TronGrid API key; perform the controlled production custody attestation and approved xpub/derivation fixture validation. Do not enable sweeps, withdrawals or broadcasts solely because local key/address pairs match.
- No generated placeholder credentials, production DB mutations, key rotations, commits, pushes or deployments. Existing dirty worktree and unrelated files remain preserved.

## Production xpub-only address provisioning guard — 2026-11-30

- The canonical HD address engine now resolves its derivation mode through `src/lib/crypto/public-xpub-mode.ts`. In `NODE_ENV=production`, address derivation fails closed unless `PUBLIC_XPUB_DERIVATION_ENABLED=true`; the master-mnemonic fallback cannot be selected in production. Non-production remains controlled by the explicit flag. The separate sweeper's private-key signing path is unchanged.
- Added `scripts/verify-deposit-xpubs.ts`, an offline ceremony verifier. It requires the BIP-39 mnemonic and all four account xpubs from the operator's environment, compares account xpubs at the expected paths, compares derived addresses at child indices 1, 7, 316 and 327, wipes temporary seed/root key material, and prints only per-chain pass/fail counts (never key values or addresses).
- Ran the verifier against the local `Paxones.env`: EVM **PASS** (account xpub match; 4/4 address fixtures), BTC **PASS** (4/4), LTC **PASS** (4/4), TRON **FAIL** (account xpub mismatch; 0/4 address fixtures). The TRON xpub is therefore not derived from the local configured mnemonic at `m/44'/195'/0'`. Do not enable xpub mode or provision TRON deposits using this configuration. No xpub was generated, replaced or written to the env file.
- Local `PUBLIC_XPUB_DERIVATION_ENABLED` is false/unset. No production feature flag or Vault value was changed. The four xpubs in the local file are not evidence that the production runtime has matching configuration.
- Tests: production xpub mode guard and engine-wiring contract **3/3 PASS**; public xpub derivation fixtures **4/4 PASS**; TypeScript typecheck **PASS**; `git diff --check` **PASS**. The existing `wallet-provisioning-security.test.ts` could not start because this checkout's test runtime cannot resolve the `server-only` package; this is a test-environment dependency issue, not counted as a passing test.
- No production database writes, key generation, xpub replacement, commit, push or deployment. Financial gates remain unchanged. This step remains open until the TRON xpub is reconciled against the approved custody ceremony and all production xpubs are attested against approved derivation fixtures.


## 2026-11-30 — production deposit provisioning route audit

- Audited the repository call graph for deposit address derivation. The API routes that create or provision addresses converge on `getOrDeriveUserDepositAddresses` in `src/lib/hd-derivation-engine.ts`; the only other mnemonic-derived helper found in `src/lib/crypto/hd-engine.ts` has no production callers in `src`.
- Found and fixed a legacy shortcut in `src/app/api/wallets/deposit-address/route.ts`: it could return an existing active `deposit_addresses` row without invoking canonical derivation, bypassing the production public-xpub guard and canonical atomic provisioning.
- The route now always uses canonical derivation/provisioning and rejects unsupported asset/network combinations rather than silently defaulting an unknown request to an EVM address.
- Validation: `bun run typecheck` passed; focused xpub/production-guard tests passed (7/7); `git diff --check` passed (only existing CRLF conversion warnings).
- No database writes, wallet creation, key changes, commits, pushes, or deployments were performed. Production remains fail-closed because the TRON account xpub does not match the approved mnemonic-derived account xpub; do not enable `PUBLIC_XPUB_DERIVATION_ENABLED` until the mismatch is resolved.


## 2026-11-30 — remaining provisioning endpoints and signup path

- Audited the remaining deposit-address routes and signup-trigger provisioning call path.
- Found a second legacy bypass in `src/app/api/wallets/provision-address/route.ts`: it returned a matching active `deposit_addresses` row before canonical derivation. Removed that direct return; requests now always invoke `getOrDeriveUserDepositAddresses`, which applies the production xpub guard and validates the atomic RPC response.
- Changed chain normalization to an allowlist. Unknown or missing asset/network identifiers now return HTTP 400 instead of silently defaulting to EVM.
- Reviewed `src/app/api/auth/provision-wallets/route.ts`: ordinary sessions are self-bound, internal signup provisioning requires the server-only provisioning secret and a valid target UUID, and the route rejects missing/invalid preallocated wallet indices before invoking canonical provisioning.
- Added regression assertions to `tests/user-facing-privileged-id-boundary-step83.test.mjs` covering the legacy-row bypass, invalid chain coercion, signup secret, self-binding, and wallet-index precondition.
- Validation: `bun run typecheck` passed; focused route/auth/xpub tests passed (19/19); `git diff --check` passed (existing CRLF conversion warnings only).
- No production DB writes, key changes, commits, pushes, or deployments. TRON xpub mismatch remains unresolved; public-xpub mode stays disabled.

### Step — wallet-index allocator and provisioning boundary (2026-11-30)

- Audited the production user_wallet_index_seq, claim_next_wallet_index(), handle_new_user_wallet_init(), and provision_user_wallets_atomic(...) contracts.
- Confirmed allocator and provisioning RPC execution are denied to anon and authenticated; service_role is the only API role granted execution. The profile insert trigger invokes the sequence allocator under its SECURITY DEFINER owner context.
- Found that the sequence itself still granted USAGE/UPDATE privileges to anon and authenticated, allowing direct nextval() calls to consume wallet indices outside the controlled allocator.
- Applied migration 20261130130000_restrict_wallet_index_sequence_privileges: revoked all sequence privileges from PUBLIC, anon, and authenticated; retained USAGE for trusted service_role.
- Live verification: anon_usage=false, authenticated_usage=false, service_role_usage=true; RPC execution remains false for anon/authenticated and true for service_role.
- No sequence values were consumed by the audit, no users/wallets were created, and no financial controls were changed. Existing production safety flags remain untouched.
- Local migration and regression test mirror the applied production change. No commit, push, or deployment was performed.
`n## Wallet-index allocation and atomic provisioning audit � 2026-11-30`n`n- Read-only production inspection of paxonesflow confirmed the active auth.users signup trigger calls public.handle_new_user(); the active profiles BEFORE INSERT trigger calls public.handle_new_user_wallet_init(); both converge on public.user_wallet_index_seq. The sequence is non-cycling, increments by one, and currently reports last value 412. No user/profile/wallet fixtures were created.`n- claim_next_wallet_index() is postgres-owned SECURITY DEFINER with empty search_path, checks the positive int4 range, and is executable only by service_role (plus owner). provision_user_wallets_atomic() is likewise postgres-owned, SECURITY DEFINER, empty search_path, and service-role-only.`n- Atomic provisioning locks per user and locks supplied addresses in deterministic sorted order, locks the profile row, verifies the profile's assigned index, checks cross-user address conflicts, validates existing registry rows for idempotency, inserts all wallet/address registry records in one transaction, and updates profile address mirrors. Any conflict raises and rolls back the complete RPC transaction.`n- Production constraints/indexes confirmed: unique profile wallet index; unique (user_id, chain) wallets; globally unique and normalized canonical wallet/deposit addresses; unique (user_id, asset/network) registry identities; unique per-network derivation index for deposit_addresses; enabled cross-registry ownership guards and immutable custody identity triggers. The signup, profile allocator, provisioning, ownership and immutability triggers are enabled.`n- Existing duplicate/legacy registry rows are not reactivated or rewritten. Production remains empty for Auth users/profiles/wallets and financial processing remains disabled.`n- Focused tests: 19 passed, 0 failed across wallet-index signup hardening, canonical address owner uniqueness, registry grants, and privileged identity boundary tests.`n- No production writes, fixture creation, code changes, commits, pushes, or deployments were performed. Concurrency behavior was assessed from transaction/locking/unique-index contracts; no live concurrent write test was run because production has no approved test fixtures.`n- Result: no allocator race or ownership bypass found in the inspected active database path. Next audit target: end-to-end profile signup to canonical xpub provisioning lifecycle, including retry/duplicate trigger dispatch and reconciliation of partially provisioned records without enabling financial processing.`n

## 2026-11-30 — unsafe wallet signup dispatch retirement

- The live profile AFTER INSERT dispatcher used `net.http_post` with a reusable Vault bearer credential in the Authorization header. Retaining that pattern would expose a sensitive service credential in the pg_net request-queue path.
- Confirmed the app already has a safe recovery path: authenticated OAuth callbacks and the self-bound deposit-address API can invoke canonical idempotent provisioning on behalf of the signed-in user. No service bearer is needed for ordinary signup/login retry.
- Applied migration `20261130085244_retire_unsafe_wallet_signup_http_dispatch`. It preflights the active function body, verifies the exact trigger binding and rejects unexpected trigger attachments, drops only the profile signup dispatch trigger, revokes and drops its function, and verifies absence.
- Post-apply production verification: `trg_provision_user_wallets` absent; `trigger_provision_user_wallets()` absent; Auth signup trigger still present; profile `trg_init_user_wallet` allocator still present.
- No customer data, wallet data, secrets or financial controls changed. Production remains empty and withdrawals remain disabled with the global kill switch active.
- Local migration mirror, preflight assertion, and regression test added. Tests/typecheck/advisors still to be run for this patch.
- Wallet production readiness remains blocked by absent production custody keys/address bindings and deposit xpubs, absent TronGrid API key, unresolved TRON account-xpub mismatch, and absence of approved end-to-end fixture lifecycle testing.

## 2026-11-30 — worker coverage and xpub runtime readiness

- Audited `src/jobs/withdrawalWorker.ts`: the active payout sender supports TRC20 and EVM (ERC20/BEP20/native ETH paths). The legacy `processBtcWithdrawalOnChain` and `processLtcWithdrawalOnChain` functions are disabled; no BTC/LTC hot-wallet withdrawal signer is wired into the active dispatcher. BTC/LTC sweeper signing from deposit child keys is not a substitute for outbound hot-wallet signing.
- The live `cron.job` inventory contains one active wallet job: `wayones-wallet-readonly-reconciliation` every 15 minutes. No active scheduled sweeper or withdrawal-worker dispatch exists.
- Applied migration `20261130090606_wallet_readiness_require_financial_worker_coverage`: `get_wallet_custody_runtime_readiness()` now returns blockers for missing Supabase Cron dispatch to `/api/cron/sweeper` and `/api/workers/withdrawal-worker`, and for the unimplemented BTC/LTC withdrawal processor. The function remains service-role-only, SECURITY DEFINER and empty-search-path.
- Verified function definition and ACL after apply: both blockers present, required route checks present, service_role execution true, authenticated execution false.
- Hardened `/api/ready` to require explicit production public-xpub mode and structurally valid account-level EVM/BTC/TRON/LTC xpubs. This is a format/depth check, not proof that xpubs share the approved custody root.
- Offline TRON path audit confirmed a depth-3 account-level key that did not match the configured mnemonic's expected account key or any of four tested child keys. No key, xpub, or address was printed or changed.
- Targeted suite 34/34 passed; `bun run typecheck` and `git diff --check` passed. No production user/wallet data was written and no withdrawal flags were changed.
- Do not enable financial processing until UTXO withdrawals, Supabase worker scheduling, correct TRON custody derivation and all key-ceremony checks are complete.
