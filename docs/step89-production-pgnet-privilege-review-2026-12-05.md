# Step 89 - Production pg_net privilege exposure review (2026-12-05)

## Scope and safety

Read-only catalog queries against production Supabase project `eaiwgfxoiwxepinvcykg`. No table rows, request headers, response bodies, Vault secrets, or financial records were read. No DDL, DML, grants, deployment, Cron, or feature-flag changes were made.

## Findings

Production PostgreSQL 17 / pg_net 0.20.4 reports:
- `net` schema USAGE granted to PUBLIC and explicitly to anon/authenticated/service_role.
- `net._http_response` ACL: `{supabase_admin=arwdDxtm/supabase_admin,=arwdDxtm/supabase_admin}`.
- `net.http_request_queue` ACL: same PUBLIC all-table-privileges pattern.
- `has_table_privilege` returns SELECT=true for anon, authenticated and service_role on both relations.
- The response relation columns include id, status_code, content_type, headers, content, timed_out, error_msg and created. The request queue includes id, method, url, headers, body and timeout_milliseconds.

The ACL notation `arwdDxtm` represents broad table privileges (including SELECT and write-related privileges), not a least-privilege service-only grant. The role privilege check confirms effective SELECT for anon/authenticated. No relation rows or contents were queried.

## Important qualification

This catalog result alone does NOT establish that the relations are reachable over the Supabase REST/Data API. PostgREST only exposes configured schemas; the runtime setting `pgrst.db_schemas` was not visible in this SQL session (NULL), so this read-only SQL path cannot confirm the dashboard/API exposed-schema configuration. Do not claim an externally exploitable vulnerability until that setting is independently verified.

## Required remediation / verification before launch

1. Verify the project's actual PostgREST exposed-schema list in Supabase API settings or authoritative project configuration. Confirm whether `net` is excluded.
2. If `net` is exposed, treat as critical: remove `net` from exposed schemas first through an approved configuration change, then evaluate least-privilege grants with Supabase/pg_net compatibility in mind.
3. Do not blindly revoke extension-owned grants or alter managed extension objects in production. Test any ACL changes on an isolated branch and confirm pg_net's background worker / cron integration still functions.
4. Ensure the application never exposes raw pg_net queue/response relations through client-facing views or RPCs.
5. Re-run privilege and API exposure checks after an approved change; test anon and authenticated REST access without reading or returning response bodies.

## Dispatch-observability implication

The pg_net response table includes a free-text `content` field and JSONB `headers`; the future correlation collector must read only request ID, HTTP status, timeout flag, timestamp and a sanitized error classification. It must never persist or return response content, response headers, queued request headers, request body, URL, or raw error text. Restrict the collector and its ledger to trusted database roles.

## Branch/cost gate

Supabase quoted a development branch at USD $0.01344/hour (~$9.81 for 30 days of continuous runtime). The user has not explicitly approved this nonzero cost. No branch was created.

## Decision

Potential privilege exposure requires an authoritative API-exposure check. Keep production unchanged and wallet processing disabled until the schema exposure is confirmed and, if needed, a separately approved remediation is tested.
