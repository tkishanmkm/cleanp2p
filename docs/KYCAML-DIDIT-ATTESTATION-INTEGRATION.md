# WAYONES → KYCAML pseudonymous KYC attestation

Status: feature branch implementation; opt-in and not production-enabled.

## Flow

1. Didit sends its signed webhook to `/api/webhooks/didit`.
2. WAYONES verifies the raw-body HMAC, timestamp, current session binding, event idempotency and Didit decision modules using the existing webhook logic.
3. The existing Supabase RPC atomically persists the WAYONES KYC profile, verification record and event ledger.
4. Only after that local transaction succeeds, the webhook may send a separate KYCAML attestation when `WAYONES_ENABLE_KYCAML_SYNC=true`.
5. KYCAML verifies the `WAYONES Production` API client and the dedicated `kyc:attest` scope, HMACs the external user reference using a key held in Supabase Vault, and stores only:
   - HMAC user-reference pseudonym;
   - provider code `DIDIT`;
   - `verified` / `not_verified` state;
   - SHA-256 hash of the provider session identifier;
   - SHA-256 digest of the signed source event;
   - attestation timestamp and a 30-day verification TTL.

No name, DOB, PAN, document number, address, ID image, selfie, video or raw Didit payload is sent to KYCAML.

## Configuration

Set these only as server-side Render environment variables after reviewing the data-sharing purpose and applicable privacy notice/DPA:

- `WAYONES_ENABLE_KYCAML_SYNC=true`
- `KYCAML_API_URL=https://<project>.supabase.co/functions/v1/kycaml-api`
- `KYCAML_API_KEY=<the existing server-only WAYONES Production API key with kyc:attest scope>`

Do not set either credential under `NEXT_PUBLIC_*`. Do not paste the API key into source control, logs or chat. The repository example keeps the switch false and values blank.

## Failure handling

The request is HTTPS-only, bounded to five seconds and sent with `cache: no-store`. When the feature is enabled, an unavailable or rejected KYCAML attestation returns a webhook error. If the Didit delivery is retried, the duplicate-event path re-reads the current profile and retries the idempotent KYCAML assertion. With the feature disabled, the existing Didit webhook is unchanged.

The assertion expires after 30 days and is revoked by a later `not_verified` assertion. The AML transaction monitor uses it to avoid falsely treating a verified WAYONES user as missing KYC. It does not mark any transaction as cleared.

## Critical boundaries

- No wallet transfer, deposit, withdrawal, settlement, sweep, broadcast or financial RPC was changed by this branch.
- A KYC assertion is not AML clearance, Travel Rule completion, sanctions screening or transaction authorization.
- The KYCAML AML ingest endpoint still responds with `release_authorized: false`; this integration must never be interpreted as permission to release funds.
- Keep the existing Didit KYC checks enabled. This branch is not a replacement for Didit or the missing OCR/biometric/PEP/adverse-media engines.
- Before enabling, update the applicable privacy notice and complete legal/data-protection review for this server-to-server status sync.
- Run the manual quality/security workflow on this branch before any pull request review. Do not merge or deploy financial changes without isolated staging and explicit owner approval.
