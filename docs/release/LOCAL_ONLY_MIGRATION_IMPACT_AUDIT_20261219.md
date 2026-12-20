# Local-only migration impact and live production cross-check

- **Audit date:** 2026-12-19
- **Repository:** `tkishanmkm/cleanp2p`
- **Branch:** `wayones/full-app-production-closure-20261219`
- **Production Supabase project:** `eaiwgfxoiwxepinvcykg` (`paxonesflows`)
- **Staging Supabase project:** `tazvjyrdondcrdrkggqe`
**Scope:** read-only live catalog/ledger inspection plus local source inventory. No production SQL writes, migration applications, privilege changes, cron changes, or financial release changes were made.

## Executive decision

**Do not run `supabase db push`, `migration repair`, or a bulk migration replay against production or the existing staging project.** The local migration history and the live production schema are not yet reconciled, and the existing staging project has only nine applied migration records and is not schema-equivalent to production.

The most significant confirmed blocker is the new custody signer/approval code. Seven December custody migrations are local-only. Nine database RPCs used by current custody/approval application code are absent from both the live `public` and `private` function catalogs. Three required custody tables are also absent. Deploying the current application branch against the present live schema would leave those paths unable to complete their database operations.

Financial operations must remain locked. The production controls were observed as:
- `platform_settings.global_kill_switch_active = true`
- `withdrawals_enabled = false`
- `utxo_withdrawals_enabled = false`
- `system_settings.prevent_new_ads`, `prevent_new_trades`, `prevent_transfers`, and `prevent_withdrawals` all `true`
- `wallets`, `wallet_assets`, `ledger_entries`, `onchain_deposits`, and `custody_signer_operations` each had zero rows.

## 1. Migration ledger reconciliation

The local preflight scanned **657 migration files** and confirmed 657 unique, valid version prefixes. The production migration ledger contained **370 applied rows**, latest version `20261218122210`, on PostgreSQL 17.6. The staging ledger contained nine rows, latest version `20261216072848`, on PostgreSQL 17.11.

The exact-version comparison found:

| Classification | Count | Interpretation |
|---|---:|---|
| Exact local version matches in production | 339 | Same 14-digit version prefix is recorded in production |
| Production names matching local files but using another timestamp | 26 | Name match only; not proof of byte-identical or semantically identical DDL |
| Production-only names not found in local filenames | 5 | Their recorded statements have been recovered and archived |
| Local files predating the identified bootstrap boundary | 107 | Historical baseline, not automatically pending migrations |
| Zero-byte local placeholders | 4 | No DDL to apply |
| Remaining local-only unmatched files | 181 | Require individual object/semantic classification |

The 181 remaining local-only files are distributed as:
- October 2026: 71 files
- November 2026: 98 files
- December 2026: 12 files

The five production-only ledger names were recovered read-only from `supabase_migrations.schema_migrations.statements` and archived under `supabase/recovered-production-migrations/`, outside the default Supabase migration folder. Their source recovery closes the missing-source problem, but it does not prove equivalence to a differently named local migration and does not authorize replay.

The full row-level version/name mapping is `docs/release/migration-reconciliation-20261219.csv` (662 rows: 657 local files plus five production-only rows).

## 2. Local-only migration static impact inventory

A static source scan was run across the 181 remaining local-only migration files. It identified:

| Static source pattern | Count |
|---|---:|
| Function declarations | 177 |
| Index declarations | 65 |
| Trigger declarations | 37 |
| Policy declarations | 40 |
| Files matching the high-risk keyword heuristic | 144 |

These counts are **inventory hints, not semantic equivalence or safety proof**. The scanner recognizes common DDL patterns; it does not fully parse dynamic SQL, DO blocks, function replacements, conditional execution, trigger side-effects, grants embedded in dynamic strings, or whether later migrations supersede an earlier definition.

The detailed output is `docs/release/local-only-migration-impact-20261219.csv` (181 rows). It records file versions, function signatures, touched tables, index/trigger/policy names, and a bounded security keyword excerpt.

A separate object-name cross-check covered 131 distinct function names declared by the 181 local-only files:
- 97 names were found in either the live `public` or `private` catalogs.
- 34 names were absent from those catalogs.
- Some missing names are retired or superseded by later implementations; a missing name alone is not proof that the application is broken.
- The exact per-name result is `docs/release/local-only-function-live-crosscheck-20261219.csv` (131 distinct function names).

## 3. Confirmed active custody/approval schema blocker

### Missing database objects

The live database had `public.custody_signer_operations`, but did not have:
- `public.custody_signer_audit_events`
- `public.custody_operation_approvals`
- `public.custody_policy_attestor_requests`

The live `custody_signer_operations` table had its earlier base schema. It was missing columns required by the current durable signer implementation:
- `signing_session_id`
- `participating_peers`
- `threshold_required`
- `failure_reason`
- `signed_envelope_sha256`
- `updated_at`
- `attestation_id`
- `attestor_key_id`

The live table contained zero operation rows at the time of inspection.

### Nine active application RPC dependencies absent from production

The following required functions were referenced by current source but were not present in either the live `public` or `private` catalog:

| Missing RPC | Current source dependency |
|---|---|
| `check_custody_signer_durable_state_ready()` | `src/lib/custody/durable-signer-store.ts` |
| `retire_interrupted_custody_signer_operations(text)` | `src/lib/custody/durable-signer-store.ts` |
| `reserve_custody_signer_operation_v2(...)` | `src/lib/custody/durable-signer-store.ts` |
| `record_custody_signer_outcome(...)` | `src/lib/custody/durable-signer-store.ts` |
| `claim_custody_policy_attestor_request(uuid,text,text)` | `src/lib/custody/policy-attestor-service.ts` |
| `load_authoritative_custody_withdrawal_limits(uuid,uuid)` | `src/lib/custody/policy-authorization-attestor.ts` |
| `consume_authoritative_custody_approvals(...)` | `src/lib/custody/policy-authorization-attestor.ts` |
| `record_authoritative_custody_approval_authenticated(...)` | `src/app/api/admin/custody/approvals/route.ts` |
| `revoke_authoritative_custody_approval_authenticated(uuid,text)` | `src/app/api/admin/custody/approvals/route.ts` |

This is a **live application/database incompatibility**, not a speculative missing migration. The current code cannot complete these database operations against the present production schema.

### Seven local migrations responsible for the missing custody contract

| Local migration | Purpose |
|---|---|
| `20261219100000_custody_signer_durable_state.sql` | Extends signer operation state, adds immutable audit table and reserve/outcome functions |
| `20261219110000_custody_signer_strict_recovery.sql` | Adds attestation binding, strict reservation guard, readiness checks, v2 reservation and interrupted-session retirement |
| `20261219120000_custody_authoritative_approvals.sql` | Creates approval records and immutable approval/revocation/consumption functions |
| `20261219130000_custody_approval_authenticated_boundary.sql` | Adds authenticated, admin/AAL2-bound approval recording and revocation entrypoints |
| `20261219140000_custody_authoritative_withdrawal_limits.sql` | Adds the service-only authoritative withdrawal limits/snapshot function |
| `20261219150000_custody_atomic_withdrawal_approval_policy.sql` | Atomically rechecks withdrawal governance and consumes authoritative approvals |
| `20261219160000_custody_durable_attestor_replay.sql` | Creates the short-lived durable attestor replay-claim table and service-only claim RPC |

These seven migrations must be treated as a single, dependency-ordered custody release unit. They are **not applied to production**. They need exact rehearsal against a staging project whose schema has first been reconciled to the live production baseline, including the required table/function dependencies and current platform settings.

## 4. Distinguish absent legacy names from active replacement paths

Some absent local-only function names are retired or replaced. They should not be blindly recreated.

For example:
- The active withdrawal worker uses `claim_pending_withdrawals`, `allocate_onchain_withdrawal_nonce`, `persist_signed_onchain_withdrawal`, `record_onchain_withdrawal_broadcast`, and `mark_withdrawal_ambiguous_broadcast`.
- Those current replacement RPC signatures exist in production, are SECURITY DEFINER, and deny direct `anon` and `authenticated` execution.
- Old `record_withdrawal_broadcast` and `record_ambiguous_withdrawal_broadcast` function names have historic migration-ledger mentions but are no longer in the current live catalog; current source uses the newer persisted-signed-transaction flow.
- The old `acquire_withdrawal_worker_lease`, `renew_withdrawal_worker_lease`, and `release_withdrawal_worker_lease` names are not used by the current withdrawal worker, and tests explicitly assert they are absent from that path.
- The local `enforce_user_active_ad_limit` and `enforce_trade_media_quota` helpers are not live, but live P2P ad spam/pair-limit triggers and application-layer upload limits exist. The current trade-upload route checks 3 files per media type per uploader/trade, caps a file at 32 MiB, caps request rate, and stores bytes in private Backblaze B2 behind an authenticated proxy. The API count-before-insert quota should still be tested for concurrent race behaviour; this is not being represented as a database-atomic quota guarantee.

## 5. Existing production guardrails found

The live catalog has active controls that must be preserved:
- Trade creation invariants, active-trade limits, account status checks, and trade seller availability guards.
- P2P ad spam/pair limits, supported payment-method checks, sell-inventory reservations, and the database production release trigger on ads and trades.
- Trade message sender identity and per-trade chat message limit triggers.
- Profile identity, public profile projection, and canonical deposit-address ownership guards.
- Deposit-credit KYT approval guard and Stage 6 reorg/expiry protection.
- Withdrawal persisted-signature, lease/nonce, and terminal receipt-proof functions/triggers.
- Custody signer operation insert trigger requiring fresh approved PublicAML KYT. The live trigger blocks Litecoin and requires the screening record to be recent and destination-bound for withdrawals.

These present controls do not supply the missing durable custody approvals, attestor replay claims, or signer-operation recovery contract listed above.

## 6. Other release findings retained

- The connected staging project has only nine migration rows and is not a production-equivalent rehearsal target.
- The production Render service remains on old `main` commit `445458fd1e053df2b6eb1213ad93d636576ac539`, Free plan, one instance, and no configured HTTP health-check path. The hardening branch is not deployed.
- Render's service-level environment variable names include legacy hot-wallet private-key/mnemonic variable names. Their values were not accessed. No signer endpoint/HMAC/mTLS variable names were present in that service-level list; linked environment-group variables were not included in that listing. `KYT_SCREENING_API_KEY` was absent from the service-level listing. No environment changes were made.
- No dedicated WayOnes background-worker or cron service was found in the Render workspace inventory.
- External backup/restore verification, real hardware-backed signer provisioning and ceremony, production KYT credentials/coverage, and hosted staging verification remain outstanding.
- No production settings, migration state, balances, cron schedules, secrets, or deployment state was modified.

## 7. PostgreSQL 17 verification already completed

The local code path includes new P2P appeal ownership and pending-appeal deduplication, active-trade count/capacity, trigger-context, and MFA search-path hardening migrations. Transactional PostgreSQL 17.11 staging rehearsals exercised:
- Valid self-owned appeal creation.
- Cross-user appeal restriction/event/trade references, mismatched linkage, empty appeal context, and invalid evidence.
- Authenticated own-user P2P capacity and active-trade counts.
- Rejection of cross-user and missing-subject direct RPC lookups.
- Trusted service-role lookups.
- Trigger-only counterparty evaluation during an authenticated database-trigger operation.
- Empty SECURITY DEFINER search-path settings for the two MFA helpers (using same-signature transactional test functions).

The transactional rehearsals were rolled back. Follow-up catalog checks confirmed no temporary staging tables, functions, trigger, compatibility columns, or test rows remained. These changes remain local branch migrations; production was not modified.
The latest P2P follow-on migration, `20261220073702_prevent_duplicate_pending_p2p_appeals.sql`, adds partial unique indexes for one pending appeal per user/restriction, user/event, and user/trade. Its PostgreSQL 17.11 staging rehearsal verified duplicate pending submissions fail and a new appeal is allowed after the earlier appeal is resolved; the transaction was rolled back. This migration also remains local only.


The Windows local disposable-cluster harness scripts pass `node --check`, but their runtime deliberately skips when executed from the current elevated Windows identity. Do not bypass that safety check. The separate transactional PG 17.11 staging SQL rehearsals above passed.

## 8. Complete transactional custody/approval staging rehearsal (2026-12-19)

A full functional SQL rehearsal of the actual local migration source was completed against the connected PostgreSQL 17.11 non-production staging project. It applied the canonical asset registry, PublicAML KYT audit/deposit-credit gate, KYT signer-intent binding, and all seven December 19 custody migrations in dependency order inside a single transaction.

Because the connected staging project is intentionally incomplete (nine migration-ledger rows and older base-table shapes), the rehearsal added temporary compatibility columns/settings **inside the same transaction only**. It did not claim the staging project was production-equivalent and did not update its migration ledger.

The transaction passed the following checks:
- \`check_custody_signer_durable_state_ready()\` returned \`ready=true\` with all required columns, indexes, constraints, forced RLS, triggers, functions and grants verified.
- Attestor replay protection: first claim succeeded; duplicate claim was denied. The attestor request table was not readable through its direct service-role table ACL; only the intended claim RPC was callable by service role.
- Signer reservation without an attestation was rejected. A valid 2-of-3 reservation succeeded; a single peer could not mark it SIGNED; two peers completed the quorum. A retry returned the exact signed transaction hash as an idempotent replay.
- An expired RESERVED signer session was retired to a terminal state.
- The authoritative withdrawal policy snapshot matched the synthetic settings and rolling 24-hour withdrawal history.
- AAL1 approval was rejected; an administrator could not approve their own initiated operation; support and suspended administrators were rejected.
- One administrator approval did not satisfy a two-person policy. Two independent active administrators successfully authorized and atomically consumed the approval set; a second consume was rejected.
- All custody operation/audit/approval/attestor tables, the readiness RPC, test users, withdrawal/KYT fixtures and temporary compatibility schema were absent after rollback. The staging migration ledger remained at exactly nine rows.

The complete rehearsal returned **PASS**. A separate read-only residue query confirmed temporary system settings and compatibility columns were absent. No persistent staging changes were made and no production changes were made. This is strong migration/transaction-path evidence, but it does not replace rehearsal on a restored production-equivalent staging database.

## 9. Post-quantum custody signer transport hardening (local branch)

The signer service now uses Rustls 0.23 with the \`aws_lc_rs\` crypto provider and Rustls \`prefer-post-quantum\` enabled. Both the signer API mTLS listener and peer transport explicitly select the AWS-LC provider. A regression test confirms \`X25519MLKEM768\` is the first provider key-exchange group. The Cargo lockfile records the selected dependency graph.

Verification on the current branch:
- Full signer integration test target: **13 passed, 0 failed**, including DKG refresh/repair, real-mTLS BTC/TRON signing, quorum, replay/failover, BIP32 signing, and sealed-share tamper detection. This full run was completed before the following lint-only cleanups.
- After the lint-only cleanups, the focused post-quantum provider test passed **1/1**.
- \`cargo fmt --all -- --check\` passed.
- \`cargo clippy --locked --all-targets -- -D warnings\` passed.
- The Rustls feature graph confirmed \`aws_lc_rs\` and \`prefer-post-quantum\` enabled.

The code is committed and pushed as \`6998d8800eb80f057e9dd496c2e75ddc20ce719e\` on \`wayones/full-app-production-closure-20261219\`. This is code-level cryptographic configuration and test evidence; it does not prove production mTLS identities are provisioned or that the deployed Render service is running this code.

## 10. Live Didit / KYC / transaction-monitoring readiness (2026-12-19)

The connected Didit organization/application was checked read-only. The live application is `Gogoanim` (`fe1fdfcb-38fb-4e8b-8798-db32206225dc`), while a separate sandbox application exists. The live application reports its API key as configured (redacted); no API key or webhook-secret value was read. Its current published default KYC workflow is `KYC + AML`, stable workflow ID `5558747f-8c69-4ade-8313-79de853de022`, published version 5.

### Workflow and price

- Published live workflow price is **USD 0.65 per session**, fixed at $0.65 min/max, under the configured $0.70/session ceiling. White-label is disabled. The organization reports $10 free credit for December 2026, $10 remaining, and zero reported use.
- The workflow contains OCR/ID verification, liveness, face match, AML and IP analysis. OCR age restrictions are enabled, and Didit reports age assurance through document age verification. The repository’s `assessDiditApproval` requires approved results for the five configured groups: `ID_VERIFICATION`, `LIVENESS`, `FACE_MATCH`, `AML`, and `IP_ANALYSIS`.
- The AML configuration is a person-screening node with name/DOB/country matching weights, score thresholds, adverse-media enabled, and ongoing monitoring enabled. The configuration schema exposes AML status, risk score, hit flag and hit count. **The retrieved configuration does not independently establish the exact sanctions/PEP data-source coverage, jurisdictions, matching lists or service-level guarantees.** Obtain authoritative provider confirmation before representing PEP/sanctions screening as verified coverage.
- The workflow’s `returned_data.response_attributes` is `null`. Didit explicitly defines null as returning all data points produced by the workflow to the relying party/webhooks. This is a data-minimization concern: narrow the returned attributes to the minimum required fields before live KYC release. The published workflow is reported non-editable; no live workflow changes were made.
- The compliance profile is absent (`no_profile`), so organization-specific obligations and workflow compliance checks cannot currently be certified. Website, terms, privacy and redirect/login URLs on the live application are blank. No sessions have been created; the live session list reports zero, so no real verification or webhook delivery has been demonstrated.
- Didit case-management search returns `plan_upgrade_required` for this organization. Do not rely on automatic case-management workflows as an available feature in the current plan.

### Webhook and transaction monitoring

- The live webhook destination `cf2358b5-58df-4b31-a346-fb79b750803a` points to `https://wayones.onrender.com/api/webhooks/didit`, uses v3, subscribes to `status.updated` and `data.updated`, has a signing secret set (redacted), but is **disabled**. It has zero deliveries and zero successful deliveries.
- The current branch webhook handler verifies bounded body size, signed timestamp/HMAC, application ID, stable workflow ID and environment; it enforces session/user ownership, durable event idempotency, and feature-level approval checks. It returns HTTP 410 for real provider events while `WAYONES_DISABLE_DIDIT_KYC=true`; this is an intentional fail-closed release interlock, not an unhandled webhook.
- The production Render service still runs old `main` commit `445458fd1e053df2b6eb1213ad93d636576ac539`, not this branch. Its service-level environment-key listing contains the Didit key names but never exposed their values. A service-level `DIDIT_WEBHOOK_SECRET` name exists, but value equality with the Didit destination secret cannot be proven without a controlled secret comparison. Linked environment-group values are not included in that name listing.
- Didit’s live transaction-monitoring rule list has **zero rules**, and its monitored transaction list has **zero records**. The current application also has no separately deployed Render worker or cron service. The Didit KYC AML node is identity screening and is **not evidence of transaction-level KYT**.
- The independent PublicAML transaction/address/transaction-hash/block KYT path in WAYONES remains a separate fail-closed control. Production Render service-level environment names include `KYT_PROVIDER_NAME` and `KYT_SCREENING_API_URL`, but not `KYT_SCREENING_API_KEY`; linked environment groups were not visible to this check. No API key values were read.

The separate sandbox application was used for one no-billing session-creation smoke test with a synthetic QA vendor identifier and a predefined sandbox `approve` scenario. Didit returned a hosted session URL and a session in the `sandbox` environment with the expected five feature steps (`ID_VERIFICATION`, `LIVENESS`, `FACE_MATCH`, `AML`, `IP_ANALYSIS`). A follow-up decision lookup still reported `Not Started`; therefore this proves sandbox session creation/configuration only, not a completed decision, webhook delivery, or production integration. No identity documents or personal data were supplied, and the live application was not used.

**Didit status: CONFIGURED, NOT RELEASE-READY.** The $0.65 workflow is within the $0.70 cap, but the live webhook is disabled, production code is stale, the compliance profile and legal URLs are absent, returned-data minimization is unset, transaction-monitoring rules are absent, and exact PEP/sanctions coverage is unverified. No live sessions, workflow edits, webhook changes, secret changes, purchases/top-ups, or production releases were performed.

## 11. Recovered production migration effects and live P2P trigger-context blocker (2026-12-19)

### Reconciled effects of five production-only migration records

The five production-only migration statement arrays were read from `supabase_migrations.schema_migrations.statements` (read-only) and compared with the current PostgreSQL catalog. This confirms the following effects; it does not make the recovered payloads part of the default local migration chain.

| Production version | Recovered payload | Live catalog result | Reconciliation |
|---|---|---|---|
| `20261218120848` | Restore account-deletion grace period, private cleanup queue and postgres-only finalizer; do not schedule cron automatically | Queue exists with RLS enabled and expected columns; profile trigger exists; four functions exist with empty search path; finalizer/scheduler are postgres-only; no account-deletion cron job exists | Applied effect present; external media-cleanup secrets and deliberate scheduler activation remain owner-controlled |
| `20261218121435` | Current-schema private profile wallet-identity trigger | Trigger exists on profile ID, wallet index and four chain-address columns; function is postgres-owned, invoker-security, empty search path, and not browser-executable | Applied effect present; do not replay obsolete `20261118154249_enforce_wallet_provisioning_identity.sql` (its old schema assumptions were explicitly retired) |
| `20261218121925` | Five user-scoped RLS optimizations and ten FK indexes | All ten indexes exist with the expected table/column definitions; all five feedback/P2P read predicates use statement-level `auth.uid()` | Applied effect present |
| `20261218122121` | Authenticated self-scope for 30-day P2P reputation | Function exists, postgres-owned SECURITY DEFINER, empty search path, anon execution denied; the body rejects authenticated cross-user targets | Applied effect present, but the later local-only trigger-context refinement below is still missing from production |
| `20261218122210` | Route six TOTP-enrolled trade/transfer policies through AAL2 helper | All six policies now call `assert_current_session_aal2(false)` and remain scoped to authenticated; helper is postgres-owned SECURITY DEFINER, anon execution denied | Applied effect present; local-only `20261219180000` still needs to set the helper's search path to empty (live config is currently `search_path=public, auth, pg_temp`) |

The recovered `20261218121925` payload does **not** alter the platform-ledger admin policy. The current production policy remains `is_admin()`; do not attribute a platform-ledger policy discrepancy to this recovered record. Separately, local-only `20261101120000_fix_database_advisor_findings.sql` adds a raw `auth.users.raw_app_meta_data.role='admin'` fallback to that policy, which is not present in production and requires separate security review because it may not enforce the active-profile checks in `is_admin()`.

### Confirmed production trade-trigger compatibility issue

Read-only catalog inspection confirms this live trigger chain:

1. `trg_sync_user_ad_capacity_visibility` fires after trade insert/delete or updates to trade status, escrow status or dispute state.
2. Its SECURITY DEFINER function `trg_fn_sync_user_ad_capacity_visibility()` loops over **both** NEW buyer and seller IDs (and OLD buyer/seller IDs for update/delete), then calls `sync_user_ad_capacity_visibility_for_user()` for each participant.
3. The synchronizer is SECURITY DEFINER and is not directly executable by browser roles. It calls `count_user_active_trades(p_user_id)` and, when the advertiser is below capacity, `compute_user_p2p_30d_reputation(p_user_id)`.
4. The current production count function rejects an authenticated caller whose target differs from `auth.uid()`, but does not reject an authenticated context with a missing UID and does not allow a trusted trigger-depth counterparty evaluation. The current capacity RPC only rejects cross-user inspection when `auth.uid()` is non-null, so an authenticated context with a missing UID is not rejected. The current reputation function rejects both missing UID and cross-user targets for any non-service/non-postgres role, with no trigger-context exception.
5. Therefore the trigger's evaluation of the other trade participant can raise SQLSTATE `42501` inside the trade transaction. This is a real compatibility risk for authenticated trade insert/update/delete paths, even though new trades are currently globally locked.

The exact local forward fixes are:
- `20261220070217_fail_closed_active_trade_count_rpc.sql` (applied as production version `20261220070217`): reject missing-subject authenticated requests, revoke direct browser execution, and allow cross-user evaluation only when a trusted database trigger is on-stack.
- `20261220073514_fail_closed_p2p_capacity_rpc.sql`: make the capacity RPC fail closed when the authenticated subject is missing, retain direct self-only checks, and add the same narrow trigger-depth exception to reputation evaluation.
- `tests/rehearsal-p2p-safety-controls.pg17.mjs`: explicitly checks own-user success, direct cross-user denial, missing-subject denial for the count/capacity/reputation RPCs, and an authenticated trade insert where the database trigger evaluates both participants successfully. The missing-subject reputation regression was added in commit `41664539e75aeb2b4cb6da66577c5f438c37409a`; `node --check tests/rehearsal-p2p-safety-controls.pg17.mjs` passed. The full disposable PostgreSQL harness was not run in this Administrator session because its guard intentionally skips elevated Windows identities.

A transactional PostgreSQL 17.11 staging rehearsal of the active-trade count/capacity/reputation SQL previously passed these cases and was rolled back; a read-only residue check found no temporary function/table/trigger/column changes. The local disposable-PG17 test harness is also present, but its runner deliberately skips under an elevated Windows Administrator identity and should be run under a standard identity for independent full-cluster verification.

**Remaining production action is gated:** the count fix is applied as `20261220070217`. The capacity/reputation fix in `20261219191000` still requires fresh hosted PostgreSQL 17 verification, including the dual-generation source anchor and preserved trusted trigger path; the final helper ACL guard `20261220232000` then verifies the reviewed trigger call graph and service-role-only direct access. Do not execute SQL bodies manually or edit migration history by hand. Keep trade, ad and financial release locks active until each isolated forward migration and post-deploy regression check passes.

### Interpretation of the 181-file local-only inventory

The static CSV classifier flags 144 of 181 local-only files as high risk and 37 as not high risk. That flag is a triage label, **not** a replay authorization or a finding that the 37 files are harmless. The latter group still includes financial/escrow, withdrawal idempotency, wallet/chat write restrictions, RLS policy changes and P2P appeal indexes.

One narrowly scoped semantic match is confirmed: `20261019100000_add_financial_fk_indexes.sql` contains five `CREATE INDEX IF NOT EXISTS` statements, and all five exact index names/definitions already exist in production. A later local file, `20261101120000_fix_database_advisor_findings.sql`, repeats those five indexes but also contains platform-ledger policy and service-only table policy changes; the five indexes being present does not mean that whole migration is satisfied. All remaining local-only files require object-by-object and behavior-by-behavior review.

## 12. Required safe sequence before any mainnet release

1. Complete per-file/statement-level reconciliation of the 181 remaining local-only unmatched migrations and the 26 alternate-timestamp name matches. Compare final live definitions, constraints, indexes, triggers, policies, owners, ACLs, and settings; classify historical and superseded files separately.
2. Restore/rebuild a dedicated non-production staging database from the production migration baseline/schema, not the existing nine-migration staging project. Preserve production data confidentiality; use scrubbed/minimal representative data.
3. Rehearse the seven custody migrations in dependency order on disposable PostgreSQL 17 and the schema-equivalent staging database. Run the complete `tests/rehearsal-mainnet-custody-signer.pg17.mjs` and all signer/attestor integration suites.
4. Provision the hardware-backed signer, independent HSM/KMS controls, mTLS identities, attestor secrets, and KYT credentials only after the owner-controlled service accounts and external infrastructure are ready. Never switch to exportable hot-wallet-key fallback.
5. Perform a backup and independent restore drill with verified recovery of database, signer operation/audit state, and worker replay/nonce state.
6. Deploy the application and worker topology separately, verify health/ready probes and failure-domain separation, then keep all production financial release flags closed until a formally controlled final release rehearsal has passed.
7. Apply reviewed migrations one at a time via an approved forward-only deployment sequence. Use migration history repair only for a proven history discrepancy after verifying the actual schema; history repair does not apply or undo DDL.

**Release status: NOT MAINNET READY.** The local signer code and security rehearsals are materially advanced, but the active custody/approval database dependencies are absent from production and the migration baseline is not reconciled. Keep all financial release locks active.

## Current production status — 2026-12-20 (supersedes older read-only statements above)

The original audit above is retained as a historical 19 December snapshot. Since then, six narrow security migrations have been applied separately to production project `eaiwgfxoiwxepinvcykg` and independently verified. The production `supabase_migrations.schema_migrations` ledger now has **376** records:

- `20261220053225 / deny_exportable_custody_vault_secret_reads` — guards the exposed custody Vault accessor against returning the deposit mnemonic and four hot-wallet private keys.
- `20261220054417 / harden_p2p_appeal_reference_ownership` — validates authenticated ownership and reference linkage for appeal submission.
- `20261220070217 / fail_closed_active_trade_count_rpc` — rejects missing-UID authenticated access and removes browser EXECUTE while preserving trusted trigger use.
- `20261220073514 / fail_closed_p2p_capacity_rpc` — adds the missing-subject guard, backend-only direct access, and trigger-depth-bound reputation counterparty checks.
- `20261220073702 / prevent_duplicate_pending_p2p_appeals` — adds partial unique indexes for pending appeals per user/restriction, event, and trade.
- `20261220073725 / restrict_p2p_helper_rpc_acl` — verifies the call graph and final backend-only ACL for count, capacity and reputation helpers.

Hosted PostgreSQL 17 run 59 on candidate `17421616` passed the dedicated custody and Vault rehearsals and the full migration/release matrix **35/35**, zero failures/skips; migration prefix validation was 686/686. The P2P static security contract suite passed 16/16 locally. Local PG17 runtime remains deliberately skipped under the elevated Windows Administrators identity and is not represented as a local pass.

Postflight confirms the three P2P helper RPCs are postgres-owned SECURITY DEFINER functions with empty search_path, authenticated/anon EXECUTE false, and service_role/postgres EXECUTE true. The only database function callers are the three reviewed postgres-owned trigger helpers; no database function directly calls the capacity RPC. All three pending-appeal unique indexes are present and the appeal table remains empty.

The MFA search-path gap in this advisor set is now closed by production migration `20261220074816_harden_mfa_security_definer_search_path.sql`. Live postflight verifies both `assert_current_session_aal2(boolean)` and `user_has_verified_supabase_totp(uuid)` are postgres-owned SECURITY DEFINER routines with `search_path=""`, authenticated/service_role EXECUTE preserved, and anon EXECUTE denied. The latest Supabase advisor still reports 15 authenticated-callable SECURITY DEFINER functions; those are individually reviewed user-facing/self-service functions whose authenticated grants are intentional. Do not blanket-revoke them. Auth Dashboard warnings for leaked-password protection disabled and insufficient MFA options remain separate, configuration-level remediation items; the available Supabase connector exposes no supported Auth configuration-update operation.

Production Render remains on `main` SHA `445458fd1e053df2b6eb1213ad93d636576ac539`; PR #113 remains draft/unmerged; no application deployment occurred. The global kill switch remains active, withdrawals disabled, financial cron jobs inactive, and all P2P/financial release gates remain closed. Commercial mainnet is NOT READY.
## Final database/Auth configuration status — 2026-12-20

All seven targeted database security migrations are applied and independently postflight verified; production migration ledger is 377. The final MFA path migration is recorded as `20261220074816_harden_mfa_security_definer_search_path.sql`. Both MFA helper routines are postgres-owned SECURITY DEFINER, `search_path=""`, authenticated/service_role EXECUTE preserved, anon denied.

Latest Supabase Auth Advisor: 15 authenticated-callable SECURITY DEFINER functions (individually reviewed, intentional operation-specific grants), four service/private-table RLS warnings, leaked-password protection disabled, and insufficient MFA options. The two MFA path findings have been removed.

Auth settings constraints verified from Supabase's current documentation:
- Leaked-password protection checks HaveIBeenPwned and is available on Pro and above; this project is `tier_free`. Do not represent the warning as fixed or attempt undocumented configuration writes. Reference: https://supabase.com/docs/guides/auth/password-security.
- A second phone MFA factor requires an operational SMS provider and credentials; no provider is configured, and enabling one adds third-party cost. TOTP is the existing zero-SMS factor. Reference: https://supabase.com/docs/guides/self-hosting/self-hosted-phone-mfa.
- The available Supabase connector has no supported Auth project-configuration update action. No provider, paid plan, or hidden Auth config has been changed. An app-side HIBP k-anonymity check can be evaluated separately, but it does not replace the native Supabase setting.

Render is still on old production main, no app deploy occurred, PR #113 remains draft, and all fund-moving/P2P release locks remain closed.