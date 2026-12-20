# Account closure, KYC access, and support-admin scope hardening

**Date:** 2026-12-20
**Status:** Candidate branch only; production migrations in this note have not been applied.

## Account closure and anonymisation

The existing account closure path retains its 20-day grace period and media-cleanup lease workflow. The candidate anonymisation migration upgrades the postgres-owned finalizer and username trigger so a completed closure:

- changes the public username to a deterministic, non-identifying "deleted" plus MD5-derived tombstone;
- clears profile full/legal/display names, username-linked public identity, avatar/photo URLs, date of birth, email copy, country, residential address, visibility settings and the legacy identity-document-number field;
- clears optional identity attributes in auth.users raw_user_meta_data, while retaining the private auth.users.email identity reservation;
- retains the stable Auth UUID and all trade, escrow, feedback, block, dispute, ledger and compliance history rather than deleting financial evidence.

Private compliance/financial linkage is deliberately retained: the KYC Backblaze object-key pointer and deposit-address references are not erased by this anonymisation migration. Their retention and eventual secure-purge policy must be decided with the applicable compliance/records-retention program; clearing these without evidence reconciliation could destroy required audit material.

The username-change guard has a narrowly conditioned exception: only a postgres-owned finalizer can change the username during DELETION_PENDING to DELETED, while it writes deletion_completed_at and the exact generated tombstone. Normal users remain subject to the existing one-time username-change limit.

### Live prerequisites checked read-only

- Production migration ledger contains 20261220140237 / account_deletion_cleanup_leases.
- claim_account_deletion_cleanup_batch(integer,integer) is postgres-owned, SECURITY DEFINER, empty search_path, executable by service_role only.
- account_deletion_cleanup_queue is postgres-owned, RLS enabled, browser roles cannot SELECT, and service-role SELECT/INSERT/UPDATE/DELETE are granted. All four lease/retry columns exist.
- The current live finalize_due_account_deletions() is postgres-owned, SECURITY DEFINER, empty search_path, and executable only by postgres. It is still the older implementation and does not yet contain the new lease/anonymisation source markers. The candidate migration therefore validates its existing catalog security and separately validates the installed lease RPC/queue ACLs before replacing it; it does not assume the old source already contains the code being installed.
- The later pending maintenance-scheduling migration also redefines this finalizer. Its candidate function body is kept exactly equal to the anonymisation migration's finalizer, and a static regression test prevents future migration-order overwrite.

The finalizer still returns a blocked result until the expected non-empty Vault secrets are configured. No cleanup cron was enabled, and account-closure execution was not triggered.

## KYC declarations and audit access

The candidate KYC UI no longer collects identity document numbers or residential addresses in the application form. Those details are entered in the hosted provider flow. Before initiating KYC, the authenticated user must attest that they are not a US resident and are not a PEP or close family member/known close associate of a PEP. These self-declarations are recorded as versioned, immutable rows tied to the authenticated Auth UUID; an administrator cannot submit them for another person.

The declarations do not replace identity verification, independent PEP/sanctions screening or transaction screening. If Didit is disabled or unconfigured, the declarations can still be recorded, but the API returns an unavailable response and creates no provider session.

The candidate migration removes browser access to kyc_verifications and removes direct service-role table writes, leaving service-role SELECT for the webhook lookup. Live catalog checks confirmed that initiate_didit_kyc_secure, apply_didit_webhook_state and both record_kyc_failure overloads are postgres-owned SECURITY DEFINER functions with empty search paths and service-role execute grants, so KYC writes continue through database-owned RPCs rather than direct table DML.

No live Didit session, paid verification, workflow publication or webhook activation was performed. Provider readiness remains fail-closed.

## Support-admin least privilege

The candidate support-admin surface is narrowed to:

1. a dedicated TOTP enrollment page for an explicitly granted support account;
2. that support account's own status and emergency-use count;
3. one emergency action: submit an audited user restriction with a fresh TOTP-backed, time-limited emergency session.

Support accounts no longer receive the broader admin dashboard counters, global admin search, platform settings, withdrawal controls, KYC retry grants, trade/chat/dispute recommendations, wallet/ledger or settlement routes. Superadmin remains responsible for support grants, global controls, dispute decisions and any settlement. Middleware, verifyServerAdmin, server layouts, route handlers and static source contracts all enforce the narrowed scope; hidden UI controls alone are not relied upon.

A support-account reauthentication edge case remains open: a support operator whose signed two-factor session expires after enrollment may be sent to the full-admin challenge path, which does not accept a support grant. A dedicated support reauthentication path is still required before claiming the entire support login lifecycle is complete.

## Verification record

- Focused account-closure, KYC, maintenance and support-admin tests: **29/29 pass**.
- tests/support-admin-access-contract.test.ts: pass.
- node --check for both account-closure and KYC PG17 rehearsal files: pass.
- npm run typecheck: exit 0.
- git diff --check: pass.
- Migration prefix check: **692/692 unique valid prefixes**.
- Local PostgreSQL 17 rehearsals are intentionally skipped when running as Windows Administrator. The workflow requires a standard non-admin Windows identity or hosted Linux disposable PostgreSQL 17. Hosted PG17 verification for this candidate is pending; no SQL migration is considered rehearsal-passed until that run completes.

## Production release boundary

This is a source/PR hardening change only. The new account anonymisation and KYC declaration migrations have not been applied to production. No production data, customer account, Auth identity, KYC record, trade, wallet, ledger, Vault secret, cron job, Render environment or funds-moving setting was changed. No signer, deposit, withdrawal, sweep, broadcast or escrow release was executed.

**Commercial/mainnet status remains NOT READY.** External custody signer/HSM/KMS, production KYT coverage and SLA, Didit compliance profile/webhook/data-minimisation, migration rollout/backup/restore, operations and legal gates remain external blockers.
