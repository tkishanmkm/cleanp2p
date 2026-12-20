# Stage LXXXVI — hosted PG17 matrix passed; signer/KYT still blocked

Date: 2026-12-20

## Hosted PostgreSQL 17 run 27

- Run ID `50572960044`, commit `bc4dca857ca825ef505325e474093c835c4fc305`.
- Full PostgreSQL 17.12 release rehearsal matrix: **34 tests, 34 passed, 0 failed, 0 skipped**.
- Migration inventory: 685 files, 685 unique valid version prefixes.
- Two-phase custody approval/lock-order contracts: 14/14.
- Dedicated custody migration rehearsal: 1/1.
- All matrix groups passed including 12 pending December baseline migrations in isolated rollback/forward rehearsal, P2P safety/fraud, KYT/deposit interlocks, MFA, maintenance workers, withdrawal gates and 30 service-role JWT-only worker RPCs.

## Local cleanup after the passing run

The run-27 code included two consecutive `RESET ROLE` statements before the final DBA-owned idempotent migration re-apply. The isolated local branch removes the redundant second reset only; one owner-context reset remains. After this cleanup: Node syntax pass, withdrawal contracts 17/17, typecheck pass, full production-hardening pass (81.75 seconds before reset de-duplication), and diff check pass. Hosted run 28 is required to validate the exact cleaned test source.

## Production signer/KYT status

- Production source gates remain hard-coded false for non-exportable signer and on-chain screening.
- Render still serves `main` at old commit `445458fd`, Free plan; no signer or policy-attestor endpoint/HMAC/key ID/mTLS settings in direct environment names; no `KYT_SCREENING_API_KEY`.
- Legacy hot-wallet/mnemonic variable names remain in Render; values not inspected. Production Vault retrieval of exportable private keys/mnemonics is blocked before RPC by source guard. Do not rotate/delete without key/address reconciliation and recovery plan.
- `custody_signer_operations` remains direct service_role DML-capable with status default `SIGNED`; immutable audit, approvals and attestor request tables absent.
- KYT v2 evidence aggregator is source-gated; v1 direct transaction enrich is blocked in production; LTC coverage not supported/verified.

No production migration, secret, provider, Render deployment, cron, signer, broadcast, balance or financial control was changed. Mainnet remains NOT READY.