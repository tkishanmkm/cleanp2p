# Stage LXXXV — PG17 run-26 final fixture correction

Date: 2026-12-20

## Run 26

- GitHub Actions run `50572699755`, commit `f7c06fb5f1412403c2d6d72ec511ef6a37747069`.
- Full PostgreSQL 17 matrix: 34 executed, 33 passed, 1 failed, 0 skipped.
- Migration preflight 685/685; two-phase custody contracts 14/14; dedicated custody runtime rehearsal 1/1.

## Remaining failure and correction

The only failure was on the second idempotent application of `20261220300000_harden_withdrawal_network_controls_and_jwt.sql`. The PG17 test still had `SET ROLE service_role` active, so the migration's `information_schema.columns` preflight could not see all required `asset_networks` columns and correctly raised its fail-closed error.

The fixture now resets to the postgres/database owner immediately before rerunning the migration. Service-role RPC calls and queue claims remain exercised as `service_role`; the network registry operator update is separately performed as postgres. The production migration and its strict preflight are unchanged.

Local syntax and diff checks pass. Hosted run 27 is required to verify all 34 tests with zero failures and zero skips. No production write, ACL change, migration, deployment, secret, cron, signing, broadcast, balance action or financial release change occurred.