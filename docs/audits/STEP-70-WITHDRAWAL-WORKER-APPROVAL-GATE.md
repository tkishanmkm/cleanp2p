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
