# Step 69 — Production migration semantic reconciliation (targeted high-risk pass)

Date: 2026-12-05
Target: production Supabase project eaiwgfxoiwxepinvcykg (paxonesflows)
Scope: read-only semantic checks against the 183 current-main migration versions absent from production history and the six out-of-tree production history records.

## Important scope boundary

This is a targeted high-risk pass, not a complete reconciliation of all 183 missing in-range versions. It traces the security/financial migrations most relevant to table DML, caller identity, withdrawal state/refund safety, pending deposits, admin actions, KYC, 2FA and worker leases, then checks the six out-of-tree production records against current database objects. The remaining migration backlog is still open.

No migration history, table, function, policy, index, setting, Vault value or Cron job was changed.

## High-risk contracts verified against production

### Client write controls and ad visibility

- public.transfers: anon and authenticated have SELECT only; direct client INSERT/UPDATE/DELETE/TRUNCATE is absent. service_role retains backend write access.
- public.ads and public.p2p_ads: browser roles have SELECT only at the table-grant layer. Current RLS policies expose active/non-deleted ads and owner-visible non-deleted rows. Ad creation is routed through the atomic buy/sell ad RPCs, not direct browser table INSERT.
- SECURITY DEFINER inventory scan: 291 public-schema SECURITY DEFINER functions. None are executable by PUBLIC or anon. All 291 have an explicit search_path setting. Ten are executable by authenticated; these are limited to user-facing ad creation, device-session management, trade initiation/dispute, presence/offline-attempt and admin-login verification surfaces.
- Eight SECURITY DEFINER functions still use a non-empty search path (public, pg_temp or pg_catalog, public, pg_temp); none of those eight is executable by anon, authenticated, or service_role. They are not reachable through the normal PostgREST role grants checked here. Continue retiring/reviewing these legacy definitions rather than assuming their bodies are current.
- The checked trade/admin RPC definitions do not reference raw_user_meta_data for admin authorization. verify_admin_login binds authenticated requests to auth.uid() and reserves arbitrary target-user lookup for service-role context.

### Withdrawal worker, payout and refund contracts

- The current worker source calls claim_pending_withdrawals(p_limit, p_worker_id). Production has this overload, grants execution only to service_role, and its database body uses the worker ID, row locking and FOR UPDATE SKIP LOCKED. The obsolete one-argument claim_pending_withdrawals(integer) overload is not executable by service_role or client roles.
- The older standalone withdrawal_worker_leases table and acquire/renew/release withdrawal_worker_lease functions are absent. This is superseded in the active source by per-withdrawal worker ownership/lease claims, not an unexplained runtime dependency: processAllPendingWithdrawals explicitly avoids a process-wide advisory lease and uses the per-withdrawal claim RPC.
- The older six-argument process_failed_withdrawal overload required by historical source migrations is absent. A five-argument legacy overload remains but is not executable by PUBLIC, anon, authenticated or service_role. This does not appear to be the active refund path: current src/jobs/withdrawalWorker.ts calls the service-role-only process_failed_withdrawal_with_dispatch_lease for pre-broadcast failure and process_failed_withdrawal_with_confirmation_lease for confirmed receipt/revert outcomes. Both lease-aware database functions exist, are SECURITY DEFINER with empty search_path, check their worker ownership token, lock rows and are service-role-only.
- The old admin_reject_withdrawal RPC is absent. Current src/app/api/admin/withdrawals/review/route.ts invokes reject_withdrawal_pending_approval; this RPC exists, is service-role-only, checks active-admin identity, locks the relevant rows and writes the admin audit record. This is the active replacement contract.
- onchain_withdrawals and its paired withdrawal mirror accept the AMBIGUOUS_BROADCAST state. Confirmation scheduling has the next_confirmation_check_at column and two live indexes: idx_onchain_withdrawals_confirmation_due and idx_onchain_withdrawals_confirmation_lease_due.
- A separate partial unique index uq_system_alerts_active_dedupe_key exists on active, unresolved system alerts.

### Deposit ingestion and confirmation

- register_pending_deposit exists, is SECURITY DEFINER, and is executable only by service_role. Its live function body requires scanner registration with zero confirmations; ingress itself cannot credit balances.
- claim_pending_deposit_confirmations and release_pending_deposit_confirmation_claim exist and are service-role-only. The claim uses owner token/lease fields and FOR UPDATE SKIP LOCKED.
- process_deposit_atomic_with_lease exists with the full deposit identity, block hash and lease-token arguments; it is service-role-only and uses the lease owner. The current app's confirmation worker uses this lease-aware credit path.
- The legacy direct process_deposit_atomic overload is not directly executable by PUBLIC, anon, authenticated or service_role in the inspected ACL. Do not re-grant it as a shortcut.
- This verifies the core current production confirmation/credit contracts, not the new Step 65/66 HTTP signature validator or health RPC. Those two migrations and the confirmation Cron job remain unapplied/absent.

### Admin and P2P governance

- admin_update_user_status_secure and admin_update_user_control exist with service-role-only execution, empty search_path, actor-bound arguments and admin audit writes. The current user API route invokes these contracts.
- admin_update_user_role exists with service-role-only execution, active-admin identity checks and audit writes.
- Current admin_resolve_trade_dispute_atomic, support recommendation review and split-settlement RPCs exist with service-role-only execution, empty search_path, row locking and audit writes. Superadmin recommendation-review/split RPCs include the active-superadmin check.
- The current review route uses reject_withdrawal_pending_approval; legacy withdrawal approval/rejection RPC names are not treated as required just because an old migration file still mentions them.

### KYC and 2FA

- Didit webhook event claim, finish and apply RPCs exist. They are service-role-only, SECURITY DEFINER with empty search_path; the kyc_webhook_events table contains event identity, payload digest, lease token/expiry and processed state.
- initiate_didit_kyc_secure is present and service-role-only. The current KYC initiation route uses this secure entry point rather than the legacy initiate_didit_kyc.
- User and admin 2FA rate-limit tables exist. Service-role-only check/reset functions exist for both.
- User/admin 2FA enable/disable/recovery functions and the audited user recovery-code consumption RPC exist; they are service-role-only with empty search_path. User recovery codes include used_at and invalidated_at fields.

### Sweep recovery and indexes

- claim_next_sweep_reconciliation exists, is service-role-only, uses a worker ID lease and FOR UPDATE SKIP LOCKED.
- The current five-argument reserve_utxos_for_sweep overload takes a worker ID and is service-role-only with empty search_path. The legacy four-argument overload is not executable by service_role or client roles.
- A full scan of production public-schema foreign keys found 121 foreign keys and zero without a supporting index.

## Six out-of-tree production migration records

| Production-only migration record | Live semantic evidence | Assessment |
|---|---|---|
| 20261202171253 wayones_wallet_readonly_reconciliation_every_five_minutes | wayones-wallet-readonly-reconciliation is active on */5 * * * * | Reflected in Cron |
| 20261203034937 harden_device_session_rpc_search_path | enforce_and_list_device_sessions and revoke_device_session use empty search_path and role-appropriate grants | Reflected in function catalog |
| 20261203035224 add_production_foreign_key_indexes | 121/121 public foreign keys have supporting indexes | Reflected in index catalog |
| 20261203070832 restore_atomic_admin_dispute_settlement | admin_resolve_trade_dispute_atomic is present, service-role-only, actor-bound, row-locking and writes audit records | Reflected in RPC catalog |
| 20261203074809 separate_wallet_probe_config_from_readiness | Current custody readiness reports missing secret names and endpoint-presence booleans rather than returning decrypted provider endpoints | Reflected in readiness definition |
| 20261203115634 report_utxo_withdrawal_release_gate_accurately | Current readiness checks platform_settings.utxo_withdrawals_enabled; the live interlock is false | Reflected; UTXO payout release remains blocked |

## Remaining migration-history work

- Production history still contains 325 versions; 319 match current-main exact versions and six records are out-of-tree.
- Of the 292 current-main versions absent from production history, 107 predate the first recorded production version (potential older baseline/compacted history, not yet proven); 183 are within the production recorded timestamp span; and two are newer than production head (the Step 65/66 migrations).
- Within the 183 in-range missing versions, 46 have same-name production history entries at alternate versions and 137 have no same-name entry. The targeted semantic checks above show that several missing historical contracts have newer, live equivalents. They do not establish semantic coverage for all 183.
- The full schema-to-source reconciliation remains open: map the remaining 137 no-name entries and 46 alternate-version entries to live definitions/constraints/policies and identify genuinely missing behavior. Do not run migration repair or db push until this mapping and a schema-faithful migration replay are complete.
- Production custody readiness still requires the financial Cron routes; the confirmation worker schedule is absent. The UTXO withdrawal release interlock is off. Keep deposit credits, sweep broadcasting and withdrawals disabled until their separate launch gates pass.

## Changes and verification

- Read-only GitHub source inspection of high-risk missing migration files and current worker/API call sites.
- Read-only production catalog inspection of function signatures/definitions, SECURITY DEFINER flags, search_path settings, execute ACLs, RLS policies, table grants, constraints, columns, indexes, Cron job metadata and table presence.
- No customer rows, wallet balances, transaction records, decrypted Vault secrets or key material were queried.
- No migrations, migration repair, db push, reset, DDL, DML, policy/grant changes, Cron modifications, worker invocations or deployments were performed.
- Production and staging remain unchanged. This report is a targeted semantic audit, not a full production-readiness certification.
