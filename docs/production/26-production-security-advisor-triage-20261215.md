# WAYONES production security-advisor triage and follow-on hardening

**Date:** 15 December 2026

**Repository:** `tkishanmkm/cleanp2p` (WAYONES)

**Production project:** `eaiwgfxoiwxepinvcykg` (`paxonesflows`)

## Production changes applied and verified

Five narrow, forward-only Supabase migrations were applied after fresh catalog preflight and local PostgreSQL 17 rehearsal:

| Version | Migration | Production postflight |
|---|---|---|
| `20261215064453` | `enable_rls_on_internal_worker_tables` | 5/5 internal worker tables have RLS and restrictive deny-all policies; worker RPC access retained |
| `20261215070417` | `explicit_deny_policies_for_private_service_tables` | 24/24 already-private service tables now have restrictive deny-all policies; grants unchanged |
| `20261215071752` | `harden_legacy_postgres_only_secdef_search_paths` | 8/8 legacy postgres-only SECURITY DEFINER functions now use `search_path=pg_catalog`; body, owner and ACL unchanged |
| `20261215073413` | `harden_withdrawal_admin_review_paired_identity_totals` | Both withdrawal admin-review RPCs validate paired destination/identity/reserved-fee/total/broadcast invariants; service-only ACL preserved |
| `20261215080607` | `harden_trade_admin_identity_and_account_hold` | P2P maintenance bypass uses canonical active-admin identity; caller/counterparty hold and status guards added; grants unchanged |

For the eight function search-path changes, the migration checked the exact production function signatures, source MD5 fingerprints, previous search-path values, postgres ownership, SECURITY DEFINER status, and the postgres-only EXECUTE ACL before changing anything. Postflight verified unchanged body fingerprints, postgres ownership, SECURITY DEFINER, exact postgres-only ACL and no anon/authenticated/service_role/PUBLIC EXECUTE.

The five migrations did not provision wallets, create deposits, mutate balances, create/approve withdrawals, broadcast transactions, alter financial controls, rotate credentials, or change cron schedules.

## Supabase advisor results after hardening

The current security advisor still returns three issue categories; all ten authenticated SECURITY DEFINER functions have now been reviewed individually:

1. **Insufficient MFA options** — Supabase reports only one MFA factor/method enabled. The existing application supports TOTP/2FA. Additional provider-specific MFA should not be turned on without a compatible enrollment and recovery flow.
2. **Leaked password protection disabled** — Supabase Auth reports compromised-password screening is off. This is a plan-level feature in the current project setup; do not imply it is enabled. It remains an Auth configuration requirement.
3. **Ten authenticated SECURITY DEFINER RPCs** — the advisor reports these because authenticated users can execute them. Read-only inspection of current function definitions and ACLs confirmed the calls are intentionally authenticated user operations and are not executable by anon or PUBLIC:
   - `create_buy_ad_atomic`
   - `create_sell_ad_atomic`
   - `enforce_and_list_device_sessions`
   - `initiate_trade_with_escrow`
   - `is_admin`
   - `raise_trade_dispute`
   - `record_ad_offline_open_attempt`
   - `revoke_device_session`
   - `set_my_presence`
   - `verify_admin_login`

   These functions bind sensitive actions to the authenticated caller through `auth.uid()` / `auth.role()`, account ownership, participant or active-admin checks. Blanket revocation would break legitimate ad, trade, dispute, session, presence and admin-verification flows. They were retained; each should remain covered by regression tests and independent code review.

The previous advisor category for RLS-enabled tables with no policies no longer appears in the current issue list after the 24 restrictive deny-all policies were installed.

## Rehearsal and verification evidence

- Internal worker RLS migration: disposable PostgreSQL 17 rehearsal **1/1 passed**; static contracts **2/2 passed**.
- Private service table deny-all migration: disposable PostgreSQL 17 rehearsal **1/1 passed**; static contracts **2/2 passed**.
- Legacy SECURITY DEFINER search-path migration: disposable PostgreSQL 17 rehearsal using the exact captured production function definitions **1/1 passed**; static contracts **2/2 passed**.
- Rehearsals verified rollback/isolated application, RLS and restrictive policies, role access denial, service-role bypass only with existing grants, function body fingerprints, ownership, ACLs and retained advisory-lock helper operation.
- Temporary scheduled tasks, ProgramData files and recursive NETWORK SERVICE worktree ACL grants were removed after each rehearsal.
- Trade admin-identity/hold rehearsal: 1/1 passed; static trade authorization contracts: 3/3 passed. Latest full Node/Bun/build results are in report 23 and the autonomous progress log.

## Production launch blockers remain

This security work does not certify commercial/live-funds readiness. The separate blockers remain:

- No production wallet fixtures, no active owned user deposit-address registry rows, and no hot-wallet configuration.
- The production global kill switch remains active; withdrawals and UTXO withdrawals remain disabled.
- Deposit-confirmation dispatch remains inactive.
- Signing key custody is not independently isolated by a proven non-exportable HSM/KMS/MPC architecture with ceremony, recovery and rotation evidence.
- No complete database-backed end-to-end proof of deposit credit, withdrawal reservation/approval/broadcast/confirmation/refund, internal transfer, escrow/dispute settlement, chain sweeps, gas funding, nonce recovery and ledger reconciliation.
- The correct Didit KYC + AML workflow is still a draft; application domain, application-scoped API key, webhook destination/signing secret and sandbox delivery verification remain pending. Didit initiation remains disabled by default.
- Production migration history comparison is 628 source files versus 338 production records. All 338 production versions/names exist in source, but 290 source-only historical/interleaved migrations require manual classification. Staging is not schema-matched. Do not bulk-replay this set.

## Decision

**Five production database security hardenings are applied and postflight verified. WAYONES is still NOT certified for commercial customer funds.** No public release or deployment has been performed from this isolated release branch.


## Withdrawal administrator paired-record hardening also applied

The separate migration `20261215073413_harden_withdrawal_admin_review_paired_identity_totals` is now applied. It places the shared destination/identity/reserved-fee/total/broadcast-state guard in both service-only administrator review RPCs. The guard has an isolated PG17 rehearsal and production catalog postflight. It does not enable withdrawals. See `27-withdrawal-admin-review-paired-identity-hardening-20261215.md`.


## Fifth production migration — P2P active admin / account hold

`20261215080607_harden_trade_admin_identity_and_account_hold` now routes maintenance-mode P2P admin bypass through the canonical active-admin helper and rejects held or non-active caller/counterparty profiles. Exact-source PG17 rehearsal passed and production function postflight preserved owner/security/ACL. Details: `docs/production/28-trade-admin-identity-account-hold-hardening-20261215.md`.

The latest production ledger has 338 entries through `20261215080607`; 628 source migration files and 290 historical source-only entries remain. Do not bulk-replay.


## Final source review of all ten authenticated SECURITY DEFINER RPCs

The nine remaining functions were re-read from the current production catalog after the P2P trade hardening. All nine remain postgres-owned SECURITY DEFINER with empty search_path, authenticated EXECUTE, and no anon/PUBLIC EXECUTE. Their exact source MD5 fingerprints and ACLs are captured in `docs/production/nine-authenticated-rpc-live-snapshot-20261215.json` and pinned by `tests/authenticated-security-definer-remaining-rpc-authorization.test.mjs` (5/5 passed).

The review confirmed the ad create, device-session, dispute, offline-ad attempt, presence, admin-helper and admin-login RPCs are appropriately caller-bound or service-only. No further permission change was justified; the generic Supabase advisor finding remains because authenticated EXECUTE is intentional. Trade initiation was the one concrete gap; it was fixed separately in migration `20261215080607`. Full findings are in `docs/production/29-authenticated-rpc-review-remaining-nine-20261215.md`.
