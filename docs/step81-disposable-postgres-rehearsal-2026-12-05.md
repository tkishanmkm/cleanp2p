# Step 81 - Disposable PostgreSQL deposit and lease rehearsal

Review date: 2026-12-05
Scope: isolated PostgreSQL 17.12 runtime rehearsal using the reviewed production canonical deposit function, first-deposit candidate, and actual claim/release RPC definitions. This is test evidence only, not deployment approval.

## Environment and safety boundary

- Created a fresh local PostgreSQL 17.12 cluster bound only to `127.0.0.1:55432`, with separate disposable databases for first-deposit, canonical credit, migration-drift, and lease tests.
- The pre-existing PostgreSQL service on port 5432 was left untouched. No credentials were read or changed.
- Production and staging were not connected to for writes. No production/staging migrations, RPCs, Vault values, Cron schedules, feature flags, balances, deposits, withdrawals, or deployments were changed.
- The rehearsal uses a targeted fixture containing the actual canonical `process_deposit_atomic` function source and the relevant table columns. It is not a full clone of all 325 production migrations or the complete production schema; the existing staging project remains unsuitable for that purpose.

## First-deposit migration and canonical credit results

Applied the reviewed `20261123154441_guard_terminal_deposit_registration_replay.sql` hardening migration and `20261203144955_initialize_wallet_asset_on_first_deposit.sql` candidate only inside the disposable database. The candidate was not applied to production.

Runtime checks against the canonical credit function:

- First-ever ETH deposit created the missing zero-value wallet asset row and credited the exact requested amount.
- Replaying the same transaction/output returned `ALREADY_CREDITED`, `credited=false`; wallet balance remained unchanged and exactly one ledger entry existed.
- Reusing the same transaction/output with a different amount returned `EXISTING_DEPOSIT_IDENTITY_MISMATCH`.
- Twelve concurrent calls for the same transaction/output produced exactly one `CONFIRMED` credit and eleven `ALREADY_CREDITED` results; exactly one wallet row, deposit row, on-chain row, and ledger row remained.
- A missing wallet row with prior ledger history returned `WALLET_ASSET_REQUIRES_RECONCILIATION` and was not recreated.
- A disabled asset returned `ASSET_NOT_ENABLED` without creating a wallet row.
- A negative existing wallet balance returned `WALLET_ASSET_BALANCE_INVALID` without changing the balance.

A separate first-deposit-only fixture also passed 20 concurrent initializations with exactly one wallet row. A deliberately drifted canonical function was rejected by the candidate preflight; the failed transaction left the drifted definition intact and did not partially install the patch.

The migration assertion SQL passed for postgres ownership, `SECURITY DEFINER`, `search_path=pg_catalog`, advisory locking, first-deposit initialization, ledger-history refusal, invalid-balance protection, and the intended execute ACL.

## Deposit confirmation lease results

Executed the repository's actual `claim_pending_deposit_confirmations` and `release_pending_deposit_confirmation_claim` definitions in a separate disposable database, then applied `20261128192214_fix_pending_deposit_claim_return_row.sql`.

- Bounded claims selected the oldest pending row; a second worker skipped the active lease and claimed the next row.
- A third worker could not claim either active lease; a wrong owner token could not release another worker's claim.
- After lease expiry, a new worker reclaimed the row. The former token was fenced; the current owner released it successfully; the released row could be claimed again.
- Claim/release execute privileges were limited to `service_role` and `postgres`; `anon` and `authenticated` were denied.

The initial rehearsal of the older claim implementation exposed the stale-return behavior that `20261128192214_fix_pending_deposit_claim_return_row.sql` corrects. The corrected migration was then applied in the disposable database and the runtime lease checks passed.

## Automated regression evidence

- First-deposit / candidate migration suite: **10/10 PASS**.
- Deposit lifecycle safety: **11/11 PASS**.
- Confirmation worker lease migration contracts: **3/3 PASS**.
- Pending registration: **9/9 PASS**.
- Independent chain verification: **7/7 PASS**.
- No-direct-credit tests: **2/2 PASS**.
- Total focused automated regression tests: **42/42 PASS**.
- `git diff --check`: PASS.

## Remaining limits and release gates

- This targeted PostgreSQL fixture validates the first-deposit migration, canonical credit/idempotency behavior, and claim/release lease recovery. It does not reproduce the entire production schema or run the complete `process_deposit_atomic_with_lease` wrapper against every production table/constraint.
- It does not verify live chain-provider access, the confirmation worker's external RPC evidence, HMAC dispatch against production Vault, active Supabase Cron scheduling, or production deployment readiness.
- Production still lacks the reviewed confirmation-dispatch prerequisites recorded in Step 80. Automatic deposit confirmation/credit remains fail-closed. Withdrawals remain disabled; global kill switch and UTXO withdrawal prevention remain active.

## Conclusion

Step 81's targeted disposable PostgreSQL rehearsal passed for first-deposit initialization, concurrent/idempotent credit, immutable output identity, ledger-history refusal, disabled-asset refusal, corrupt-balance refusal, migration drift refusal, and lease recovery/ownership. This is not approval to apply the candidate migration or enable any customer financial processing.