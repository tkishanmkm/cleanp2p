# WAYONES production migration drift and rollout review

Review date: 2026-12-17
Repository: `tkishanmkm/cleanp2p`
Local migration directory: `supabase/migrations`
Production Supabase project: `eaiwgfxoiwxepinvcykg`
Production PostgreSQL: `17.6.1.166`

## Executive summary

A read-only comparison of migration version sets found:

| Measure | Count |
|---|---:|
| Local timestamped SQL migration files | 641 |
| Production migration history rows | 339 |
| Local versions absent from production | 302 |
| Production versions absent from local | 0 |

The production migration history currently ends at `20261217080216`. Local-only migrations are distributed across August (4), September (67), October (107), November (112) and December (12) 2026.

This is a large history/schema drift. **Do not apply all 302 missing migrations in one operation.** The old migrations include initial schema/bootstrap and numerous later revisions which may have been applied by a prior baseline/squash/manual rollout or superseded by later migrations. First reconcile the actual live schema and functions against the local migration intent. Do not blindly mark migrations applied either.

## Local-only December migrations

The following 12 local migration versions are not present in production history:

| Version | File | Main area |
|---|---|---|
| 20261216090000 | trade_chat_server_side_security_guards | DB-side chat sender, participant, content and attachment controls |
| 20261216091000 | atomic_user_block_operation | Atomic user block/unblock and profile mirror synchronization |
| 20261216092000 | feedback_ledger_private_reads | Private feedback/ledger access policies |
| 20261216100000 | create_asset_networks_canonical_registry | Canonical asset/network registry and seeds |
| 20261216101000 | archive_legacy_orphaned_deposit_addresses | Service-only quarantine archive and reactivation prevention |
| 20261216102000 | distributed_api_rate_limiting | PostgreSQL-backed shared rate-limit buckets and service-only RPC |
| 20261216103000 | harden_expire_p2p_trade_admin_identity | P2P expiry/admin identity hardening |
| 20261217090000 | p2p_three_active_trade_cap_and_capacity_ads | Active-trade/ad capacity constraints |
| 20261217091000 | p2p_reliability_strikes_cancellations_reputation_appeals | Reliability and cancellation/reputation controls |
| 20261217092000 | p2p_ad_spam_guard_and_fraud_evidence_registry | Ad-spam and fraud evidence controls |
| 20261217100000 | kyc_identity_fingerprint_minimisation | KYC personal-data minimisation and webhook persistence |
| 20261217130000 | publicaml_kyt_audit_and_deposit_credit_gate | KYT audit schema and DB-enforced deposit-credit gate |

## Important dependency and data-effect findings

### 1. Canonical asset registry â€” 20261216100000

- Creates `public.asset_networks`, which is currently absent in production.
- Inserts canonical assets and network pairs, and on conflict updates network metadata including min deposit, min withdrawal, fee, confirmations, token contract and gas asset.
- New seed rows set deposits and withdrawals disabled (`is_deposit_enabled=false`, `is_withdrawal_enabled=false`) while the registry row itself is enabled.
- On conflict, the upsert updates metadata but does not overwrite the current deposit/withdrawal enable booleans.
- Review the actual current `assets` and network configuration against the seeded values before rollout; do not infer that the seed values are commercial pricing approval.

### 2. Legacy address quarantine â€” 20261216101000

- Creates service-role-only archive and late-deposit triage tables.
- Copies inactive rows which are orphaned, have no xpub fingerprint, or no active Auth/profile binding; it does not delete the source address rows.
- Adds a trigger to prevent an archived address from being reactivated, reassigned or altered.
- Current production read-only counts show exactly four `deposit_addresses` rows; all four are inactive and `orphaned` (one each BTC, ETH, LTC and TRC20 USDT). No addresses or user identifiers were selected.
- Before applying, compare the exact eligibility predicate and ensure archive row count equals expected count; validate `legacy_user_id`, uniqueness and FK assumptions without exposing PII. After applying, verify source rows remain inactive and the archive counts match. Do not use these four addresses as live deposit instructions.

### 3. Distributed rate limiting â€” 20261216102000

- Creates `api_rate_limit_buckets` with a bounded expiry index.
- Grants table access only to service_role and exposes a SECURITY DEFINER RPC that itself verifies service_role.
- This migration must be applied before deploying code that requires the shared DB rate-limit RPC. Otherwise production routes may fail closed or return service errors.

### 4. KYC fingerprint minimisation â€” 20261217100000

- Performs a direct data update: `UPDATE public.profiles SET id_document_number = NULL WHERE id_document_number IS NOT NULL`.
- Replaces the Didit webhook state RPC, stores keyed HMAC document fingerprints in `kyc_identity_fingerprints`, strips the fingerprint from `kyc_verifications.vendor_data`, and prevents delayed events downgrading already-approved KYC.
- Production currently has the `kyc_identity_fingerprints`, `kyc_verifications` and `kyc_webhook_events` tables. Read-only counts: 2 profiles, 0 profiles with a raw document number, 0 KYC verification rows and 0 webhook event rows.
- The current raw-document update would affect zero profile rows given the current count, but it is irreversible for any populated environment. Confirm the fingerprint HMAC secret, table grants, RPC signature compatibility, restore point and privacy retention policy before migration. Do not log or export identity data.

### 5. KYT deposit-credit gate â€” 20261217130000

- Depends on `public.asset_networks` and the `public.assets` registry from the earlier registry migration.
- Disables LTC in both asset and network registries because the current PublicAML coverage does not support LTC.
- Creates the private `onchain_kyt_screenings` table and an RLS-protected service-only audit surface.
- Installs a database trigger that requires a recent matching PublicAML approval and transaction-level decision before an on-chain deposit can transition to confirmed/credited. It correlates exact transaction, block, address, asset, amount and output identity; UTXO sender sets are treated separately.
- Production currently lacks `onchain_kyt_screenings`. Before applying, prove the provider's commercial authorization, coverage, quota and live transaction decision contract. PublicAML test fixtures are not commercial provider acceptance.
- Keep `onchainScreening=false` and deposit credit disabled until a real provider is provisioned and verified.

## Static migration scan â€” heuristic only

A local lexical scan of the 302 unapplied files produced these overlapping tags (one migration can have several tags):

- 223 mention SECURITY DEFINER.
- 203 mention GRANT or REVOKE.
- 194 mention function create/replace/drop.
- 157 mention Auth identity context.
- 127 mention schema operations.
- 77 mention RLS/policy operations.
- 59 mention index operations.
- 43 mention trigger operations.
- 210 mention data statements.
- 122 mention a literal DROP or TRUNCATE token.
- 17 had none of the above tags.

These are **keyword counts, not risk classifications**. The DROP/TRUNCATE tag is over-inclusive because it also matches DROP TRIGGER and DROP POLICY, which do not necessarily remove customer data. It must not be read as 122 destructive table/data migrations. The generated machine-readable inventory is in `local-audit-logs/migration-drift-302.csv`.

## Required rollout sequence

1. Export/read-only inventory of the actual production schema, RLS, grants, functions, triggers, constraints, extensions, indexes and current data dependencies.
2. Reconcile the 302 local-only versions against the actual schema. Identify baseline migrations, already-present objects, superseded changes, forward-only changes and genuinely missing objects.
3. Build a schema-faithful disposable PostgreSQL 17/Supabase database from the production baseline (not the incompatible staging project's nine-migration baseline).
4. Replay the exact approved migration sequence, with special scrutiny of DML/data updates, RLS/grant changes, privileged functions, address quarantine and KYC document minimisation.
5. Run the complete PostgreSQL 17 rehearsal and financial integration suites against that disposable environment; include backup/restore and rollback/recovery drills.
6. Take a verified production backup and complete a restore drill before any live DDL. The production project was previously observed on the Free tier, so verify current backup/PITR entitlement rather than assuming it exists.
7. Apply a reviewed forward-only sequence in a controlled maintenance window, checking each migration and its postconditions before proceeding.
8. Only then deploy the matching application code. Keep financial controls closed; the signer vendor, commercial KYT, Didit, chain quorum and operational gates remain independent prerequisites.

## Explicit non-actions

No production migration was applied. No staging migration was applied. No database backup was created or restore was attempted by this review. No financial flags, cron jobs, webhook settings or secrets were modified. No customer-fund operations were performed.

Release remains: **TECHNICALLY VERIFIED PRODUCTION CANDIDATE â€” EXTERNAL RELEASE CONDITIONS REMAIN**. Not approved for commercial customer-fund handling.
