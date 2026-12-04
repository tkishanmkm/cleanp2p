# Step 86 - Hosted Supabase Vault / pg_net / Cron deployment audit (2026-12-05)

## Scope and safety

Read-only audit through the connected Supabase management/database tools. Checked the CleanP2P production project `eaiwgfxoiwxepinvcykg` (project label `paxonesflows`) and staging project `tazvjyrdondcrdrkggqe`. No Vault secret values or names were read. No SQL writes, RPC calls, secret mutations, schedule changes, deployments, or financial actions were performed.

## Hosted extension availability

Both hosted projects are ACTIVE_HEALTHY and have these extensions installed:
- `supabase_vault` 0.3.1
- `pg_net` 0.20.4
- `pg_cron` 1.6.4
- `pgcrypto` 1.3

This corrects the local-only limitation from Step 85: the hosted projects do have the needed extension families. Production exposes `net.http_post(url text, body jsonb, params jsonb, headers jsonb, timeout_milliseconds integer) RETURNS bigint`. The pg_net request queue and `net._http_response` relation are present.

## Production deployment gap

The production migration ledger currently ends at `20261203115634` (`report_utxo_withdrawal_release_gate_accurately`). It does not contain migration `20261204180000_secure_deposit_confirmation_worker_dispatch`, which is present in the checked-out GitHub main worktree. The production catalog also does not contain `public.verify_deposit_confirmation_worker_signature`.

No deposit-confirmation Cron job is registered. Existing production Cron jobs are unrelated: expired P2P trade cancellation, ad retention, read-only wallet reconciliation, market price update, and presence expiry. All five are currently active; none is the confirmation worker. Production Cron metadata shows 18,749 historical run records, zero queued pg_net requests, and 144 pg_net response records. Response contents were not read.

Production Vault contains 12 secret rows; only the count and table metadata were inspected. The `vault.decrypted_secrets` SELECT grant metadata shows service_role and postgres grants. No secret row, secret name, ciphertext or decrypted value was queried.

## Staging readiness

Staging has the same Vault/pg_net/pg_cron extension versions, and the pg_net queue/response and Vault catalog relations exist. However, its migration ledger contains only five entries, the latest dated 2026-11-29 and unrelated to the confirmation-worker dispatch migration. Staging has no Cron jobs, no pg_net requests/responses and no confirmation-worker migration. It is not currently a schema-matched application integration environment for this worker.

## Conclusion

The prior claim that hosted Supabase lacks the extensions was too broad: production and staging have them. The actual blocker is deployment/schema state. The worker dispatch migration and verifier are not installed in production, and staging is not caught up to the current application migration set. The production Cron has unrelated active jobs; none was changed.

Do not apply the worker migration to production or staging as part of this audit. Before integration testing, prepare a disposable Supabase-compatible branch or a separately approved staging rollout after confirming its cost/availability and reviewing the exact migration prerequisites. Seed only a throwaway Vault key there, then test the verifier, role grants, pg_net request ID and response correlation. Keep confirmation Cron inactive and financial gates closed throughout.

## Next

Step 87: verify whether an isolated Supabase development branch can be used without cost or production-data risk; review branch/migration compatibility and the exact dispatch migration dependencies. Do not create a branch until its cost and authorization are clear. If unavailable, keep using local rehearsal and document the deployment blocker rather than touching production.
