# WAYONES � Authenticated SECURITY DEFINER Authorization Audi

**Audit date:** 2026-12-19
**Source branch:** wayones/full-app-production-closure-20261219
**Production project inspected read-only:** eaiwgfxoiwxepinvcykg (paxonesflows, PostgreSQL 17.6.1.166)
**Scope:** 18 Supabase security-advisor findings for authenticated-executable SECURITY DEFINER functions.

## Executive resul

**Authorization review completed; targeted branch-only remediations implemented and verified by automated tests. Production remains unchanged.**

The advisor reports 18 SECURITY DEFINER functions executable by authenticated sessions. Read-only catalog checks confirmed all 18 are postgres-owned SECURITY DEFINER functions, none are executable by anon, and the user-facing functions have operation-specific identity checks. Three functions were unnecessarily executable by browser roles despite being used only through backend routes or postgres-owned triggers. Their candidate migrations now revoke authenticated execution while preserving service-role or owner execution. Two MFA functions had a non-empty search_path and now have a forward-only candidate migration to use an empty search_path without changing their ACLs.

The most material application-level bypass was in POST /api/p2p/appeals: the route used the service-role client to insert appeal rows directly, which bypassed the newer database ownership/linkage RPC. The route now uses the authenticated submit_p2p_appeal RPC. It validates reference identifiers and evidence-reference shape before the call; the database derives user_id from auth.uid() and checks ownership/linkage atomically.

## 1. Function-by-function classification

### Backend-only helpers � browser execution removed in candidate migrations

| Function | Production caller evidence | Branch disposition |
|---|---|---|
| count_user_active_trades(uuid) | Referenced by postgres-owned SECURITY DEFINER functions enforce_p2p_ad_spam_and_pair_limits, enforce_user_active_trade_limit, and sync_user_ad_capacity_visibility_for_user. | Revoke PUBLIC, anon, and authenticated; retain service_role. The trigger owners retain owner execution. Also fails closed when an authenticated subject is missing or differs outside a trigger. |
| get_user_p2p_trade_capacity(uuid) | Application calls occur through backend/admin clients in the P2P safety policy and safety-status routes. | Revoke PUBLIC, anon, and authenticated; retain service_role. Authenticated users still receive their own capacity through the server endpoint. |
| compute_user_p2p_30d_reputation(uuid) | Application calls occur through backend/admin clients in P2P safety-status and admin risk routes. | Revoke PUBLIC, anon, and authenticated; retain service_role. The candidate migration also preserves the narrow internal trigger-context check for counterparty evaluation. |

The caller review did not find a browser-side direct RPC call for these three functions. The service-role route is the supported interface; direct browser execution is not needed.

### Authenticated user-facing functions � grants retained with identity checks

| Function | Authorization boundary reviewed |
|---|---|
| create_buy_ad_atomic(...) | Requires authenticated JWT role and auth.uid(); creates for the caller only, locks the caller profile, and rejects inactive, restricted, held, frozen, banned, or minor-restricted accounts. |
| create_sell_ad_atomic(...) | Same caller binding and profile-state enforcement; retains atomic ad creation contract. |
| enforce_and_list_device_sessions() | Uses auth.uid() and the JWT session identifier; requires that session to belong to the caller and prunes only that caller's sessions. |
| revoke_device_session(uuid) | Restricts revocation to sessions belonging to auth.uid(); prevents revoking the current session. |
| set_my_presence(boolean) | Requires authenticated role and auth.uid(); updates only the caller's profile. |
| set_user_block_atomic(uuid,text) | Binds the actor to auth.uid(), locks the relevant user records, and enforces target/self/admin restrictions. |
| submit_p2p_appeal(uuid,uuid,uuid,text,jsonb) | Requires authenticated role and derives the appeal owner from auth.uid(); candidate function verifies ownership and cross-linkage for restriction, responsibility event, and trade references. API now calls this RPC rather than inserting with service role. |
| raise_trade_dispute(uuid,uuid,text) | Checks caller identity against the supplied user ID, verifies buyer/seller participation or active administrator identity, and locks the trade before state transitions. |
| record_ad_offline_open_attempt(text,text) | Derives buyer identity from auth.uid(), checks account readiness/restrictions, and validates the ad/trade relationship under row/advisory locking. |
| initiate_trade_with_escrow(...) | Authenticated calls are bound to auth.uid() and mismatched caller IDs are rejected; trusted service-role calls use the server-supplied caller identity and participant-checked idempotency replay. |
| is_active_full_admin_for_current_user() | Passes auth.uid() to the canonical active full-admin actor predicate; does not accept an arbitrary user ID. |
| is_admin() | Returns true only for service-role execution or the active administrator identity of auth.uid(). |
| verify_admin_login(uuid,uuid) | Requires both user identifiers to match auth.uid() for browser execution and then validates canonical active-admin identity and account status. |
| assert_current_session_aal2(boolean) | Requires auth.uid(), evaluates the caller's verified TOTP state, and checks the JWT AAL2 claim when required. |
| user_has_verified_supabase_totp(uuid) | Allows a non-service caller to query only their own TOTP status; null or mismatched caller IDs fail closed. Empty search_path migration added. |

These functions legitimately support authenticated application actions or RLS/policy checks. The advisor warning alone is not a reason to revoke them wholesale; each has a different self/participant/admin scope.

## 2. Branch remediations

1. Hardened POST /api/p2p/appeals to use the authenticated Supabase client and call submit_p2p_appeal with p_restriction_id, p_event_id, p_trade_id, p_reason, and p_evidence_refs. Removed privileged direct insertion and the weaker restriction-only pre-check. Malformed supplied IDs are rejected, at least one reference is required, and evidence refs are bounded to at most 20 non-empty strings of at most 2,048 characters.
2. Updated 20261220070217_fail_closed_active_trade_count_rpc.sql to revoke direct authenticated execution from count_user_active_trades while preserving service_role and postgres trigger-owner execution.
3. Updated 20261220073514_fail_closed_p2p_capacity_rpc.sql to revoke direct authenticated execution from get_user_p2p_trade_capacity and compute_user_p2p_30d_reputation while preserving service_role execution.
4. Added 20261219210000_harden_aal2_totp_security_definer_paths.sql. It checks exact function signatures, postgres ownership, SECURITY DEFINER mode, current expected search_path and existing grants before moving assert_current_session_aal2(boolean) and user_has_verified_supabase_totp(uuid) to an empty search_path. Postconditions verify that authenticated/service_role grants remain and anon remains denied.
5. Added static regression tests for appeal-RPC routing, backend-only P2P helper grants, and MFA/TOTP search_path preservation. Added these tests to test:production-hardening. Updated the disposable PG17 P2P rehearsal to verify backend-only ACLs and retained service-role access.

## 3. Verification

- P2P anti-spam/authorization test file: 15/15 passed, including the new appeal-route no-service-role-insert contract and backend-only RPC ACL contract.
- Existing authenticated SECURITY DEFINER snapshot tests: 5/5 passed.
- New MFA/TOTP search_path migration contract: 1/1 passed.
- Full TypeScript project check: passed.
- Full test:production-hardening gate: passed, exit code 0, 53.09 seconds. This included edge-worker typecheck/build, Render runtime, attestor/mTLS, UTXO, custody/KYT, signer, API, rate limiting/MFA, PublicAML, worker configuration, production release interlocks, migration/ACL regressions, and the newly added tests.
- Migration version preflight: 665 files scanned; 665 unique valid prefixes.
- git diff --check: passed.
- Disposable PostgreSQL 17 P2P rehearsal: skipped, not passed. The current Windows session is an Administrator account and the harness deliberately requires a standard non-admin identity. No attempt was made to bypass this safeguard or change the machine account.

## 4. Production state and rollout limits

No production SQL writes, migrations, function ACL changes, function replacements, Auth configuration changes, environment changes, deployments, or release-flag changes were made during this audit.

Production still has the 18 advisor findings until the candidate migrations are reviewed and applied. The current production migration ledger is latest at 20261218122210; all candidate migrations dated 2026-12-19 remain unapplied. The hardening branch is not the code currently deployed on Render. Do not deploy or enable financial/P2P operations solely because source tests pass.

The candidate ACL changes are safe only with their documented application call paths: count helper calls from postgres-owned SECURITY DEFINER triggers; capacity and reputation reads go through backend/admin routes. The MFA path migration preserves the current role grants and tightens only name resolution. All candidate SQL must still be rehearsed against a schema-matched isolated PostgreSQL 17 instance and reviewed with the full production migration reconciliation before any production application.

**Release verdict: NOT MAINNET READY.** Signer provisioning, commercial KYT, migration reconciliation/application, current hardening deployment, worker proof, backup/restore proof, and live compliance configuration remain separate blockers.
\n
## Current production delta — 2026-12-20 (supersedes the original read-only rollout statement)

The original 19 December audit above described a read-only state. Two of its targeted fixes have since been applied separately to production:

- `20261220054417 / harden_p2p_appeal_reference_ownership`: live `submit_p2p_appeal` now validates authenticated ownership and all supplied restriction/event/trade cross-links, limits evidence references, and grants EXECUTE only to `authenticated` (not `anon` or `service_role`). The application route already uses the caller's authenticated Supabase client.
- `20261220070217 / fail_closed_active_trade_count_rpc`: live `count_user_active_trades(uuid)` now rejects missing-UID authenticated calls, denies direct authenticated/anon RPC execution, and preserves `service_role` plus the postgres-owned trusted trigger path. The live ad-enforcement trigger remains installed and retains its internal call path.

Supabase's current Auth/Database Security Advisor after the count ACL hotfix reports **17** authenticated-executable SECURITY DEFINER warnings (down from 18), not 18. The remaining P2P warnings are `get_user_p2p_trade_capacity` and `compute_user_p2p_30d_reputation`; they still require the pending capacity/reputation migration. That candidate now recognizes exactly two reviewed function-source generations and replaces the complete identity block for each. In the deployed production generation, it replaces both the null-ID test and the later self-only role/UID predicate, and postflight rejects any surviving old predicate. The disposable P2P rehearsal tests both source generations and reapplies the production-style generation for idempotency. The pending ACL-only migration additionally validates the full live helper call graph; catalog inspection across all schemas found only the three reviewed postgres-owned trigger helpers calling count/reputation, and no function directly calling capacity.

The two MFA helper search paths (`assert_current_session_aal2(boolean)` and `user_has_verified_supabase_totp(uuid)`) are still non-empty and their empty-path migration remains pending. Leaked-password protection and insufficient MFA options also remain Auth configuration warnings.

Production Render remains on `main` SHA `445458fd1e053df2b6eb1213ad93d636576ac539`; no application deployment or P2P/financial release switch was changed. Mainnet remains NOT READY.
## Superseding live status — 2026-12-20

The preceding current-production delta was written before the final P2P production changes. The production ledger now has 376 records and all six targeted migrations have been applied separately:

- `20261220053225 / deny_exportable_custody_vault_secret_reads` — blocks exportable signing material through the exposed custody Vault RPC.
- `20261220054417 / harden_p2p_appeal_reference_ownership` — appeal ownership/linkage validated, authenticated-only RPC.
- `20261220070217 / fail_closed_active_trade_count_rpc` — missing UID rejected; direct authenticated/anon helper execution removed.
- `20261220073514 / fail_closed_p2p_capacity_rpc` — capacity missing-subject guard and trigger-depth-only reputation counterparty evaluation; direct authenticated/anon helper execution removed.
- `20261220073702 / prevent_duplicate_pending_p2p_appeals` — three partial unique indexes for pending appeal references.
- `20261220073725 / restrict_p2p_helper_rpc_acl` — explicit backend-only helper ACL and reviewed trigger-side caller graph.

Current Supabase advisor: **15** `authenticated_security_definer_function_executable` warnings (from 18 initially), 4 `rls_enabled_no_policy`, leaked-password protection disabled, insufficient MFA options. Thirteen of the 15 reported SECDEF functions have empty search_path; two MFA helpers retain `public, auth, pg_temp` and are the next isolated hardening candidate. The remaining 15 authenticated-callable functions have been individually reviewed as operation-specific user-facing/self-service functions; do not blanket-revoke.

Live postflight: all three P2P helper RPCs remain postgres-owned SECURITY DEFINER functions with empty search_path, authenticated/anon EXECUTE false, service_role/postgres EXECUTE true. Three reviewed postgres-owned trigger callers remain installed. The new appeal unique indexes all exist; appeal table remains empty.

Hosted PG17 run 59 on candidate `17421616` passed all 35 rehearsals with zero failures/skips, including the dual-source capacity/reputation rewrite and helper-ACL migration. The P2P static contract suite passed 16/16 locally. Local disposable PG17 execution remains skipped under the elevated Windows Administrators identity and is not claimed as a pass.

Production Render remains on `main` SHA `445458fd1e053df2b6eb1213ad93d636576ac539`; PR #113 remains draft/unmerged. No application deployment, signer activation, P2P release, financial switch, or funds movement occurred. Mainnet remains NOT READY.
## Final MFA-path and Auth Advisor refresh — 2026-12-20

Supabase recorded the MFA search-path migration as `20261220074816 / harden_mfa_security_definer_search_path`. Live postflight confirms `public.assert_current_session_aal2(boolean)` and `public.user_has_verified_supabase_totp(uuid)` remain postgres-owned SECURITY DEFINER functions with `search_path=""`; authenticated and service_role EXECUTE remain true, anon EXECUTE remains false. The current database catalog query returns `nonempty_mfa_paths=0` for both helpers.

The latest warning-level Auth Advisor still reports 15 `authenticated_security_definer_function_executable` findings, four `rls_enabled_no_policy` findings, `auth_leaked_password_protection`, and `auth_insufficient_mfa_options`. The 15 callable functions have been individually reviewed; their authenticated grants are intentional for self-service/admin actions with caller binding and should not be blanket-revoked. The 4 private-table warnings are handled by service-only grants/private release-gate access and do not imply direct anon/authenticated table access.

Current Supabase documentation says leaked-password protection uses HaveIBeenPwned and is available on the Pro plan and above: https://supabase.com/docs/guides/auth/password-security. The production project is on `tier_free`, so this hosted Auth setting is not available without a paid plan. Supabase's phone MFA guide requires a real SMS provider (for example Twilio) and credentials; no provider is configured and this would add third-party operating cost: https://supabase.com/docs/guides/self-hosting/self-hosted-phone-mfa. TOTP remains the enabled zero-SMS factor. We did not enable phone MFA, configure an SMS provider, or upgrade the project.

The available connected Supabase actions do not expose a supported Auth-config mutation operation. Do not patch Auth internals or change project config through undocumented APIs. Remaining Auth dashboard warnings are therefore recorded as platform/owner-side configuration items; the app-side registration/password flow can separately add a privacy-preserving leaked-password check if required, but it cannot make Supabase's native Auth setting appear enabled.

Database migration ledger: 377 records, latest `20261220074816`. Hosted PG17 run 61 and PR run 62 on the reconciled pre-MFA-filename commit passed 35/35 with zero failures/skips; the exact MFA migration file/test-path rename is being committed and will receive a fresh hosted rerun. Render remains on `main` SHA `445458fd1e053df2b6eb1213ad93d636576ac539`, PR #113 remains draft, and production financial gates remain closed.