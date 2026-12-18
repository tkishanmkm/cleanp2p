# WAYONES P2P and ledger release interlocks — 16 December 2026

Repository: tkishanmkm/cleanp2p  
Release branch: wayones/production-hardening-20261215

## Scope and finding

A focused server-side audit of financial RPC callers found additional ledger movement paths outside the daemon and chain-worker routes. These included P2P escrow reservation, participant escrow release/cancellation, administrator dispute settlement, internal wallet transfers, withdrawal approval, and the support-admin global withdrawal enable control.

All new interlocks use the source-controlled `isProductionFundsMovementReleased()` capability check. In production it remains false until both non-exportable custody signing and on-chain screening are implemented and independently released. Environment variables alone cannot override these source attestations.

## Changes applied

### P2P escrow reservation and settlement

Added a 423 fail-closed response (`PRODUCTION_P2P_SETTLEMENT_DISABLED`) before the financial RPC or helper operation in:

- `src/app/api/trades/route.ts`
- `src/app/api/trades/create/route.ts`
- `src/app/api/trades/initiate/route.ts`
- `src/app/api/p2p/orders/create/route.ts`
- `src/app/api/p2p/trades/[tradeId]/release/route.ts`
- `src/app/api/p2p/trade/release/route.ts`
- `src/app/api/p2p/trades/[tradeId]/cancel/route.ts`
- `src/app/api/p2p/trade/cancel/route.ts`
- `src/app/api/trades/[tradeId]/actions/route.ts` (both release and cancel branches)
- `src/lib/p2p/escrowService.ts` (legacy escrow lock helper)
- `src/lib/supabase/db.ts` (legacy `complete_trade` helper)

This covers direct calls to `initiate_trade_with_escrow`, `release_trade_escrow`, `cancel_p2p_trade`, `lock_p2p_escrow`, and `complete_trade` through the audited application entrypoints.

### Dispute settlement

- `src/lib/admin-dispute-settlement.ts` now checks the production funds interlock before the atomic admin dispute RPC.
- `src/app/api/admin/support-admins/dispute-recommendations/route.ts` now checks the interlock before split-dispute settlement. Recommendation review/approval without settlement remains available; an actual split settlement is blocked.

### Internal wallet transfers

- `src/app/api/wallet/transfer/route.ts` now refuses ledger transfer execution with 423 (`PRODUCTION_INTERNAL_TRANSFER_DISABLED`) before the privileged transfer client/RPC path.

### Withdrawal approvals and controls

- `src/app/api/admin/withdrawals/approve/route.ts` blocks approval before privileged DB access and before `approve_withdrawal`.
- `src/app/api/admin/withdrawals/review/route.ts` blocks only the `APPROVE` branch before `approve_withdrawal`. The `REJECT` branch remains available so administrators can safely unwind pending withdrawal reservations through the canonical refund RPC.
- `src/app/api/admin/support-admins/global-withdrawals/route.ts` now reports `fundsReleaseReady`, returns `canEnable=false` and an ineffective `withdrawalsEnabled=false` state until release, and refuses attempts to enable the global withdrawal control while the interlock is closed. Disabling remains available.

The legacy admin trade-intervention route was already returning 503 before its release/refund RPC and remains disabled. Manual admin balance adjustment was already disabled pending an atomic ledger implementation. Read-only wallet balance, history, and reconciliation APIs were not changed.

## Regression coverage

Extended `tests/p2p-expiry-and-legacy-financial-entrypoint-gates.test.mjs` to assert:

- all four trade-creation routes gate before escrow reservation RPCs;
- both direct release routes, both participant-cancel routes, and the combined trade action release/cancel branches gate before their settlement RPCs;
- legacy escrow lock/completion helpers and both administrator dispute settlement boundaries check the production capability;
- internal transfer checks the interlock before privileged client and `execute_internal_transfer`;
- withdrawal approval and the review `APPROVE` branch are gated while rejection/refund remains available;
- support-admin global withdrawal enable cannot override the source interlock and reports the blocked state.

Consolidated `bun run test:production-hardening`: **47 passed / 0 failed**:
- custody/Vault and worker configuration: 19/19
- AML copy and deposit confirmation/Cron: 11/11
- production funds-readiness contracts: 3/3
- financial ingress, P2P, ledger, withdrawal-approval and release-gate contracts: 14/14

## Build verification

- `bun run typecheck`: passed.
- `bun run build:worker`: passed (472.5 KB).
- `bun run build`: passed; Next.js compiled and generated all 33 static pages.
- Existing repository advisory lint warnings remain (object-injection and unsafe-regex heuristics, React hook dependency warnings, and raw-image optimization notices). They did not fail the build and are not represented as resolved.

These are local source, static regression, type-check and build results. They do not replace schema-matched PostgreSQL replay/concurrency testing, live wallet lifecycle checks, testnet transactions, or third-party custody and screening evidence.

## Operational safety

No production balances, wallet rows, withdrawal rows, dispute rows, migration state, Cron schedules, chain transactions, Render secret values, or production signing material were accessed or changed. No deploy or merge was triggered. The live Render service continues to run the old `main` commit until a future deployment; the new release interlocks in this branch are not live until approved and deployed.

Customer-funds launch remains blocked until non-exportable signing, on-chain risk screening, production KYC/webhook verification, canonical production wallet/network configuration, schema-equivalent financial integration tests, required Auth settings, and commercial operations readiness are all independently complete. Do not remove these release interlocks or enable customer-funds features to work around missing dependencies.


## Additional service-layer finding: admin balance adjustment

A follow-up review of the admin user-detail API found that `src/lib/admin-balance-adjustment.ts` could be enabled by its legacy environment toggle alone. The source-controlled production funds interlock is now checked at the beginning of this shared service, before identifier processing, privileged Supabase client creation, or `admin_adjust_wallet_asset_balance`. The legacy atomic-migration flag remains a second independent requirement. The regression suite now verifies that the source interlock precedes that environment flag, the privileged client, and the RPC.


## Browser regression rerun

- `bun run test:e2e`: **15 passed / 0 failed** in 3m 26s.
- Coverage included accessibility, public routes, login/signup forms, unauthenticated API denial, authenticated customer routes, non-admin access denial for privileged admin APIs, mobile/tablet/desktop layout, wallet/transfer/trade/ad UI behavior, RTL/LTR localization and legal-page responsiveness.
- Playwright used local mocked Supabase/API contracts. The local server logged expected unavailable-platform-control and missing service-role configuration warnings. This is not production Supabase connectivity or live financial workflow verification.


## Shared helper release-gate coverage

The service-layer sweep added two more independent checks:

- `src/lib/services/escrowService.ts` now requires the source-controlled funds release before authenticating/creating the privileged client or calling `initiate_trade_with_escrow`.
- `src/lib/hd-derivation-engine.ts` now makes `isDepositAddressProvisioningEnabled` require both the independent provisioning flag and the source-controlled production funds release. This protects the canonical atomic address/wallet provisioning function for all callers, including user, internal and queued provisioning routes, even if the environment flag is changed to true.

The admin user detail API at `src/app/api/admin/users/[userId]/route.ts` also blocks removal of an individual withdrawal lock before `admin_update_user_control`; administrators can still apply or retain the lock while global withdrawal capability is closed.

New regression assertions cover all three cases, including the ordering of checks before privileged client creation and financial RPC execution.


## Final administrator control-plane audit and validation — 16 December 2026

The administrator platform-settings service and direct HTTP route now independently prevent clearing `prevent_withdrawals` or `prevent_transfers` until the source-controlled production funds release is satisfied. The route returns HTTP 423 before creating the privileged database client or invoking the settings RPC. The settings read API reports both protections as effectively enabled and includes `funds_release_ready`, even if a legacy/stale database value is permissive. This prevents a misleading admin UI state; the financial service interlocks remain the actual movement protection.

The support-admin global-withdrawal switch, full-admin platform control API and shared settings service are thus all blocked from reopening financial operations while the production release capabilities remain false. Emergency activation and restrictions remain available.

The admin user-detail route also checks withdrawal-lock removal before privileged DB client creation; user restrictions can still be applied. The shared bulk ban/unban and restrict/unrestrict migrations were source-reviewed: they restore profile account status only and do not directly change wallet balances or bypass the withdrawal service gate.

Final consolidated validation after these changes:

- `bun run test:production-hardening`: **50 passed / 0 failed** (19 Vault/custody/worker config + 11 AML/confirmation + 3 release capability + 17 ingress/P2P/ledger/admin control contracts).
- `bun run typecheck`: passed.
- `bun run build:worker`: passed (472.5 KB).
- `bun run build`: passed; compiled, linted and generated all 33/33 static pages. Existing advisory object-injection, unsafe-regex, React hook dependency and image-optimization warnings remain; no warning was waived or represented as resolved.
- `bun run test:e2e`: 15/15 passed on the immediately preceding hardened state; local mocked Supabase/API coverage, not a live financial integration test.
- Localization/layout: 62/62 passed.

The final read-only source scan found no direct inserts, updates, upserts, or deletes against wallet/balance/transaction/deposit/withdrawal tables in the API/service layer. Remaining financial RPC call sites were classified as source-gated fund movements, default-off pending deposit registration, or state-only actions. No production DB operation or chain movement was performed.


## Repository-wide RPC caller inventory — additional entrypoints closed

The complete source inventory of critical deposit, provisioning, escrow, transfer, withdrawal and dispute RPCs identified two additional fund-movement entrypoints:

- `src/app/ad/actions.ts::createTradeOrderWithEscrow` called `initiate_trade_with_escrow` directly, bypassing the guarded HTTP routes and legacy escrow service. It now checks the source-controlled production funds release at the start of the server action, before creating either user or privileged Supabase clients.
- `src/app/api/admin/trades/[tradeId]/route.ts` supported moderator `intervene` actions that directly call `release_trade_escrow` or `cancel_p2p_trade`. The branch now returns HTTP 423 with `PRODUCTION_P2P_SETTLEMENT_DISABLED` before either settlement RPC. Moderator chat participation and messaging remain unchanged.

The dedicated Superadmin dispute resolver uses the already-guarded `resolveDisputeAtomically` service. Split dispute resolution independently checks the production release interlock. Alternate non-atomic admin dispute and legacy P2P dispute endpoints return 503 before any financial RPC.

The full caller inventory also confirmed the canonical pending-deposit RPC only has callers in the shared chain-ingestion job and the guarded webhook/internal registration routes; canonical wallet provisioning only calls `provision_user_wallets_atomic` through the guarded HD derivation service.

Regression coverage was extended for both additional entrypoints, including guard ordering before client creation and settlement RPC execution.


## Latest caller-inventory regression and build — 16 December 2026

- Critical source RPC caller inventory was repeated after adding the ad server action and admin trade intervention guards.
- `bun run test:production-hardening`: **51 passed / 0 failed**. The financial entrypoint suite is now 18/18, including direct ad server action trade creation and the admin moderator escrow release/refund branch.
- `bun run typecheck`: passed.
- `bun run build:worker`: passed (472.5 KB).
- `bun run build`: passed; Next.js optimized production compilation, lint/type checks and all 33/33 page generation succeeded.
- Existing advisory lint warnings remain; see the preceding validation record.
- Browser E2E is being rerun against this exact source state; the earlier 15/15 run predates the latest server action and admin route guards.


## Browser E2E on the final caller-inventory state

- `bun run test:e2e`: **15 passed / 0 failed** in 3m 16s on the source state containing the final ad server-action and admin moderator-intervention release gates.
- The run covered accessibility; public routes and login/signup; unauthenticated API denial; authenticated customer routes and responsive wallet/marketplace/settings layouts; non-admin admin-API denial; signup validation; wallet/transfer/trade UI; Arabic RTL, Spanish LTR and language persistence; legal responsive layout; and public smoke checks.
- The test runner logged the expected local service-role/platform-control unavailable warnings and Windows drive-root watcher errors. It ran against local mocked Supabase/API data and did not perform live settlement, on-chain transfers, or customer money operations.
