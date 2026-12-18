# WAYONES authenticated SECURITY DEFINER RPC review — remaining nine

**Date:** 15 December 2026

**Production project:** `eaiwgfxoiwxepinvcykg`

**Source snapshot:** `docs/production/nine-authenticated-rpc-live-snapshot-20261215.json`

## Executive result

The ten authenticated `SECURITY DEFINER` RPCs flagged by the Supabase advisor were individually reviewed. The trade initiation RPC had a concrete maintenance-mode admin-bypass inconsistency and missing participant hold/status checks; those were fixed by applied migration `20261215080607_harden_trade_admin_identity_and_account_hold`.

The remaining nine RPCs were re-read directly from the current production `pg_proc` catalog, including exact source fingerprints, function ownership/security settings and ACLs. **No additional privilege escalation or cross-user authorization defect was found in this review.** No further grant or function change was made.

## Current catalog invariants

All nine functions meet these common conditions:

- Owner: `postgres`.
- `SECURITY DEFINER`: enabled.
- `search_path`: empty (`search_path=""`).
- Authenticated role: EXECUTE enabled.
- Anon role: EXECUTE denied.
- PUBLIC: EXECUTE denied.
- Exact source MD5 fingerprints and ACLs are pinned in the live snapshot.

The service-role EXECUTE boundary is intentionally narrower. Only `is_admin()`, `raise_trade_dispute(...)`, `record_ad_offline_open_attempt(...)` and `verify_admin_login(...)` also permit `service_role`. The remaining five are authenticated-only beyond the postgres owner.

## Function-by-function review

| RPC | Identity / authorization guard reviewed | Assessment |
|---|---|---|
| `create_buy_ad_atomic` | Requires `auth.role()='authenticated'`, `auth.uid()`, first-login readiness and a locked caller profile. Rejects inactive status/account_status, banned, restricted, suspended, on-hold, emergency-frozen and minor-restricted profiles. Serializes active-ad limit checks. | Retained; authenticated self-only |
| `create_sell_ad_atomic` | Same caller/profile guards as BUY. Also checks KYC tier, inventory arithmetic and wallet availability, then locks/reserves inventory and records its audit/ledger effects atomically. | Retained; authenticated self-only |
| `enforce_and_list_device_sessions` | Uses `auth.uid()` and the JWT session_id; confirms that session belongs to the caller and is not expired. Prunes only that user’s expired/excess sessions and caps active sessions at three. | Retained; authenticated self-only |
| `is_admin` | Returns true for trusted `service_role`, otherwise delegates to `is_active_admin_identity(auth.uid())`. | Retained; canonical admin helper |
| `raise_trade_dispute` | Prevents authenticated `p_user_id` spoofing; authorizes only buyer, seller or canonical active admin; locks the trade; rejects terminal states and requires locked/paid escrow; checks open-dispute cardinality and idempotent state. The alternate supplied-user path is service-role only. | Retained; participant/admin-bound |
| `record_ad_offline_open_attempt` | Requires `auth.uid()`, first-login readiness and an active, unrestricted, unheld, unfrozen profile. Existing idempotency replay requires the caller to be the buyer or seller. Locks the selected ad and serializes its offline-attempt counter. | Retained; authenticated self-bound |
| `revoke_device_session` | Uses `auth.uid()`; requires a JWT session ID; prevents revoking the current session; DELETE is constrained by both requested session ID and caller user ID. | Retained; authenticated self-only |
| `set_my_presence` | Requires authenticated role and non-null `auth.uid()`; validates the requested presence value; updates only the caller’s profile and fails if it is missing. | Retained; authenticated self-only |
| `verify_admin_login` | Authenticated callers must supply no identity other than `auth.uid()`. Checks ban/suspend/restrict/hold/freeze/minor-restriction and active profile status, then delegates to `is_active_admin_identity`. Its alternate target-user path is service-role only. | Retained; canonical admin identity |

## Regression evidence added

New test file: `tests/authenticated-security-definer-remaining-rpc-authorization.test.mjs`.

The tests pin the nine live source fingerprints and exact ACLs, and assert the identity/participant/session/profile restrictions described above.

- Static authorization contracts: **5/5 passed**.
- The test uses the captured production source and ACL snapshot as its evidence input; it does not write to Supabase or call financial RPCs.

## Advisor interpretation

The Supabase advisor will continue to show the generic warning that authenticated users can execute these functions because authenticated EXECUTE is part of the intended application design. Revoking those grants or switching the functions to invoker would break legitimate ad, session, dispute, presence and admin verification operations. The warning is therefore documented rather than hidden; source-bound authorization and exact ACLs are regression-pinned.

**Decision:** no further production permission changes are justified by this review. Keep the current narrow grants and continue to test them. This does not replace the outstanding live-funds readiness gates.
