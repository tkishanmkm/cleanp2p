# Financial write-policy migration reconciliation

- **Audit date:** 2026-12-19
- **Repository:** `tkishanmkm/cleanp2p`
- **Branch:** `wayones/full-app-production-closure-20261219`
- **Production Supabase project:** `eaiwgfxoiwxepinvcykg`
- **Non-production rehearsal project:** `tazvjyrdondcrdrkggqe`
- **Scope:** read-only policy, privilege, trigger, and constraint inspection; narrow forward migration and bounded PostgreSQL 17.11 privilege rehearsal. No production changes.

## Decision

Do **not** apply the historical migration `20261018110000_restrict_public_financial_write_policies.sql` as a whole.

Its transfer-table effects are largely already present under different policy names, but it would create a new direct authenticated INSERT path into `p2p_ads` with only `user_id = auth.uid()` as the RLS check. The current production schema has no corresponding authenticated INSERT privilege or policy. Existing P2P-ad triggers cover important abuse and publication gates, but do not provide comprehensive row-field validation for all ad drafts. In particular, the spam/limit trigger returns immediately when the new ad is inactive, and the table has only two CHECK constraints (ad type and pause reason). No direct authenticated ad creation path should be opened by replaying this historical migration.

A separate safe least-privilege correction was added to remove unnecessary browser table-maintenance and anonymous transfer-read privileges while preserving the current read/write design.

## Current production catalog state (read-only)

### `public.ads` and `public.p2p_ads`

Both tables have RLS enabled. Anonymous and authenticated roles currently have SELECT and PostgreSQL 17 `MAINTAIN` table privileges; neither has INSERT, UPDATE, or DELETE. Service role retains full table privileges.

The only active RLS policies are public/anonymous and authenticated SELECT policies for active, non-deleted ads. There is no authenticated INSERT policy in production.

The following P2P-ad triggers are present:
- `trg_enforce_p2p_ad_spam_and_pair_limits`: checks advertiser profile existence, active P2P restrictions, active-trade limits, minimum 30-day advertiser reputation, total active ads, same-pair active-ad limits, and duplicate active ads. It returns immediately for inactive/draft ads.
- `trg_guard_supported_p2p_ad_payment_methods`: enforces the supported payment-method allowlist.
- `p2p_ads_require_sell_inventory_reservation`: requires a matching positive inventory reservation for SELL ads.
- `trg_wayones_production_p2p_ad_release_gate`: calls the independent database production release gate when an ad is active/published.

The independent release gate requires the P2P advertisement capability to be enabled, `prevent_new_ads = false`, emergency and maintenance mode disabled, and the global kill switch off. Current production controls do not satisfy these conditions, so active ad publication is currently blocked.

The two CHECK constraints found on `p2p_ads` are:
- `ad_type` must be BUY or SELL.
- `pause_reason` must be in the enumerated reason list.

The inspected trigger chain does not establish comprehensive validation for inactive draft rows (for example, positive price and valid minimum/maximum limits), nor did it include a KYC-completion guard. Enabling authenticated direct INSERT with only an owner-ID check would therefore introduce a weaker write interface than a trusted ad-creation RPC/server path. Keep authenticated ad INSERT disabled until such a path performs complete server-side schema, price/amount, identity/KYC, ownership, spam, trade-capacity, payment-method, inventory and release-gate validation.

### `public.transfers`

Current table privileges and policies:
- `authenticated`: SELECT only, with participant-only policy requiring `auth.uid() = sender_id OR auth.uid() = recipient_id).
- `service_role`: full table privileges and a FOR ALL policy with true USING/WITH CHECK.
- `anon`: SELECT table privilege, but no anonymous row policy.

There is no authenticated INSERT/UPDATE/DELETE privilege or policy. The current service-role policy is named `Service role can insert transfers` but is actually FOR ALL to `service_role`, so it already has the effect of a backend-management policy. The current participant-read policy is also semantically the same as the intended read policy in the historical migration, despite a different name.

The only remaining transfer privilege gap observed is an unnecessary anonymous SELECT table grant (with no matching RLS read policy) and PostgreSQL 17 `MAINTAIN` privileges on all three target tables for browser roles.

## Safe forward correction

Added:

`supabase/migrations/20261219202000_revoke_browser_maintain_financial_tables.sql`

It does only the following:
- Revokes PostgreSQL 17 `MAINTAIN` on `ads`, `p2p_ads`, and `transfers` from `PUBLIC`, `anon`, and `authenticated`.
- Revokes SELECT on `transfers` from `PUBLIC` and `anon`.
- Does not revoke public ad SELECT, authenticated participant transfer SELECT, or service-role transfer writes.
- Does not grant direct INSERT/UPDATE/DELETE privileges on any table.

### PostgreSQL 17.11 rehearsal

The exact privilege statements were tested in a single explicit transaction against temporary tables carrying the same relevant privilege shape.

Assertions passed:
- Anonymous and authenticated SELECT on the two public ad tables remained available.
- Anonymous SELECT on transfers was removed.
- Authenticated participant SELECT on transfers remained available.
- Service-role SELECT, INSERT and MAINTAIN on transfers remained available.
- `MAINTAIN` was removed from anon and authenticated on all three tables.

The transaction was rolled back. This tests PostgreSQL privilege semantics only; it is not a production-schema integration test.

## Historical migration statement classifications

| Statement group | Production state | Action |
|---|---|---|
| Revoke anonymous write privileges on ads/p2p_ads | Already absent | Do not replay |
| Grant authenticated INSERT on ads | No INSERT policy exists; unnecessary privilege | Reject this statement |
| Grant authenticated INSERT and owner-only INSERT policy on p2p_ads | Currently absent; opens a direct draft insert path without comprehensive validation | Reject pending dedicated secure ad-create path |
| Remove authenticated direct transfer writes | Already absent | Semantically satisfied |
| Restrict transfer writes to service role | Already present by current ACL and policy | Semantically satisfied |
| Authenticated participant transfer reads | Already present | Semantically satisfied |
| Revoke anonymous transfer SELECT | Not yet satisfied at ACL layer (RLS currently has no anon policy) | Included in narrow correction |
| Revoke browser MAINTAIN | Not included in historical file and currently granted | Included in narrow correction |

## Production deployment status

No production grants, RLS policies, triggers, constraints, migration records, settings, or secrets were changed.

The historical `20261018110000` migration must remain excluded from bulk replay. The new `20261219202000` migration is source-only and has passed a bounded privilege rehearsal; it must still pass the full migration-history reconciliation and reviewed forward-only deployment route before production application.

**Classification: historical financial-write migration = mixed/unsafe to replay; narrow privilege correction = bounded rehearsal PASS; production deployment BLOCKED; mainnet NOT READY.** Keep ad creation, transfers, deposits, withdrawals and other financial release controls closed until the full release gate passes.
