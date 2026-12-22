# Account closure, KYC access, and support-admin scope hardening

**Date:** 2026-12-20
**Status:** Account-anonymisation and KYC least-privilege schema migrations applied to production. Account-deletion scheduling remains deliberately disabled.

## Account closure and anonymisation

The existing account closure path retains its 20-day grace period and lease-backed media-cleanup workflow. The applied production migration \`20261220161923 / account_deletion_public_anonymisation\` upgrades the postgres-owned finalizer and username trigger so a completed closure:

- changes the public username to a deterministic, non-identifying "deleted" plus MD5-derived tombstone;
- clears profile full/legal/display names, username-linked public identity, avatar/photo URLs, date of birth, email copy, country, residential address, visibility settings and the legacy identity-document-number field;
- clears optional identity attributes in \`auth.users.raw_user_meta_data\`, while retaining the private \`auth.users.email\` identity reservation;
- retains the stable Auth UUID and all trade, escrow, feedback, block, dispute, ledger and compliance history rather than deleting financial evidence.

Private compliance/financial linkage is deliberately retained: the KYC Backblaze object-key pointer and deposit-address references are not erased by this anonymisation migration. Their retention and eventual secure-purge policy must be decided with the applicable compliance/records-retention program; clearing these without evidence reconciliation could destroy required audit material.

The username-change guard has a narrowly conditioned exception: only the postgres-owned finalizer can change the username during \`DELETION_PENDING\` to \`DELETED\`, while it writes \`deletion_completed_at\` and the exact generated tombstone. Normal users remain subject to the existing one-time username-change limit.

### Production application and postflight

- Production ledger now contains \`20261220140237 / account_deletion_cleanup_leases\` and \`20261220161923 / account_deletion_public_anonymisation\`.
- \`claim_account_deletion_cleanup_batch(integer,integer)\` remains postgres-owned, \`SECURITY DEFINER\`, empty \`search_path\`, executable by \`service_role\` only.
- \`account_deletion_cleanup_queue\` remains postgres-owned, RLS enabled, browser roles cannot SELECT, and service-role SELECT/INSERT/UPDATE/DELETE are granted. All four lease/retry columns exist.
- Live \`finalize_due_account_deletions()\` is now postgres-owned, \`SECURITY DEFINER\`, empty \`search_path\`, and executable only by postgres. Its source contains the lease dependency marker, checks the lease claim RPC and clears the legacy ID-document-number and Auth metadata fields.
- \`check_username_change_limit()\` remains postgres-owned with empty \`search_path\`; the exact postgres-only deletion transition and deterministic tombstone checks are present. Existing username/public-profile projection triggers remain enabled.
- Live profile query after migration: **2 total profiles, 0 pending deletions, 0 deleted profiles**. No account profile was changed by migration application.
- The finalizer stores the avatar/photo URL snapshot in account_deletion_cleanup_queue before clearing profile fields. The separate /api/cron/process-account-deletion-cleanup worker claims rows using the lease RPC and deletes only validated, user-scoped B2 avatar object keys from that stored snapshot; it does not need the profile URLs after anonymization.
- Live queue postflight: **0 total items, 0 pending, 0 completed, 0 leased**. No cron job schedules finalize_due_account_deletions() or process-account-deletion-cleanup. The finalizer was not invoked. The later maintenance-scheduling migration remains pending and is not applied. This avoids activating irreversible anonymization or media cleanup while Vault configuration and operational retention procedures remain under owner review.

## KYC declarations and audit access

The candidate KYC UI no longer collects identity document numbers or residential addresses in the application form. Those details are entered in the hosted provider flow. Before initiating KYC, the authenticated user must attest that they are not a US resident and are not a PEP or close family member/known close associate of a PEP. These self-declarations are recorded as versioned, immutable rows tied to the authenticated Auth UUID; an administrator cannot submit them for another person.

The declarations do not replace identity verification, independent PEP/sanctions screening or transaction screening. If Didit is disabled or unconfigured, the declarations can still be recorded, but the API returns an unavailable response and creates no provider session.

The production migration \`20261220162003 / kyc_regulatory_declarations_and_access\` is applied. Its postflight confirms:

- \`kyc_regulatory_declarations\` is postgres-owned, RLS and FORCE RLS enabled, with anon/authenticated denied and service-role SELECT/INSERT only; the table currently has **0 rows**;
- UPDATE, DELETE and TRUNCATE are blocked by immutable triggers;
- browser roles have no SELECT on \`kyc_verifications\`; \`service_role\` has SELECT only (no direct INSERT/UPDATE/DELETE);
- KYC vendor/audit row access is limited by a single service-role SELECT policy.

Live catalog checks confirmed that \`initiate_didit_kyc_secure\`, \`apply_didit_webhook_state\` and both \`record_kyc_failure\` overloads are postgres-owned \`SECURITY DEFINER\` functions with empty search paths and service-role execute grants, so KYC writes continue through database-owned RPCs rather than direct table DML. Source review found the Didit webhook is the only runtime reader of \`kyc_verifications\`, and it uses the service-role client.

No live Didit session, paid verification, workflow publication or webhook activation was performed. Provider readiness remains fail-closed.

## Support-admin least privilege

The candidate support-admin surface is narrowed to:

1. a dedicated TOTP enrollment page for an explicitly granted support account;
2. that support account's own status and emergency-use count;
3. one emergency action: submit an audited user restriction with a fresh TOTP-backed, time-limited emergency session.

Support accounts no longer receive the broader admin dashboard counters, global admin search, platform settings, withdrawal controls, KYC retry grants, trade/chat/dispute recommendations, wallet/ledger or settlement routes. Superadmin remains responsible for support grants, global controls, dispute decisions and any settlement. Middleware, \`verifyServerAdmin\`, server layouts, route handlers and static source contracts all enforce the narrowed scope; hidden UI controls alone are not relied upon.

A separate support reauthentication path is now implemented at `/support-admin/reauth`. It verifies the authenticated user's enabled support grant and active account, rejects canonical full-admin identities, requires enrolled TOTP, applies the persistent 2FA rate limit, audits failed/rate-limited/successful attempts, and issues only the ordinary signed 2FA session. It does not create or extend an emergency session or consume an emergency use. The middleware permits only the exact reauthentication page/API through its scoped route gate; the page is no-indexed. Support restriction UI redirects an expired 2FA session to reauthentication and an expired/revoked emergency grant back to read-only support mode.

The reauthentication code is covered by five focused contract tests and included in the latest full production-hardening run (exit 0, 67.04 seconds), and the Next.js production build has compiled successfully. A real support-account browser test (TOTP enrollment → expiry → reauthentication → emergency restriction) has not been executed, so that operational end-to-end check remains pending.

## Verification and migration reconciliation

- Focused account-closure, KYC, maintenance and support-admin tests: **29/29 pass**.
- \`tests/support-admin-access-contract.test.ts\`: pass.
- \`node --check\` for both account-closure and KYC PG17 rehearsal files: pass.
- \`npm run typecheck\`: exit 0.
- \`git diff --check\`: pass.
- Hosted PostgreSQL 17 workflow run #82 on commit \`b03004dcf3a29ec0dc81ab6466bebbcb586f3ccc\`: full matrix **37/37 pass, 0 failures, 0 skips**; custody durable migration rehearsal 15/15 and Vault export-control rehearsal 1/1 also passed.
- Fresh production snapshot: **395 applied migration ledger records**; 692 local migration files. Rebuilt crosswalk: **352 exact version matches**, 36 timestamp/name aliases, 2 verified semantic-effect matches, 107 pre-bootstrap baselines, 4 zero-byte placeholders, **191 local-only migrations requiring classification**, 4 recovered production-only SQL sources that remain semantically unmapped and non-replayable, and 1 additional production-only unmapped record without source. A filename/normalized-name match is not semantic proof.
- Local PostgreSQL 17 rehearsals are intentionally skipped when running as Windows Administrator. Hosted Linux disposable PostgreSQL 17 is the authoritative rehearsal evidence.

## Production release boundary

The two new schema migrations are applied; this does not constitute commercial/mainnet readiness. No customer account, Auth identity, KYC record, trade, wallet or ledger row was changed by migration application. No account finalizer was executed or scheduled. No Vault secret, Render environment, deployment, financial setting, custody signing, deposit, withdrawal, sweep, broadcast or escrow release was changed or executed.

**Commercial/mainnet status remains NOT READY.** External custody signer/HSM/KMS peers and ceremony, production mTLS/address reconciliation/recovery, commercial KYT coverage/SLA, Didit compliance profile/data minimization/webhook, dedicated Support Admin reauthentication, full migration classification and verified operational/legal gates remain external blockers.
