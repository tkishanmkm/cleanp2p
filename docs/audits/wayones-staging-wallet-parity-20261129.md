# Step 92 staging wallet parity audit (2026-11-29)

## Read-only snapshot

- Target: Supabase staging project cleanp2p-staging (`tazvjyrdondcrdrkggqe`). No schema changes, fixtures, data writes, migration application, reset, or destructive test was performed.
- Current public schema: 29 base tables and 1 view.
- Existing RLS is enabled on the staging `profiles`, `wallets`, `wallet_assets`, `onchain_deposits`, `deposits`, `withdrawals`, and `onchain_withdrawals` tables.

| Required custody table | Present | Columns | RLS |
|---|---:|---:|---:|
| profiles | Yes | 12 | Enabled |
| wallets | Yes | 6 | Enabled |
| wallet_assets | Yes | 6 | Enabled |
| onchain_deposits | Yes | 20 | Enabled |
| deposits | Yes | 15 | Enabled |
| withdrawals | Yes | 16 | Enabled |
| onchain_withdrawals | Yes | 17 | Enabled |
| sweep_operations | No | 0 | N/A |
| gas_funding_operations | No | 0 | N/A |
| utxo_reservations | No | 0 | N/A |
| withdrawal_broadcasts | No | 0 | N/A |
| withdrawal_nonce_reservations | No | 0 | N/A |
| kyc_webhook_events | No | 0 | N/A |
| confirmed_sweep_finality_monitor | No | 0 | N/A |
| confirmed_sweep_finality_incidents | No | 0 | N/A |

## Disposition

Staging is not schema-matched to the production custodial wallet worker contract and cannot safely host the current deposit, withdrawal, gas-funding, sweep, UTXO, or finality lifecycle fixtures. Several existing base tables also have substantially fewer columns than the production schema. The project migration ledger is incomplete relative to the current production migration chain. Applying the whole migration folder or cherry-picking DDL into this database without reconstructing the exact prerequisite chain would risk creating a misleading or partially mutated test environment.

Step 92 remains OPEN. Safe next requirement is a disposable, schema-matched database/project or a reviewed staging migration baseline with complete prerequisite and rollback validation. Production and staging were left unchanged. Withdrawals remain disabled and the global kill switch remains active.
