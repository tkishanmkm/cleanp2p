# Step 85 - Concurrent replay and dispatch integration boundary (2026-12-05)

## Results

### Concurrent request-ID replay

Result: `STEP85_CONCURRENT_REPLAY_ONE_WINNER_PASS`.

- Started two independent PostgreSQL client sessions concurrently.
- Both presented a valid HMAC for the same request UUID, using the exact verifier function body extracted from the reviewed dispatch migration and the disposable test-only key.
- A temporary BEFORE INSERT delay forced both sessions to contend at the replay-ledger insert.
- Exactly one session returned TRUE and one returned FALSE.
- The replay ledger contained exactly one row.

This validates the unique-key plus `INSERT ... ON CONFLICT (request_id) DO NOTHING` concurrency behavior under actual PostgreSQL session contention.

### Vault and pg_net availability

The installed Windows PostgreSQL 17 distribution does not include the `vault`, `pg_net`, or `pg_cron` extension control files. A genuine Supabase Vault decryption/permission rehearsal and actual `net.http_post` queue/response integration test cannot be run in this local environment. The Step 84 Vault-compatible fixture tests only the verifier's expected secret lookup contract; it does not prove Supabase Vault grants or decryption behavior.

Migration review also confirms that the Cron block currently executes `PERFORM net.http_post(...)`, discarding the returned pg_net request ID. This means the schedule code does not persist a dispatch receipt identifier for later correlation with pg_net's asynchronous response table. This is an observability/integration gap, not proof that the HTTP request fails. Do not activate the schedule until a Supabase-compatible rehearsal verifies queue insertion, response correlation, and failure visibility. Any change to dispatch receipt handling should be based on the exact deployed pg_net version/schema, not a guessed local mock.

## Regression and safety

- Focused confirmation worker regression suite: 36/36 PASS.
- `git diff --check`: PASS.
- Disposable PostgreSQL cluster stopped and removed; existing Windows PostgreSQL service remained running.
- No Supabase production/staging connection or mutation, no Vault access, no Cron activation, no deployment, no customer/financial state changes, and no secrets read.
- Confirmation schedule and deposit credit remain gated; withdrawals disabled; global kill switch active.

## Artifacts

- `supabase/tests/fixtures/step85_concurrency_setup.sql`: deterministic contention trigger for disposable DB only.
- `supabase/tests/deposit_confirmation_hmac_step85_concurrent_call.sql`: signed verifier call used by both concurrent sessions.

## Next blocker

Use a schema-matched Supabase project or a Supabase local stack that includes the same Vault, pg_net and pg_cron versions. Verify Vault secret access under the actual function owner, concurrently consume a request UUID, submit the Cron HTTP call while keeping its job inactive, correlate the returned pg_net request ID with its eventual HTTP response, and confirm failure visibility. Do not activate Cron or deposit credit. Then decide whether to persist dispatch request IDs/health telemetry and run the full TypeScript/build gate.
