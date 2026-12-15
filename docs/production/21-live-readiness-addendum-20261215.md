# WAYONES live production-readiness addendum — 2026-12-15

## Release decision

**NOT PRODUCTION READY. Real customer deposits, withdrawals, signing, broadcasting and automatic sweeps must remain disabled.**

This is a current addendum to earlier audit notes. It records read-only production findings and source fixes in a separate local worktree. No production or staging SQL, Vault values, Cron schedules, financial records, Render settings, funds or deployments were changed.

## Source and worktrees

- Repository: tkishanmkm/cleanp2p (WAYONES only).
- Audited deployed commit: 445458fd1e053df2b6eb1213ad93d636576ac539.
- Isolated worktree: C:\Users\theki\wayones-release-audit-20261215.
- Local branch: wayones/production-hardening-20261215.
- The original C:\Users\theki\cleanp2p-wayones-work was left untouched at detached commit 24fecb43317c5b4f331649bc61e7caf8463a08ec with 148 pre-existing modified/untracked entries; it is 358 commits behind origin/main. Do not reset or merge it without separate reconciliation.
- No commit, push, merge to main or deployment was made. Render auto-deploys from main, so this branch was not pushed.

## Source fixes in isolated branch

1. Localized the KYC-provider-disabled safety notices in all 11 supported locale files. KYCVerifyButton now uses the shared LocalizedText component; the identity settings notice/title use corresponding translation keys.
2. Tightened mapKycamlCaseOutcome: pending is returned only when both the case status and automated decision are non-final. Inconsistent final/pending state pairs now fail closed as unable_to_verify.
3. Added a server-side KYCAML readiness check to the Support Admin retry-grant API. It authenticates the Support Admin and verifies emergency 2FA first, then returns 503 KYC_PROVIDER_NOT_READY before any retry-counter mutation unless the provider reports ready.
4. Updated KYC/Didit contract tests for the current fail-closed behavior: legacy session creation returns 503, retired Didit callbacks return 410 without identity mutation, and support retry grants require a ready replacement provider.
5. Added regression cases for mismatched KYC terminal states.

No wallet, custody, ledger, migration, cron or financial code/data was changed.

## Verification

- Frozen Bun dependency install: PASS.
- bun run typecheck: PASS.
- bun run lint: exit 0, but many existing security/object-injection, unsafe-regex, React-hook and image optimization warnings remain. This is not a clean lint/security review.
- bun run build:worker: PASS; worker bundle approximately 470.7 KB.
- bun run build: PASS; Next.js 15.5.29 compiled and generated all 33 static pages.
- Migration filename/version preflight: PASS; 624 files, 624 unique valid prefixes.
- git diff --check: PASS.
- i18n/language-switch and priority coverage: 34/34 PASS.
- i18n template/corrupt locale/button/presence tests: 18/18 PASS.
- UI layout contract: 8/8 PASS.
- Legacy presence contract: 2/2 PASS.
- KYCAML client contract: 9/9 PASS.
- KYC provider retirement/support retry contracts: 12/12 PASS.
- Deposit confirmation safety: 22/22 PASS.
- Wallet migration candidate contracts: 10/10 PASS.
- Blockchain worker contracts: 5/5 PASS.
- Reconciliation fail-closed contract: 1/1 PASS.
- Trade media/admin-access contracts: 3/3 PASS.
- 2FA lifecycle/admin RPC/marketplace contracts: 41/41 PASS.
- Admin user-management: 2/2 PASS.
- Admin mandatory 2FA gate: 3/3 PASS.
- Admin alerts fail-closed: 3/3 PASS.
- SELL reservation/security feedback contracts: 18/18 PASS.
- OAuth/auth/webhook hardening source checks: PASS.
- Node/Edge 2FA session compatibility: PASS.

These are focused unit, source-contract and build checks, not proof of production financial safety.

bun run test:all stops at financial integration tests because they require a disposable DB configured with PAXONES_TEST_SUPABASE_URL, PAXONES_TEST_SUPABASE_SERVICE_ROLE_KEY and explicit mutation opt-in. Production was not used as a test database. Playwright E2E, schema-matched disposable-DB tests, live testnet end-to-end transactions and a restore drill remain unperformed.

The current origin/main package audit has no critical/high advisory under npm audit --package-lock-only --audit-level=high, but five moderate findings remain in the legacy ESLint 8 dependency chain. The automatic remedy proposes a breaking ESLint 10 upgrade; it was not forced.

## Live production findings — Supabase

Production ref eaiwgfxoiwxepinvcykg was inspected read-only on 2026-12-15.

- profiles=2; wallets=0; user_deposit_addresses=0; onchain_deposits=0; onchain_withdrawals=0; ledger_entries=0; trades=0; hot_wallet_config=0.
- deposit_addresses=4, but there are 0 active owned deposit addresses. Readiness reports 4 orphaned address rows and 0 custodial wallet fixtures.
- withdrawals_enabled=false, global_kill_switch_active=true and utxo_withdrawals_enabled=false. These flags were not changed.
- The custody-readiness RPC reports blocked: no custodial wallet fixtures, no active owned addresses, no hot-wallet config, no active confirmation dispatch, and UTXO release interlock disabled. It reported zero financial mutations and zero broadcasts.
- Production migration ledger: 333 unique versions, latest 20261211171845. Current source tree: 624 migration files. The 291-version difference requires exact reconciliation; it does not authorize replaying all missing SQL.
- deposit_addresses lacks the target user/wallet foreign-key relationship; its network column type differs from user_deposit_addresses.network. Four address rows require ownership investigation before constraints, relinking or deletion.
- Cron jobs #17 (sweeper) and #18 (withdrawal worker) are active; confirmation dispatch #19 is inactive. Code gates worker execution with explicit feature flags and the withdrawal worker checks the global kill switch and withdrawals setting. Actual Render feature-flag values were not read.
- Catalog review found 10 SECURITY DEFINER functions executable by authenticated users. Sampled bodies contained caller/admin checks, but each requires a complete authorization review. Supabase advisors report additional policy/configuration warnings; do not apply blanket RLS or ACL changes.

## Custody — all assets/networks

The application retrieves private-key material from Supabase Vault into the ordinary Render application/worker process, then signs EVM, Tron and UTXO transactions in-process. This is not isolated HSM/KMS/MPC signing. Render also has environment-variable names for wallet private-key/mnemonic material; values were not read.

**Critical blocker:** implement and independently review a non-exportable signing boundary (HSM/KMS/MPC or equivalent independently assured custody), key-generation/rotation/backup/recovery procedures and a documented key ceremony. Ensure application workers cannot export raw private keys.

This applies separately to BTC, LTC, ETH, USDT ERC20, USDT BEP20 and USDT TRC20. Derivation/allowlist unit tests do not prove safe production signing.

## KYCAML live readiness

The KYCAML health endpoint returns HTTP 200, but readiness remains false:

- automated_verification=not_ready; approval_enabled=false.
- Sanctions sources: 0/5 ready (UN, OFAC SDN, OFAC non-SDN consolidated, EU and UK).
- PEP: 1 configured, 0 ready.
- Adverse media: no configured source.
- Verification engines: 0/8 ready (document integrity/authenticity, OCR, MRZ, expiry, liveness, face match and duplicate identity).
- Production release validation is not attested.

HTTP 200 is service health, not a verified identity decision. KYC must stay fail-closed until real verification engines, fresh licensed screening sources and independent validation are complete.

## Runtime / operations

- Render wayones (srv-dc1eip942hec73a581n0) deploys from main and auto-deploys on changes. It is on the Free plan; no health-check path was configured in this audit.
- The public app health endpoint returned HTTP 200. This does not prove database, custody, KYC, signing or financial workflow readiness.
- No restore drill, complete incident-response exercise, testnet transaction lifecycle or independent custody/security review was evidenced.

## Required release gates

1. Isolated signing custody, independently reviewed key ceremony, recovery, backup and controlled rotation.
2. Reconcile the 624 source migration files against the 333 production migration rows; prepare only forward-only, approved migrations.
3. Identify and reconcile the four orphan deposit addresses; rehearse wallet/address schema changes against a schema-matched disposable DB.
4. Complete testnet E2E for all six asset/network combinations: deposit, confirmation, withdrawal, sweep, fee/gas, duplicate handling, reorg, failure recovery and ledger reconciliation.
5. Complete and attest production KYC document/face/liveness engines and licensed sanctions/PEP/adverse-media sources with freshness and failure-handling.
6. Run financial/security integration suites on a disposable schema-matched database; run Playwright E2E and concurrency/failure tests.
7. Verify backup restoration, incident response, monitoring/alerts, and function/RLS/ACL authorization.
8. Triage five moderate dependency findings and the existing lint/security warning backlog without suppressing rules or forcing incompatible major upgrades.
9. Obtain independent custody/security review and required compliance/legal/organizational approvals.

## Final state

**NOT PRODUCTION READY.** The application build and focused tests pass, but production has no wallets or ledger fixtures, no active owned deposit addresses, no HSM/KMS/MPC custody, and the KYCAML provider is not ready. The kill switch remains active; withdrawals are disabled. This isolated branch is not deployed or pushed. Do not accept, sign, sweep, broadcast or withdraw customer funds.
