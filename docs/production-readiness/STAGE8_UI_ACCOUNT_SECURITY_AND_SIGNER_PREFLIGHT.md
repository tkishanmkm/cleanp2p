# WAYONES — Stage 8 UI, Account Security & Signer Preflight

**Date:** 2026-12-21  
**Working branch:** `wayones/ui-account-security-20261221`  
**Base commit:** `2dfeed9e121df28b56151495b049d716b7a1f277`

## 1. UI and Mobile Compatibility

- Buy/Sell switcher retains a two-column mobile layout with non-wrapping labels; responsive layout contract test passes.
- Trade history uses compact summary cards through tablet widths and the wide data table only at desktop breakpoints. Cards preserve trade ID, role, partner, amount, status, date and action.
- Public and private profile usernames use constrained, single-line truncation with a full-value title for accessibility/inspection.
- Shared buttons now provide a small motion-safe active press response while preserving focus-visible rings and reduced-motion behavior.
- Existing settings work was reviewed and retained: responsive avatar header/default-avatar label, one-change indicator, regional identity section, and account-closure flow.
- Public guides were expanded with practical before/during/after trade checklists. The guides contain no internal service names, credentials, endpoints or infrastructure configuration.

## 2. Administrator and Support-Admin Boundaries

- Admin login and challenge pages are now outside the protected administrator layout so the protected layout cannot intercept the login flow.
- The auth route-group layout sets no-index/no-follow metadata.
- Middleware continues to hide anonymous/unverified administrator paths with no-store 404 responses; an ordinary signed-in user does not receive the administrator route.
- Existing role checks and support-admin least-privilege boundaries were preserved. Support Admin remains limited to the audited restriction action and permitted support status flows; platform-wide controls and financial intervention remain Superadmin-only.

## 3. Restricted Accounts and Account Closure

- Banned-user balance display now reads the canonical `wallet_assets` projection instead of the legacy `wallets` table.
- The banned withdrawal screen offers only networks valid for the selected asset; Litecoin selects Litecoin Mainnet. Unsupported Solana selection was removed from this flow.
- Final withdrawal remains limited to the exact POST endpoint, requires an active banned account, retains the existing TOTP and canonical withdrawal controls, and rejects `DELETION_PENDING`/`DELETED` accounts.
- Account closure is available from settings and the restricted-account page. Middleware permits only the exact account-closure POST as a restricted-account exception; no general API access is granted.
- The closure handler checks current account state and rejects repeat requests. Existing active/open/disputed trade protections remain in place.
- The existing delayed anonymisation finalizer removes public personal identifiers while retaining trade, feedback, block, dispute and required financial history. Existing migration/rehearsal tests cover the retention boundary.

## 4. Custody Signer Preflight Hardening

- Remote signer transport configuration is now validated in the worker preflight before nonce/UTXO reservations: HTTPS only, no URL credentials or fragments, a non-empty bounded key ID, and at least 32 bytes of HMAC secret.
- The signing adapter repeats the same validation before signing. Existing immutable intent binding, durable operation reservation, policy attestation, replay checks and signed-envelope verification remain in place.
- New regression tests cover HTTP/malformed endpoints, weak HMAC secrets, valid non-production configuration and the immutable production release gate.
- The app adapter does not consume `CUSTODY_KMS_KEK_ID`; the KMS KEK identifier belongs to the remote signer service's own protected KMS configuration unless a future gateway contract explicitly requires otherwise.

## 5. KYT and Litecoin Decision — Free-Tier Constraint

- Current PublicAML documentation describes a free `/v2/enrich` API with no signup/API key requirement. Its published chain coverage lists BTC, ETH, BSC and TRON; Litecoin is not listed. The application composes participant enrichment with independently verified chain transaction evidence and fails closed on incomplete, missing, degraded or unsupported evidence.
- GetBlock Crypto AML documents Litecoin support, but its API checks consume a prepaid credit balance. It is therefore not selected under the strict free-tier-only constraint.
- MistTrack documents Litecoin coverage, but its API Developer Plan starts at $20/year; its free-light experience is not an equivalent free automated API plan.
- No free, independently verifiable Litecoin KYT API with production-grade transaction screening and a contractual service guarantee was identified in this review. Litecoin remains disabled for customer-fund movement. Do not enable LTC custody, deposits, withdrawals or P2P settlement until a suitable provider is verified.
- The optional PublicAML API key is not itself a blocker for the documented free endpoint; provider availability, coverage, chain-level evidence, response freshness and operational guarantees remain release considerations.

## 6. Verification Evidence

- Focused UI, KYC declaration, support-admin, account-anonymisation, restricted-account and administrator-route regression suites passed.
- `npm run typecheck` passed.
- `npm run test:production-hardening` passed before the final signer-preflight addition; the signer-preflight test passed independently after that addition. The full suite is to be rerun after the final code changes.
- No production Supabase migrations were applied, no Render deployment was triggered, no mainnet transaction was broadcast, no paid service/credit was purchased, and no credential values were read or printed.

## 7. Release Verdict

**NOT READY FOR LIVE CUSTOMER FUNDS.** The code-level safeguards and UI work are verified locally, but the source-controlled `nonExportableSigner` and `onchainScreening` capabilities remain false. A real non-exportable HSM/MPC signer, independently verified key ceremony/recovery, and suitable KYT coverage are not available within the current free-tier-only constraint. Production financial switches must remain closed.


## 8. Live Supabase and Migration Reconciliation Update (2026-12-21)

- Production project is ACTIVE_HEALTHY on PostgreSQL 17.6.1.166 with 402 recorded migrations through `20261221162457`.
- Seven production-applied migration sources missing from this source tree were recovered from the authorized production-hardening GitHub branch and restored at exact versions. The actor-FK index migration was verified by matching all three live index definitions, three FK definitions, postgres ownership and forced RLS against the local candidate; it is recorded as a semantic-effect match.
- The refreshed crosswalk now accounts for 398/402 production records: 359 exact-version, 36 timestamp/name aliases, 3 verified semantic-effect matches. Four production-only SQL archives remain semantically unmapped and prohibited from replay. 190 local-only migrations remain individually unclassified; 107 are pre-bootstrap baselines and four are zero-byte placeholders.
- Production advisor review: all 17 flagged SECURITY DEFINER functions have an empty search_path and no anon execution grant. Sampled high-impact user-facing functions were inspected for authenticated-actor binding; eight RLS-enabled/no-policy tables are intentionally service-only. Do not blindly revoke the RPC grants needed by the client contract.
- The Auth leaked-password-protection warning cannot be cleared on the free plan; enabling it requires a paid Supabase tier. The configured TOTP factor remains the only enabled MFA option under the no-paid-SMS constraint. These are documented platform limitations, not code changes made here.
- One unindexed FK on `kyc_session_initiation_reservations.actor_id` remains a low-risk performance follow-up; do not apply an index until migration reconciliation and rehearsal are complete. The staging project has only nine migrations and is not schema-equivalent.
- No production DDL, migration ledger, Auth setting, cron job, secret or deployment was changed.

## 9. Live provider and deployment audit (2026-12-22)

- The connected Render production web service is still on the `main` branch and the Free plan. This local branch has not been pushed or deployed.
- Render environment-key inventory confirms the existing document fingerprint secret and core KYC credentials are present by key name. It does not contain `DIDIT_WORKFLOW_SETTINGS_UUID` or `DIDIT_RESPONSE_MINIMIZATION_CONFIRMED`; the custody signer endpoint/HMAC/key ID/KMS KEK settings are also absent. `KYT_SCREENING_API_KEY` is absent. Values were never read.
- The current published identity workflow is pinned to version UUID `8b367c38-5d67-4839-9f54-b724bb45ec64`, costs USD 0.65 per session (below the USD 0.70 cap), and contains OCR, liveness, face match, AML and IP analysis. Its returned-data allowlist is null and AML ongoing monitoring is enabled. The new application preflight therefore rejects session creation; no identity session was created during this audit.
- The preflight requires an exact published-version pin, total and maximum price no higher than USD 0.70, white-label disabled, ongoing AML monitoring disabled, and a minimal feature-specific returned-data allowlist. A boolean deployment acknowledgement alone cannot bypass the live workflow inspection.
- Production Supabase reports 402 migrations through `20261221162457`; all seven December 20–21 migrations recovered in this local branch are already present in production.
- The production P2P release gate remains closed (`new_p2p_trades_enabled=false`, `p2p_advertisements_enabled=false`). The system settings also retain `prevent_new_trades=true` and `prevent_new_ads=true`. LTC remains disabled in the asset-network registry.
- The Supabase security advisor still reports 17 authenticated SECURITY DEFINER RPCs. A read-only review confirmed actor binding for user-facing calls (including admin identity, AAL2, trade participant, self-presence, own-device, own-appeal and own-block checks); these grants are required by the current client RPC contract and should not be revoked wholesale. Eight RLS-enabled/no-policy tables remain intentionally deny-all/service-only. The leaked-password warning remains intentionally unchanged under the existing account preference.
- PostgreSQL 17 disposable rehearsal tests were invoked but all 37 were skipped because the connected Windows account belongs to the local Administrators group; PostgreSQL refuses to run its server under that token. This is not counted as a passing rehearsal.


### 2026-12-22 KYT provider availability correction

PublicAML's current `/v2/enrich` API is free and keyless; `KYT_SCREENING_API_KEY` is optional and only raises the rate limit. Published coverage is BTC/ETH/BSC/TRON (Solana labels only), not LTC. Didit managed screening lists LTC at USD 0.15 per screening, but there is no free recurring coverage after the account credit. GraphSense is open-source LTC analytics but requires a large self-hosted Spark/Cassandra stack and manual TagPacks, not a free-tier KYT feed. No live provider test has been run and `onchainScreening` remains source-locked false.
