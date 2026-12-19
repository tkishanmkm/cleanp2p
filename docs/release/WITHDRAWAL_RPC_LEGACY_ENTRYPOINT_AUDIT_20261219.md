# Withdrawal RPC Legacy Entrypoint and Caller Audit — 2026-12-19

## Scope and evidence

This review combined a static application RPC call-site scan, focused worker/refund contract tests, and read-only PostgreSQL catalog queries against production project `eaiwgfxoiwxepinvcykg`. The staging project `tazvjyrdondcrdrkggqe` was checked only to confirm whether the current runtime RPC set exists. No production or staging SQL writes, ACL changes, migration applications, or financial operations were performed.

The static scanner covers RPC calls in `src/app/api`, `src/jobs`, `src/worker.ts`, and `src/lib`. It is a source call-site inventory, not proof of all runtime paths or deployed application versions. PostgreSQL catalog checks establish current signatures and privileges, not complete business correctness of the function bodies.

## 1. Current application call graph

The current source does not directly call any of these retired/unleased entrypoints:

- `request_withdrawal`
- `request_withdrawal_v2`
- `process_withdrawal_request`
- `complete_onchain_withdrawal`
- `process_failed_withdrawal`
- `lock_funds_for_withdrawal`
- `allocate_hot_wallet_nonce`

The active source paths use the following guarded RPC contracts instead:

- Customer reservation: `request_withdrawal_idempotent`.
- Pre-broadcast failure refund: `process_failed_withdrawal_with_dispatch_lease` with the worker ID.
- Receipt-confirmed refund: `process_failed_withdrawal_with_confirmation_lease` with the confirmation worker ID and transaction hash.
- Successful settlement: `complete_onchain_withdrawal_with_confirmation_lease`.
- Nonce reservation: `allocate_onchain_withdrawal_nonce`.
- Signed transaction persistence and broadcast recording: `persist_signed_onchain_withdrawal` and `record_onchain_withdrawal_broadcast`, with the per-withdrawal worker identity.

A regression was added to `tests/withdrawal-rpc-call-graph.test.mjs`: the scanner now includes all seven retired function names plus the old hot-wallet nonce allocator, and the test fails if application code begins directly invoking any of them. It also asserts that the idempotent reservation and lease-aware worker calls remain present.

## 2. Production PostgreSQL catalog snapshot

The following current worker RPCs were present in production. Each was `SECURITY DEFINER`, owned by `postgres`, configured with `search_path=""`, denied to `anon` and `authenticated`, and executable by `service_role`:

- `allocate_onchain_withdrawal_nonce(uuid,text,text,text,bigint)`
- `persist_signed_onchain_withdrawal(uuid,text,text,text,text,bigint,text)`
- `record_onchain_withdrawal_broadcast(uuid,text,text)`
- `complete_onchain_withdrawal_with_confirmation_lease(uuid,text,numeric,text,text)`
- `process_failed_withdrawal_with_dispatch_lease(uuid,text,text,numeric,text,boolean)`
- `process_failed_withdrawal_with_confirmation_lease(uuid,text,text,numeric,text,boolean,text)`
- `request_withdrawal_idempotent(uuid,text,text,numeric,numeric,text,numeric,text)`

The old `record_onchain_withdrawal_broadcast(uuid,text)` overload also exists, but production catalog checks show it is not executable by `anon`, `authenticated`, or `service_role`; the active three-argument worker-ID-fenced overload is the service-role entrypoint.

The legacy completion/refund primitives present in production are `complete_onchain_withdrawal(uuid,text,numeric,text)` and `process_failed_withdrawal(uuid,text,numeric,text,boolean)`. Both are `SECURITY DEFINER`, postgres-owned, empty-search-path functions with no execute privilege for `anon`, `authenticated`, or `service_role`. The lease-aware definer wrappers are the trusted execution boundary. The obsolete `allocate_hot_wallet_nonce(integer)` and `allocate_hot_wallet_nonce(text,text,bigint)` overloads are also postgres-owned, empty-search-path, and non-executable by `anon`, `authenticated`, or `service_role`.

The Step 51 legacy signatures for request, completion, refund, and fund-lock functions are absent from the production catalog. This is stronger than merely relying on their ACL revokes. The staging migration equivalents remain isolated and are not part of the production migration chain.

### Residual privileged reservation surface

Production still has `request_withdrawal(uuid,text,text,numeric,numeric,text,numeric)` as a postgres-owned `SECURITY DEFINER` function with empty `search_path` and `service_role` execution. The application source scan found no direct call to this raw function; its intended call path is through `request_withdrawal_idempotent`, which itself is a postgres-owned definer function. Because service_role retains the ability to invoke the raw request function directly, this is a remaining least-privilege hardening candidate. Do not revoke it until every live database-side caller and the complete idempotent wrapper contract have been verified on a disposable production-schema clone. No grant was changed in this review.

## 3. Staging limitation

The staging project returned no rows for the current reservation, nonce, signed-payload, broadcast, and worker-lease RPC names. Staging is not schema-compatible with production and cannot presently provide a meaningful hosted integration test of the current withdrawal worker. Do not treat the staging Step 51 ACL rehearsal as proof that the current application RPC contracts are deployed there.

## 4. Verification

- Focused staging ACL recovery, call-graph, worker database-fencing, and refund-argument suite: **22/22 passed**.
- Withdrawal refund/broadcast safety source-contract audit: **18/18 passed** in the adjacent focused run.
- `git diff --check`: passed after the change set was normalized.
- Production and staging database work in this review: read-only catalog queries only; no changes made.

## 5. Remaining work

1. Perform a complete production database-side caller inventory for the seven-argument raw `request_withdrawal` function, then rehearse any proposed privilege reduction against a disposable schema clone before creating a forward-only production migration.
2. Establish a schema-matched staging or disposable PostgreSQL integration environment for current withdrawal worker contracts; the present staging project is too incomplete.
3. Continue custody signer provisioning and mainnet release-gate work separately. This audit does not enable withdrawals, signing, sweeper jobs, or financial release controls.
