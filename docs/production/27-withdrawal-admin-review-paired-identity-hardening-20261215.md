# WAYONES withdrawal administrator-review paired-identity hardening

**Date:** 15 December 2026

**Production project:** `eaiwgfxoiwxepinvcykg` (`paxonesflows`)

**Applied migration:** `20261215073413_harden_withdrawal_admin_review_paired_identity_totals`

## Problem and mitigation

The deployed administrator withdrawal approve/reject RPCs used paired legacy and canonical on-chain records. The previous deployed implementation did not consistently verify both mirrored payout destinations and all reserved total-deduction fields before administrative approval/rejection.

The forward-only migration adds one shared fail-closed consistency guard to both:

- `approve_withdrawal(uuid,uuid)`
- `reject_withdrawal_pending_approval(uuid,uuid,text)`

The guard runs immediately after both locked records are read and before replay returns or any review/refund/status mutation. It verifies:

- Both legacy destination mirrors (`destination_address` and `to_address`) exactly match canonical `onchain_withdrawals.to_address`. It does not lowercase chain addresses.
- User ID, positive principal amount, normalized asset and network identity match between the legacy and canonical records.
- The authoritative reserved network fee is `withdrawals.network_fee`, not the unrelated legacy `withdrawals.fee` alias.
- Legacy `total_deducted` equals principal + reserved network fee and also agrees with the canonical on-chain amount/fee and optional metadata total.
- No transaction identifier already exists in either legacy hash/txid or canonical on-chain hash on the review path.

Mismatches raise `WITHDRAWAL_ADMIN_PAIR_MISMATCH` and require reconciliation rather than approval or refund.

The migration preflights both exact function signatures, all 23 referenced column names/types, owner postgres, SECURITY DEFINER, empty search_path, service_role EXECUTE and anon/authenticated/PUBLIC denial. It preserves and postflights each function's owner, security attributes, search path and ACL.

## Verification

- Live production preflight immediately before application: both functions matched the exact anchors; owner postgres, SECURITY DEFINER, empty search_path and service-role-only execution.
- Live column preflight: all **23/23** referenced columns existed with the exact expected UUID/numeric/text/varchar/jsonb types.
- Disposable PostgreSQL 17 rehearsal: **1/1 passed**. Both approve and reject accepted valid pairs. Both rejected a mirrored destination mismatch. Approval rejected inconsistent metadata total. Rejection rejected a pre-existing canonical broadcast hash. Approval rejected a pre-existing legacy transaction hash. The rehearsal verified the legacy fee alias could differ (99) while reserved network_fee remained 2 and still pass when the paired totals agreed.
- Production postflight: both function definitions contain the guard marker and mismatch code; both remain postgres-owned SECURITY DEFINER functions with `search_path=""`; service_role retains EXECUTE; anon/authenticated/PUBLIC do not receive EXECUTE.
- Production migration ledger records version `20261215073413`.

## Financial control boundary

This change hardens administrator review; it does not enable withdrawals or perform any payout/refund. A fresh read-only production check confirmed:

- `withdrawals_enabled=false`
- `global_kill_switch_active=true`
- `utxo_withdrawals_enabled=false`

No withdrawal, deposit, transfer, balance, ledger, wallet, signing key or transaction was created or changed by the migration.

## Release decision

**Administrator paired-withdrawal review hardening is applied and verified. WAYONES remains blocked for commercial customer-funds operation.** Wallet/address provisioning, independent non-exportable signing custody and recovery, schema-matched financial E2E, chain testnet lifecycle evidence, deposit-confirmation dispatch, Didit KYC+AML operator setup, and the 290 source-only migration-history entries remain separate release gates.
