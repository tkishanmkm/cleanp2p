# Step 70 — Withdrawal worker approval gate

Date: 2026-12-05
Repository: tkishanmkm/cleanp2p
Target database: production eaiwgfxoiwxepinvcykg

## Finding

The live production pause controls were confirmed closed during this read-only audit:

- platform_settings.withdrawals_enabled = false
- platform_settings.global_kill_switch_active = true
- platform_settings.utxo_withdrawals_enabled = false
- system_settings.prevent_withdrawals = true
- system_settings.emergency_mode = false
- inspected dispatchable onchain_withdrawals states (PENDING, PROCESSING, READY_TO_BROADCAST, AMBIGUOUS_BROADCAST): 0 rows

This meant the database itself was holding the current dispatcher closed. No withdrawal queue rows were claimed or read beyond the aggregate count.

A latent source-level bypass nevertheless existed. src/jobs/worker-config.ts defined three independent withdrawal approvals:
- WAYONES_WORKER_ENABLE_WITHDRAWAL
- WAYONES_WORKER_WITHDRAWAL_BROADCAST_APPROVED
- WAYONES_WORKER_WITHDRAWAL_SETTLEMENT_APPROVED

However, src/jobs/withdrawalWorker.ts did not consult resolveWorkerFeatureFlags(process.env).withdrawal in either processWithdrawalQueue() or checkSubmittedWithdrawals(). The cron and worker routes authenticated their requests but passed directly into the shared worker. The worker's checkCircuitBreakers() only checked database pause controls. Thus, if the database controls were opened while those separate environment approvals remained unset, the intended application-level approval gate was not enforced by the shared worker.

## Remediation committed

The shared worker now enforces the combined withdrawal flag:
- processWithdrawalQueue() returns WITHDRAWAL_WORKER_NOT_APPROVED before checkCircuitBreakers() and before claim_pending_withdrawals when any of the three approvals is absent.
- checkSubmittedWithdrawals() returns zero checked/confirmed before claim_pending_withdrawal_confirmations when the same approval is absent. This closes the confirmation/settlement path used by the background loop too.
- All current dispatch entry points route through these two guarded shared functions: /api/cron/withdrawals/dispatch, /api/workers/withdrawals and /api/workers/withdrawal-worker. The legacy /api/cron/withdrawals route re-exports the shared withdrawals worker route.

Tests added: tests/withdrawal-worker-approval-gate.test.mjs
- Confirms the three approvals remain required.
- Confirms the dispatch approval check precedes the database queue claim.
- Confirms the settlement approval check precedes the confirmation claim.
- Confirms all three direct worker entry points use the shared processor.

## Validation and operational boundary

- Code/test changes committed to main only.
- Tests, typecheck and build were not executed in this connector-only edit. Automated validation remains outstanding.
- No secrets or environment values were read or changed.
- No database writes, migration applications/repairs, Cron edits, worker invocations, customer balance operations or deployments were performed.
- The production database pause controls remain unchanged and closed. Keep withdrawal dispatch and settlement off until a clean-checkout focused test plus full quality gate passes and the wallet release is explicitly approved.


## Additional withdrawal migration semantic mapping

Several older source migrations in the unmatched list describe contracts that differ from the live production implementation. Their names should not be replayed blindly:

- The current app's preflight replay lookup is get_withdrawal_idempotency_replay; its atomic reservation is request_withdrawal_idempotent. Both are SECURITY DEFINER with empty search_path and service-role-only EXECUTE.
- The production implementation uses public.financial_idempotency_keys (RLS enabled, no client table grants/policies) with unique (user_id, idempotency_key) and (user_id, action_type, idempotency_key) constraints. The old withdrawal_idempotency_keys table expected by 20261019180000 and 20261031140000 is absent. The active wrapper and replay lookup both use the unified financial idempotency table and the same normalized request hash. Do not create the historical table alongside the live implementation.
- onchain_withdrawals.idempotency_key is NOT NULL and has a unique index. The paired withdrawals.idempotency_key also has a unique partial index. The active wrapper records the user-scoped idempotency key to both paired rows in the same reservation transaction.
- The active request_withdrawal RPC is service-role-only and is called only through request_withdrawal_idempotent by the current service code. Its live body checks system pause/emergency controls, platform governance settings, user account/KYC/password-change restrictions, pending approval/daily limit history, locks the user's profile and balance row, and atomically writes the withdrawal pair, balance reservation and ledger event.
- The current TypeScript service additionally requires ENABLE_WITHDRAWALS=true, a verified user session, account eligibility, password-change hold, TOTP when enabled, an enabled asset/network registry entry, exact decimal validation, a fresh fee/price quote and a 16–128 character idempotency key. It does not fall back to the direct request_withdrawal RPC when idempotency lookup or reservation is unavailable.
- Active queue claiming is claim_pending_withdrawals(integer,text), with per-withdrawal worker ID and lease expiry. The old one-argument claim and the old two-argument unleased broadcast recorder do not grant EXECUTE to service_role. Current worker code uses the lease-aware signatures; those validate worker identity/lease and persist signed payload state.
- The historical 20261028123000_enforce_hot_wallet_only migration requires public.platform_wallets, which is absent in production. Current getEvmHotWalletSigner instead reads EVM_HOT_WALLET_PRIVATE_KEY and EVM_HOT_WALLET_ADDRESS through the server-only provider. Do not apply the platform_wallets migration independently or assume it describes the current signer architecture.

## Focused approval-gate validation status

- The exact main tree and commit were re-read after commit aa8f133d0c0a84cd7027cb098ad14f3704a847bf; both shared worker guards are present before their respective database claim RPCs.
- GitHub Actions returned zero workflow runs and the commit status contains zero checks for this commit. The focused test is committed but has not been executed; typecheck/build/full quality gate also remain outstanding.
- The code-only change is not deployed. Production pause controls remain closed as listed above.
