# Stage LXXXII — PG17 run-23 diagnosis and run-24 candidate

Date: 2026-12-20

## Run 23

- GitHub Actions run: `50571434180`.
- Commit: `fa064bf6939a5493c2068f26cb57683982973fab`.
- PostgreSQL 17.12: 34 tests executed, 31 passed, 3 failed, 0 skipped.
- Migration prefix preflight: 685/685 unique valid versions.
- Custody approval/lock-order contracts: 14/14 pass.
- Standalone custody runtime rehearsal: 1/1 pass.

## Three fixture corrections

1. P2P: the prior test mistakenly opened two savepoints before the first expected failure and rolled them both back, leaving the second expected denial to abort the transaction. Each denial now has its own savepoint and rollback-to-savepoint.
2. Maintenance: the future retry test allowed an unrelated queue row to remain available. The fixture now marks unrelated non-leased rows complete, leaving the target future-retry row as the only available candidate; firstLease and secondLease remain concurrently leased.
3. Withdrawal: the identity marker was inline after a SQL comment rather than on the exact two-space-indented standalone line required by the production migration. The fixture now matches that line anchor; migration preflight remains fail-closed and unchanged.

## Local verification after corrections

- Changed PG17 source syntax: PASS.
- P2P contracts: 16/16 PASS.
- Maintenance contracts: 6/6 PASS.
- TypeScript typecheck: PASS.
- `npm run test:production-hardening`: PASS, exit 0, 86.04 seconds.
- `git diff --check`: PASS.
- Hosted run 24 remains required; no full matrix result is claimed yet.

Production remains unchanged. Keep deposits, credits, withdrawals, sweeps, signer activation and P2P financial release locked. Mainnet remains NOT READY.