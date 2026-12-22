# WAYONES production-build readiness addendum — 2026-12-15

## Scope and classification

**Source build target: Didit-only KYC integration. This does not certify WAYONES for live customer funds or launch.**

WAYONES uses Didit as its only KYC provider. There is no self-hosted KYCAML engine in the active application source. Do not add or configure a second KYC provider.

This document supersedes the earlier 2026-12-15 addendum's self-hosted KYCAML discussion. It does not supersede separate wallet custody, database, financial integration, monitoring or compliance release gates.

## Exact source and worktrees

- Repository: tkishanmkm/cleanp2p (WAYONES only).
- Source base: 445458fd1e053df2b6eb1213ad93d636576ac539.
- Worktree: C:\Users\theki\wayones-release-audit-20261215.
- Branch: wayones/production-hardening-20261215.
- Original C:\Users\theki\cleanp2p-wayones-work remains untouched at detached 24fecb43317c5b4f331649bc61e7caf8463a08ec with 148 pre-existing modified/untracked entries. It is 358 commits behind deployed origin/main; do not reset or merge it without reconciliation.
- Render wayones auto-deploys from GitHub main. This branch is local only and has not been pushed or deployed.
- No production/staging SQL, Supabase Vault values, Render settings, wallet flags, Cron jobs or funds were changed.

## Didit-only source implementation

1. Added a server-only configuration module. It validates the Didit API base URL, API key shape, stable application/workflow UUIDs, webhook signing secret, optional distinct previous secret, HTTPS callback origin and environment. Readiness returns only configured booleans and missing/invalid variable names; it never returns credential values or creates a verification session.
2. Restored and hardened hosted session initiation. Configuration is checked before database/provider side effects. The route authenticates the user or an explicitly authorized full admin, accepts only the user reference from the browser, sends workflow_id and vendor_data to the Didit V3 session endpoint, bounds and validates the response, allows only the trusted Didit hosted verification URL, and registers the session through the secure database RPC.
3. Document and biometric capture stay in Didit's hosted flow. WAYONES initiation no longer accepts browser-supplied document numbers, addresses, images or OCR content and does not copy those fields into B2 at session start.
4. Restored and hardened the signed V3 webhook. It verifies raw-body/canonical V2 and supported V1 HMAC signatures, timestamp freshness, constant-time comparison and event idempotency. It binds the outer envelope's application_id, workflow_id, environment, session_id and vendor_data to the configured app, selected workflow and registered WAYONES user. State updates use the atomic database RPC.
5. Added feature-level approval checks. A top-level Approved is not sufficient. All configured KYC+AML report arrays must be present and approved: id_verifications, liveness_checks, face_matches, aml_screenings and ip_analyses. Missing/incomplete results remain In Review and do not set verified flags. A business session cannot approve a personal WAYONES account.
6. Retained valid date-of-birth checks, server-side 18+ enforcement and duplicate-identity checks after Didit approval validation.
7. KYC status sync is read-only and uses the allowlisted Didit V3 decision endpoint, bounded streaming response parsing, redirect blocking and a timeout. It cannot mutate KYC or verified flags; the signed webhook is authoritative.
8. Support Admin retry grants still require signed emergency-session authorization and verified 2FA. They now require valid Didit configuration before any retry/audit mutation.
9. Restored legacy API aliases so previous routes delegate to the same canonical Didit initiation and signed webhook handlers.
10. Updated the KYC UI, identity page and callback for Didit's hosted flow. Verified display requires approved KYC status and both verified profile flags. Removed the claim that KYC approval automatically grants unlimited trading or withdrawals.
11. Localized Didit-only KYC notices in all 11 supported languages.
12. Removed the unused KYCAML client adapter and its test script from the active source tree.

## Connected Didit account findings

The connected Didit workspace was inspected without reading API key or signing-secret values and without creating a verification session.

- Application: My Application.
- Application ID: 81119e4a-6634-4ad9-af2e-02cda01559aa.
- Candidate workflow: KYC + AML, stable workflow ID 237880ce-0fd1-4313-8d1c-0e5fb6e499fa, draft version 1. It includes ID verification/OCR, liveness, face match, AML and IP analysis. An age restriction was configured on the draft: minimum 18, action DECLINE.
- The candidate KYC + AML workflow is not published. New sessions cannot use it until it is published in Didit.
- Existing published Compliance workflow (stable ID deed9061-5893-4ca3-8851-c7d0d20643f4, version 2) includes OCR, face match and IP analysis only. It lacks liveness and AML; it must not be silently substituted for the KYC + AML workflow.
- Didit application's allowed_domains list is currently empty. Add wayones.onrender.com if enabling the application's HTTP callback allowlist.
- Existing webhook destination e5a14143-43b7-4fda-a5b5-18a03d95f605 points to the old Paxones host/opaque path, not WAYONES. It subscribes to status.updated and data.updated. No successful delivery was reported. It has not been modified.
- Proposed WAYONES webhook destination: https://wayones.onrender.com/api/webhooks/didit. Update the destination in the Didit console and copy its signing secret into the server environment. No webhook update was performed in this pass.
- The connected Didit workspace reported $0.00 available balance and no monthly free credit for this organization. Its API-key metadata list is empty; create an application-scoped server key only when configuring environment. No session was created and no completed check was run.

Didit's V3 documentation states that session creation itself is not a billed line; completed checks can be billed, while sandbox testing is free. Do not confuse successful session creation with a free completed live verification.

Official technical references:
- https://didit.me/blog/create-didit-verification-session/
- https://didit.me/blog/parse-didit-verification-results/
- https://docs.didit.me/

## Didit environment handoff

The .env.example file documents these names with secret values blank:

- WAYONES_DISABLE_DIDIT_KYC=true (emergency stop; keep true until every setting and console prerequisite has been verified)
- DIDIT_ENVIRONMENT=live
- DIDIT_API_URL=https://verification.didit.me/v3
- DIDIT_API_KEY (server-side key for this exact application; grant read:sessions for the status decision read)
- DIDIT_APPLICATION_ID=81119e4a-6634-4ad9-af2e-02cda01559aa
- DIDIT_WORKFLOW_ID=237880ce-0fd1-4313-8d1c-0e5fb6e499fa (only after publishing this KYC + AML workflow)
- DIDIT_WEBHOOK_SECRET (signing secret from the WAYONES webhook destination)
- DIDIT_WEBHOOK_PREVIOUS_SECRET (optional, distinct prior secret during controlled rotation only)
- NEXT_PUBLIC_SITE_URL=https://wayones.onrender.com

Generated browser callback:
https://wayones.onrender.com/dashboard/kyc/callback

The callback is a browser redirect, not the webhook. Didit must separately deliver signed events to /api/webhooks/didit.

No secret values or wallet private keys are stored in this repository or included here. Configure secrets directly in Render. Keep WAYONES_DISABLE_DIDIT_KYC=true during setup. Disable it only after workflow publication, API credentials, application domain, webhook destination and readiness checks are verified.

## Focused verification currently passing

- Didit config/initiation/decision contracts: 22/22 PASS.
- Didit webhook security/persistence/hardening contracts: 15/15 PASS.
- KYC/provider/Support retry contracts: 21/21 PASS.
- i18n/language-switch/priority coverage: 34/34 PASS.
- i18n template/corrupt-locale/button/presence tests: 18/18 PASS.
- UI layout contract: 8/8 PASS.
- Legacy presence contract: 2/2 PASS.

Latest TypeScript, lint, worker build, Next.js production build and migration filename checks are recorded in the progress entry after the complete final build pass.

Financial integration tests still require a disposable schema-matched database. Never point them at production.

## Separate financial/custody release gates

The earlier read-only production audit remains applicable:

- Production Supabase ref eaiwgfxoiwxepinvcykg had zero wallets, zero owned deposit-address rows, zero onchain deposit/withdrawal rows, zero ledger entries and zero hot-wallet configuration. Four deposit_addresses rows were orphaned.
- withdrawals_enabled=false, global_kill_switch_active=true and utxo_withdrawals_enabled=false were not changed.
- Production migration ledger had 333 unique recorded versions through 20261211171845 versus 624 SQL migration files in source. Reconcile exact versions and dependencies; do not blindly replay.
- Sweeper and withdrawal Cron dispatch jobs were active; confirmation dispatch was inactive. No Cron jobs were modified.
- Current signing material is retrieved into ordinary application/worker runtime processes. Independently assured non-exportable HSM/KMS/MPC custody, key ceremony, rotation/recovery and isolated signing remain required before customer funds.
- Financial DB integration, all-asset testnet lifecycle, backup restore, monitoring/incident response and independent security/custody review remain outstanding.

## Final classification

**Didit-only source integration: implemented in the isolated branch; production build verification is the next code gate.**

**Live Didit setup: pending** publication of the KYC + AML workflow, allowed-domain configuration, webhook destination change and Render environment configuration.

**Real-money launch: not ready.** Separate wallet custody, financial database, testnet and operational release gates remain. No deposits, withdrawals, signing, sweeps or broadcasts should be enabled until independently completed.
