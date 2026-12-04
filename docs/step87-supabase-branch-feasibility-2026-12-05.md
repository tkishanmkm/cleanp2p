# Step 87 - Supabase development-branch feasibility (2026-12-05)

## Scope

Read-only assessment of the Supabase organization/project inventory and the local main-branch migration/route contract. No branch was created, no cost was incurred, and no project/database/secret/deployment state was changed.

## Organization and branch inventory

- Organization: `Paxones`, ID `ndtwoqmplkxmpjwgwjby`, plan `free`.
- Production project: `paxonesflows`, ref `eaiwgfxoiwxepinvcykg`, region `ap-northeast-1`, PostgreSQL 17.6.1.166, ACTIVE_HEALTHY.
- Existing development branches on production: none.
- Existing staging project: `cleanp2p-staging`, ref `tazvjyrdondcrdrkggqe`, region `ap-northeast-1`, PostgreSQL 17.11.0.003, ACTIVE_HEALTHY.
- The Supabase branch tool states that branch creation can incur hourly compute and other usage charges. No price quote was requested because the tool requires the user to identify/confirm the organization first; no branch was created.

## Migration/route compatibility review

- Main contains `supabase/migrations/20261204180000_secure_deposit_confirmation_worker_dispatch.sql`; production ledger does not yet contain it.
- The actual app route exists at `src/app/api/workers/confirmations/route.ts`, matching the migration's `/api/workers/confirmations` target.
- The route validates timestamp/request-id/signature format, exact task/body, then calls the service-only verifier RPC. It fails closed if the RPC is missing or errors. It checks the deposit-confirmation feature flag before invoking the worker; disabled returns HTTP 423. Success/failure returns aggregate counts only, not deposit identifiers or transaction hashes.
- The migration has hard prerequisites: a Vault secret named `wayones_app_base_url` containing a valid HTTPS origin, available pg_cron/pg_net/Vault/pgcrypto functions, and the existing `public.get_wallet_custody_runtime_readiness()` function whose definition must contain the withdrawal-worker route needle exactly once. The migration creates a random worker token in Vault and stores only its hash in a private table.
- It installs the Cron job inactive. It does not turn on deposit confirmations; activation is explicitly separate.
- A fresh dev branch does not carry production data. Therefore any branch test must not assume the application URL Vault secret is present. It needs a disposable test-only HTTPS origin/secret configured on the branch, never a production credential. The branch must be inspected after provisioning before attempting the migration.

## Decision

A development branch is the best isolated hosted Supabase integration target, but its hourly cost must be quoted and explicitly accepted before creation. Existing staging is not suitable without first catching up its schema, which is also a mutation and broader migration exercise. Do not use production for rehearsal.

## Next

Request the user's confirmation to quote the development-branch cost under the Paxones organization. Once the exact quote is returned, show the amount/recurrence and obtain explicit agreement before branch creation. Then test migration and dispatch using only throwaway branch credentials, keep the Cron job inactive, and verify pg_net request/response correlation without invoking real financial processing.
