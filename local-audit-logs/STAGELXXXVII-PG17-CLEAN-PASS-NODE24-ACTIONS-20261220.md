# Stage LXXXVII — PG17 clean pass and Node 24 CI action upgrade

Date: 2026-12-20

## Full hosted PG17 verification

- Commit `8781d1a712a603ca18714c41ab17d6e775d182e1`, run `50573367523`.
- PostgreSQL 17.12: 34 tests executed, 34 pass, 0 fail, 0 skipped; full matrix duration 39.28s.
- Migration version scan: 685 files, 685 unique prefixes.
- Custody approval/lock-order contracts: 14/14.
- Dedicated custody migration runtime rehearsal: 1/1.
- All 9 job steps completed successfully, including cleanup steps.

## CI action maintenance

- The passing run still emitted GitHub's Node 20 deprecation warning because `actions/checkout@v4` and `actions/setup-node@v4` embed Node 20 runtimes.
- Updated the workflow to the verified immutable release SHAs: `actions/checkout` v7.0.1 `3d3c42e5aac5ba805825da76410c181273ba90b1`; `actions/setup-node` v7.1.0 `949feb2413d6458794dcd2491c4babbbce0c15c1`.
- Checkout now sets `persist-credentials: false`; workflow permissions remain `contents: read`; Node runtime remains 24.20.0; runner remains ubuntu-24.04.
- Hosted run 29 must validate all 34 PG17 tests and confirm no Node 20 deprecation warning. The workflow action change has not yet been hosted-verified.

## Release boundary

No production/staging migration, ACL, secrets, cron, Render deployment, Didit setting, signer, broadcast, balance or financial release setting was changed. Production remains NOT READY.