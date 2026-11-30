# Custodial wallet scratch PostgreSQL verification - 2026-11-30

## Scope and isolation

A disposable PostgreSQL 17.12 cluster was initialized under the Windows user's temporary directory and bound only to 127.0.0.1:55432. Its database was cleanp2p_wallet_verify. It was separate from the pre-existing Windows PostgreSQL service, whose password-protected database was not accessed or modified. No production or staging SQL writes were run.

The scratch schema reproduced the live public.sweep_operations columns and status contract required by the candidate sweep migrations, plus a minimal onchain_deposits parent. Synthetic BTC, LTC, TRON and ETH rows were created only in this scratch database. This is targeted migration/trigger/RPC execution, not a full clone of the entire production Supabase schema.

## Applied and executed against scratch

1. The exact persist_signed_tron_sweep_transaction(uuid,text,text,text,text,integer) function was extracted from the repository's 20261102204103_durable_tron_sweep_and_safe_retry.sql migration and installed. The production function definition and scratch definition have the same whitespace-normalized MD5 (1209287438d5b14258ffb4be4ca6a839); the raw generated-definition MD5 differs because pg_get_functiondef formatting/length differs.
2. 20261105150000_require_utxo_finality_proof.sql installed successfully.
3. 20261121210000_persist_tron_sweep_amount_with_signed_payload.sql installed successfully after the default-zero defect described below was corrected locally.
4. 20261121220000_freeze_persisted_sweep_amount.sql installed successfully.
5. 20261128130000_confirmed_sweep_finality_monitor.sql installed successfully after the UTXO proof table and exact recorder signature existed.

## Database-backed assertions passed

### BTC/LTC proof and confirmation guard

- BTC confirmation without a persisted proof was rejected.
- A worker that did not own the sweep lease could not record a proof.
- BTC depth below six confirmations was rejected.
- A BTC proof with two independent source names and six confirmations was accepted.
- An LTC proof with two independent source names and twelve confirmations was accepted.
- The guarded status transition to CONFIRMED succeeded only after a matching recent proof was persisted.
- Direct insertion of a BTC sweep already in CONFIRMED without proof was rejected.

### TRON signed-payload and amount binding

- A non-owner worker was rejected by the durable signed-payload RPC.
- Amounts with more than six decimal places were rejected.
- The valid synthetic TRON signed transaction, hash and amount 10.123456 were stored together; the state moved to READY_TO_BROADCAST.
- Replaying the exact signed payload/hash/amount returned idempotent success.
- Changing an already-positive amount was rejected by the amount immutability trigger.

Defect found and repaired locally: production sweep_operations.amount_swept has DEFAULT 0 and is nullable. The original candidate wrapper only permitted NULL or an identical amount, so a new row using the production default 0 could not persist its first positive TRON amount. The wrapper now treats 0 as the one-time unset placeholder (NULL OR 0 OR exact same amount). Existing positive mismatches remain rejected, and the separate immutability trigger prevents later positive-amount mutation. The worker call site passes the exact balanceUsdtExact value to this wrapper before broadcast.

### Confirmed-sweep observation monitor

- The migration seeded BTC/LTC monitor baselines from the matching persisted UTXO proofs.
- A service worker claimed a due monitor lease and recorded a canonical observation.
- A later baseline hash/height change created one open FINALITY_REGRESSION incident.
- The observation RPC returned financial_state_changed = false; sweep/deposit/reservation financial state was not mutated by monitoring.
- An ETH sweep could not transition to CONFIRMED without its original baseline; a valid lease-fenced 12-confirmation SUCCESS baseline allowed confirmation and enqueued the monitor row.
- Direct insertion of an ETH sweep already in CONFIRMED without a baseline was rejected.
- TRON required a 19-confirmation original baseline before confirmation and then enqueued the monitor row.

## Production findings remain unchanged

The live paxonesflow project was rechecked read-only:

- platform_settings.withdrawals_enabled = false.
- system_settings.prevent_withdrawals = true; emergency_mode = false.
- sweep_operations.amount_swept default is 0, nullable is YES.
- The production amount immutability trigger/function is absent.
- The production UTXO proof table/recorder/confirmation guard, TRON amount wrapper, and confirmed-sweep monitor tables/RPCs remain absent from the live catalog and migration ledger.
- Production profiles, wallets, wallet_assets, user_wallets, onchain_deposits, onchain_withdrawals, and sweep_operations each currently contain zero rows.

No production migration, DDL/DML, balance mutation, withdrawal, transfer, deposit credit, escrow operation, provider broadcast, key access, secret change, commit, push or deployment occurred.

## Remaining blockers

- The scratch database is schema-focused, not a full production-schema clone. It does not verify every dependent migration, deposit, withdrawal, UTXO reservation, EVM nonce/gas-funding, refund or accounting path end-to-end.
- No provider-backed RPC/chain tests were run for Ethereum, BSC, TRON, Bitcoin or Litecoin. No real signed transaction was broadcast.
- Production currently lacks the candidate finality/amount migrations. Their SQL hash/provenance, full-schema preflight, row-count review and rollback procedure must be reviewed before any production application.
- The production amount immutability migration is also absent and must be included in the reviewed candidate set.
- Render secret presence and the Didit deployed signing-key alignment remain unverified.
- Full application test-all is still guarded until a disposable database with the complete schema is available.
- Release, production DDL, deployment and withdrawal enablement remain gated by explicit release approval.

Checklist progress is not increased by this targeted scratch run; the wallet remains PARTIAL/NOT PRODUCTION READY.