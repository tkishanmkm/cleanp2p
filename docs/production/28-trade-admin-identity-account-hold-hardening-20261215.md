# WAYONES trade admin-identity and participant account-hold hardening

**Date:** 15 December 2026

**Production project:** `eaiwgfxoiwxepinvcykg`

**Applied migration:** `20261215080607_harden_trade_admin_identity_and_account_hold`

## Findings

A read-only review of the ten authenticated `SECURITY DEFINER` RPCs identified two related weaknesses in `public.initiate_trade_with_escrow(text,numeric,numeric,text,numeric,text,text,text,uuid)`:

1. The maintenance-mode exception used a direct profile-flag query (`role='admin'`, `is_admin`, `is_admin_account`) instead of the canonical `public.is_active_admin_identity(uuid)` helper. That shortcut did not apply the helper's complete active-account/hold restrictions.
2. The final eligibility checks for both trade participants checked ban/restriction/suspension/minor restriction and `account_status`, but omitted `profiles.is_on_hold` and the enum `profiles.status`.

## Applied mitigation

The forward-only migration uses exact production-source and ACL preflight checks, then makes three text-bounded changes to the one audited function body:

- Replaces the maintenance bypass's legacy profile-flag predicate with `public.is_active_admin_identity(v_effective_caller)`.
- Adds `COALESCE(p.is_on_hold,FALSE)` and an active `profiles.status::text` check to the caller eligibility predicate.
- Adds the same hold/status checks to the counterparty eligibility predicate.

The canonical helper's source fingerprint, postgres ownership, SECURITY DEFINER setting, empty search_path and postgres-only EXECUTE ACL are pinned in preflight. The main RPC's original source fingerprint, postgres ownership, SECURITY DEFINER, empty search_path and exact postgres/authenticated/service_role ACL are also pinned. No execution grants were widened or revoked.

## Verification

- Original production function fingerprint: `4932a86e9dc0c93d82c379f5a908ea60`.
- Canonical helper fingerprint: `40dab5cb3fd4dc34a42cafee593580b5`.
- Disposable PostgreSQL 17 rehearsal with the exact captured production function and helper definitions: **1/1 passed**.
- Rehearsal verified the exact forward patch, retained ACL/owner/security settings, active administrator accepted by the canonical helper, held administrator rejected, active participants accepted and held caller/counterparty rejected.
- Static source contracts: **3/3 passed**.
- Production postflight verified both hold/status markers, the canonical helper call and removal of the old maintenance predicate; exactly two caller/counterparty hold checks and two active-status checks; unchanged main RPC ACL/security attributes; helper still postgres-only.
- Production recorded migration version `20261215080607`.

## Financial and operational boundary

This migration only changes the authorization/eligibility guard on new P2P trade initiation. It did not create or modify trades, escrow rows, wallet balances, ledger entries, deposits, withdrawals, private keys, workers or cron jobs.

Latest read-only check still confirmed:

- `withdrawals_enabled=false`
- `global_kill_switch_active=true`
- `utxo_withdrawals_enabled=false`

**Decision:** the trade authorization gap is fixed and postflight verified. This does not certify all P2P settlement paths or commercial live-funds readiness.
