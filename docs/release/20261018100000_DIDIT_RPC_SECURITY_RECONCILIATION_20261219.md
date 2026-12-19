# Didit KYC RPC and webhook security reconciliation

- **Audit date:** 2026-12-19
- **Repository:** `tkishanmkm/cleanp2p`
- **Branch:** `wayones/full-app-production-closure-20261219`
- **Production Supabase project:** `eaiwgfxoiwxepinvcykg`
- **Scope:** live database function catalog and ACL inspection; current-branch initiation/webhook source inspection. No production changes and no Didit dashboard changes.

## Decision

**Do not apply the historical migration `20261018100000_restrict_didit_kyc_rpc_execution.sql` as written.**

That file grants `service_role` execution on the legacy `public.initiate_didit_kyc(uuid,text)` RPC. Production currently grants no execute permission for anon, authenticated, service_role, or PUBLIC, and already has an empty search path. The old function accepts a caller-supplied target user ID and has a session-role fallback when `auth.uid()` is absent. Granting service-role access would reopen a legacy code path that the current implementation no longer needs.

The production database instead uses `public.initiate_didit_kyc_secure(uuid,text,uuid)` for session registration. This replacement is executable by service_role only, validates the signed service-role JWT, binds the supplied actor to the target user or a full active administrator, and enforces KYC state and session uniqueness before atomically creating the session record.

## Production function ACL and search-path findings

All relevant functions are owned by `postgres` and have `search_path = ''`.

| Function | anon | authenticated | service_role | Assessment |
|---|---:|---:|---:|---|
| `initiate_didit_kyc(uuid,text)` (legacy) | Denied | Denied | Denied | Keep inaccessible; do not grant service_role |
| `initiate_didit_kyc_secure(uuid,text,uuid)` | Denied | Denied | Allowed | Current server-only initiation RPC |
| `claim_didit_webhook_event(text,text,text)` | Denied | Denied | Allowed | Server-only durable event claim |
| `finish_didit_webhook_event(text,text,text,uuid,boolean)` | Denied | Denied | Allowed | Server-only lease finalization |
| `apply_didit_webhook_state(...)` | Denied | Denied | Allowed | Server-only atomic KYC state writer |
| `admin_update_user_kyc_authorized(uuid,text,uuid,text)` | Denied | Denied | Allowed | Server-only, active full-admin and actor-email checks |
| `sync_didit_kyc_status(uuid,text,text,jsonb)` | Denied | Denied | Denied | No browser/server-role direct execution |
| `get_my_kyc_info()` | Denied | Denied | Denied | Not directly callable through these roles |
| `get_user_kyc_tier(uuid)` | Denied | Denied | Denied | Not directly callable through these roles |

The legacy `initiate_didit_kyc` body:
- Allows a caller with `auth.uid()` to target only that same UID.
- When no UID exists, checks `current_setting('role', true) = 'service_role'`.
- Accepts arbitrary `p_user_id` in that no-UID branch.
- Performs old attempt and status checks, then writes the profile session pointer and a verification row.

Its ACL is already more restrictive than the historical migration asks for. Its empty search path is already in place. The historical file's `GRANT EXECUTE TO service_role` would create an unnecessary alternate entry point and must be rejected.

## Current secure session-initiation path

Current branch source:
`src/app/api/kyc/initiate/route.ts`

The route:
1. Rejects immediately when `WAYONES_DISABLE_DIDIT_KYC=true`.
2. Validates either the supplied Bearer token with Supabase Auth `getUser(token)`, or the cookie session with `getUser()`; a malformed or invalid bearer token cannot fall back to a different cookie identity.
3. Applies a per-user rate limit of 10 attempts per 300 seconds.
4. Bounds the request body to 16 KiB, parses JSON, and accepts only the `userId` field.
5. Uses the authenticated user as the default target. Cross-user initiation requires `verifyServerAdmin` to return an authorized full admin; support-admin identity is explicitly excluded.
6. Validates the Didit server configuration before contacting the provider.
7. Uses the Supabase service-role client to probe the secure RPC. The null-actor probe is designed to return `actor_required` before any database mutation; the route fails closed unless it receives that exact response.
8. Applies local account restrictions and retry checks before provider session creation.
9. Creates a hosted Didit session server-to-server. Government ID images and OCR payloads remain in Didit; the app does not accept document images from the browser.
10. Requires a UUID session ID and an HTTPS `verify.didit.me` URL with no userinfo or non-default port.
11. Registers the session through `initiate_didit_kyc_secure`, passing the authenticated actor's actual ID. The database verifies the actor exists and, for a different target, is an active administrator. It rejects banned, suspended, on-hold, locked, already-verified, already-reviewed, over-limit, and reused-session cases.
12. Uses a database advisory lock for session registration and writes the profile pointer and verification row atomically.

The secure database function validates `auth.jwt()->>'role' = 'service_role'`, requires a non-null actor that exists in `auth.users`, and requires either actor = target or `public.is_active_admin_identity(actor)`. It checks profile state and attempt limits under row locks and prevents a provider session ID from being attached to multiple users.

## Current webhook processing path

Current branch source:
`src/app/api/webhooks/didit/route.ts`

Verified source controls include:
- A 2 MiB bounded request body and strict UTF-8 decoding.
- A ten-digit Unix-second timestamp with a five-minute replay window; signed body timestamp must equal the header.
- Strong current and optional previous webhook secrets; HMAC-SHA256 V2 canonical JSON and V1 raw-body formats are kept separate.
- Constant-time digest comparison; previous-key signatures are checked only against the separately configured previous secret.
- Exact Didit application, workflow and live/sandbox environment binding.
- Test webhook acknowledgements are accepted only after signature and configuration validation and exit before session lookup or KYC state mutation.
- Real event processing remains disabled when `WAYONES_DISABLE_DIDIT_KYC=true`.
- Session ownership is resolved from the registered profile pointers and verification row; exactly one registered owner and exactly one verification row are required, and the signed payload's vendor_data must match that owner.
- Stable payload digest/idempotency keys and database event leases prevent duplicate processing and stale-worker writes.
- `claim_didit_webhook_event`, `apply_didit_webhook_state`, and `finish_didit_webhook_event` are service_role-only and use empty search paths.
- The state-application RPC fences by lease token, session, event, digest, active profile/session binding, and verification-row ownership. It rejects unsupported profile patch fields and strips the document fingerprint from vendor data after storing the HMAC fingerprint in its dedicated table.
- Approval requires feature-level validation, valid DOB, age evaluation and duplicate identity checks. Raw document numbers are not stored.

## External provider readiness remains incomplete

The secure code path does not mean live KYC is ready:
- The live Didit webhook is still disabled and has zero deliveries.
- The running Render service is still on the old `main` deployment and has `WAYONES_DISABLE_DIDIT_KYC=true`; the old deployed webhook returned 410 by design.
- The live Didit compliance profile and website/terms/privacy/redirect information were not complete in the previous provider audit.
- Didit's workflow data minimization and authoritative AML/PEP/sanctions source coverage still require provider/account confirmation.
- The sandbox session smoke test verified session creation only; the synthetic session remained Not Started. It did not prove a completed identity check or webhook delivery.
- The existing live workflow price is $0.65/session, within the requested $0.70 cap, but price does not establish a complete compliance product scope or legal suitability.

No provider configuration, webhook state, API key, environment variable, live session, or production database setting was changed.

## Safe migration reconciliation outcome

| Historical statement | Live state | Action |
|---|---|---|
| Revoke anon/authenticated/PUBLIC execute on legacy `initiate_didit_kyc` | Already denied | Semantically satisfied |
| Grant execute on legacy `initiate_didit_kyc` to service_role and postgres | Would reopen legacy RPC | **Reject** |
| Set legacy RPC empty search path | Already empty | Semantically satisfied |
| Use secure `initiate_didit_kyc_secure` | Present; service_role-only | Preserve |

Do not run the historical file, grant legacy service-role access, or mark the entire file applied via migration repair. Keep the secure replacement path as the only supported session-registration route.

## Release status

**Didit database RPC security: current live ACLs are restricted; secure replacement code and webhook path are source/catalog-verified. Historical grant migration: unsafe to replay. Live provider activation: BLOCKED. Mainnet: NOT READY.**

Keep Didit disabled until the current branch is deployed, environment secrets and webhook signing are configured, provider compliance profile/data-minimization/coverage are verified, and a real end-to-end sandbox webhook and decision test passes without production customer PII.
