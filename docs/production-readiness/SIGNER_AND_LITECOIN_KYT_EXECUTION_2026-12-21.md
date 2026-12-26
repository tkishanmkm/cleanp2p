# Custodial Signer and Litecoin KYT Execution Record â€” 2026-12-21

> **Current follow-up:** the signer, policy-attestor and durable lifecycle implementation has since been integrated into the active production-hardening branch. This report records the earlier review-only GraphSense and reference-gateway stage. See [SIGNER_KYT_INTEGRATION_GATE_2026-12-21.md](./SIGNER_KYT_INTEGRATION_GATE_2026-12-21.md) for updated code, test results and remaining owner-side blockers. Mainnet remains **NOT APPROVED**.

## Release decision

**Custodial signer: NOT production provisioned.**
**On-chain KYT: NOT production provisioned.**
**Financial release gates remain disabled.**

The code work below reduces unsafe ambiguity and prepares integration boundaries. It does not constitute a live HSM/MPC service, provider-backed KYT coverage, mainnet signing authorization, or a production deployment. No customer funds may be released based on this report.

The authoritative source controls remain:
- \`PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner = false\`
- \`PRODUCTION_FUNDS_CAPABILITIES.onchainScreening = false\`

Do not change either gate until every owner-pending requirement in this document has been independently evidenced and approved.

## 1. Custodial signer

### Repository hardening completed in this work

- The in-process \`CustodySignerGatewayService\` reference/test gateway now refuses every production request with HTTP 503 and the static reason \`CUSTODY_GATEWAY_REFERENCE_IMPLEMENTATION_NOT_FOR_PRODUCTION\`. This remains true even when a fake/test provider uses a production-sounding provider name.
- The gateway resolves a completed idempotency key before rejecting the already-consumed request ID. Identical retries can therefore return the exact already-signed envelope; digest conflicts remain rejected.
- The in-memory reference gateway now caps request, operation and idempotency replay records at 10,000 and fails closed at capacity. Its audit log is bounded at 5,000 events.
- Adversarial coverage verifies the production hard stop and the idempotent retry path alongside HMAC authentication, timestamps, key ID allow-listing, operation replay, destination/amount/network/fee/nonce validation, PSBT checks, EVM calldata and TRON signature checks.

### What this does not provide

- There is still no production signer implementation that talks to a provisioned HSM or independently operated threshold-MPC cluster.
- \`RemoteKmsSignerAdapter\` is a worker-side client. It is not a KMS/HSM implementation and does not attest that a remote service actually holds a non-exportable key.
- \`CustodySignerGatewayService\` is a reference/test harness, not an internet-facing signer server. It uses process memory for replay state and has no durable atomic replay/idempotency database, independent policy co-signer, mTLS termination or operator control plane.
- \`UnconfiguredExternalKmsEnvelopeProvider\` explicitly throws. An environment variable containing a key identifier is not a connection to a KMS and does not establish hardware protection.
- The existing local threshold-MPC implementation is a proof of concept, not an independently hosted, fault-isolated, production MPC network.

### Owner-pending signer work

1. Select and provision a real HSM/KMS-backed signing service or independently hosted threshold-MPC service. The provider must support the target networks and the required exportability/attestation guarantees. This cannot be supplied by a PowerShell HMAC secret.
2. Complete the vendor-specific signer adapter and verify its cryptographic attestation and public-key/address derivation for every supported chain. Do not insert private keys or mnemonics in application environment variables.
3. Operate the signer in an isolated service boundary with mutual TLS, strict network allow-listing, independent policy verification and a least-privilege service identity.
4. Provision durable, atomic signer replay/idempotency state with uniqueness constraints and tamper-evident audit retention. Verify restart, failover, concurrent duplicate, timeout-after-sign, and ambiguous-broadcast cases.
5. Generate a distinct 256-bit HMAC secret for each environment, store it only in the worker and signer secret stores, configure the key ID, and rotate it using a documented procedure. Never send the secret through chat, source control, logs or issue comments.
6. Provision the signer-side KEK in the selected KMS/HSM, prove that key wrapping/unwrapping is performed by that provider, and test key rotation and recovery.
7. Reconcile all existing hot-wallet addresses, UTXOs, native/token balances, derivation paths and outstanding operations. Perform key generation/backup/recovery ceremonies with dual control and independent witnesses.
8. Run testnet and then controlled mainnet signing/broadcast/reconciliation drills without customer funds; obtain independent custody/security review before considering the release flag.

## 2. KYT and Litecoin

### Existing provider position

The current PublicAML integration provides address/graph enrichment on its documented supported chains. Its transaction-enrichment endpoint is deprecated and the current production policy refuses to treat deprecated transaction evidence as an automatic clean approval. The current PublicAML coverage contract does not include Litecoin; Litecoin therefore remains fail-closed unless an alternative path is configured and tested.

### Open-source Litecoin evidence path implemented

A new adapter, \`src/lib/compliance/graphsense-litecoin-kyt.ts\`, integrates with the maintained GraphSense REST API contract:

- Fetches Litecoin transaction details with UTXO inputs and outputs included.
- Checks the returned transaction hash and block height against the caller-supplied verified transaction.
- Extracts every participant address from the transaction and screens the address-tag pages for each participant.
- Uses GraphSense attribution concepts, tag type, confidence and HTTPS source provenance; plain-HTTP or missing source metadata cannot trigger a high-severity block. Mention-only tags are not treated as actor attribution.
- Enforces page, tag, concurrency and request time limits; propagates HTTP 429 Retry-After; rejects incomplete or mismatched transaction/tag evidence.
- A sufficiently confident severe-risk attribution produces a blocked/rejected result. Other risk indications produce manual review.
- An empty tag result is **never** interpreted as clean. This provider path never returns APPROVED; no-risk results remain REVIEW.

The Litecoin route is integrated into \`screenOnchainOperation\`, and the GraphSense endpoint is included in the KYT cache identity so configuration changes cannot reuse a prior provider's cached result.

### Why GraphSense is not a complete production KYT provider

GraphSense is an open-source blockchain analytics and attribution platform. Its maintained self-hosted REST service documents Cassandra blockchain data stores and a PostgreSQL TagStore. Public TagPacks are sourced attribution datasets; they are not a complete, continuously guaranteed sanctions/illicit-address universe, and a missing label is not a negative sanctions match.

Accordingly, this adapter is a conservative open-source **risk-evidence and manual-review path**, not a substitute for a provider that warrants full sanctions coverage, transaction-level risk scoring, service levels, coverage monitoring, update frequency and contractual permission for custodial exchange screening. It does not unblock Litecoin deposits, sweeps or withdrawals.

### Owner-pending KYT work

1. Provision a GraphSense service, or another maintained deployment, with a synchronized Litecoin node/index, Cassandra raw/transformed datasets, PostgreSQL TagStore, authenticated REST access, monitoring, backup and security patching. The existing Render Free service is not an appropriate home for this multi-component indexer.
2. Decide whether the organization will operate GraphSense as supplemental manual-review intelligence only. If so, document its public TagPack sources, update process, coverage boundaries and analyst escalation.
3. For automatic clearance, provision an authoritative KYT source that explicitly supports Litecoin and covers wallet/address risk, transaction risk, sanctions and exposure. Obtain evidence of current coverage and service availability. No free open-source project found in this review provides a turnkey, complete and contractually assured KYT verdict for Litecoin.
4. Add authoritative sanctions-list matching and ongoing list refresh, data provenance, false-positive handling, case management, audit retention and compliance sign-off. Public attribution tags alone are insufficient.
5. Test real known-positive, known-negative, untagged, multi-input, nonstandard-script, reorg, unavailable-provider and rate-limit scenarios using independently curated Litecoin test cases.
6. Only after the provider and controls are verified, arrange production secret provisioning and migration application through the established release process. Keep the on-chain screening gate off until then.

## 3. Environment variables to provision only after the services exist

| Variable | Purpose | Owner action |
|---|---|---|
| \`KYT_GRAPHSENSE_API_URL\` | Base URL of the secured GraphSense REST service | Set only after service is deployed and TLS/auth are verified |
| \`KYT_GRAPHSENSE_API_KEY\` | GraphSense REST API key accepted in the Authorization header | Create/rotate in the GraphSense deployment; store in secret manager |
| \`CUSTODY_SIGNER_ENDPOINT\` | HTTPS URL of the actual isolated signer service | Set after a real signer has been independently tested |
| \`CUSTODY_SIGNER_HMAC_SECRET\` | Shared worker-to-signer HMAC secret (minimum 256-bit random) | Generate locally; store in both secret stores; never disclose |
| \`CUSTODY_SIGNER_KEY_ID\` | Public key/key-version identifier authorized by signer | Set after key ceremony and allow-list verification |
| \`CUSTODY_KMS_KEK_ID\` | Identifier for the actual KMS/HSM key-encryption key | Set only after vendor key creation and wrap/unwrap tests |

Environment values are configuration, not evidence. An endpoint and secret being present does not prove that the provider is genuine, secure, or available.

## 4. Release checklist

| Gate | Status after this code work |
|---|---|
| Signer intent binding and existing chain transaction validation tests | Implemented in candidate code; targeted tests required on every update |
| Reference gateway cannot sign in production | Hardened fail-closed |
| Identical idempotent retry semantics in reference gateway | Fixed and regression-tested |
| Durable signer replay/idempotency store | Owner/provider implementation pending |
| Actual non-exportable HSM/MPC key signer | Owner/provider implementation pending |
| HSM/KMS key wrapping, attestation, rotation and recovery | Owner/provider evidence pending |
| KYT PublicAML deprecated transaction endpoint handling | Fail-closed in candidate code |
| PublicAML Litecoin coverage | Unsupported |
| GraphSense Litecoin evidence adapter | Implemented, review-only |
| Automatic Litecoin KYT clearance | Not available; blocked pending authoritative coverage |
| Hosted credentials, service deployment and end-to-end integration | Owner provisioning pending |
| Production signing/screening release gates | Remain disabled |

**Final decision:** the repository-side signer/KYT hardening and Litecoin review-only adapter are prepared for candidate verification. They are not yet production-ready for custody signing or automatic Litecoin fund clearance. The remaining owner tasks are real infrastructure, provider coverage, secrets and key ceremonyâ€”not merely dashboard toggles.

### Additional signer client safeguards

- The worker-side RemoteKmsSignerAdapter allows a same-operation/same-digest retry to reach the gateway so a properly durable signer can return its original envelope.
- It rejects operation/idempotency digest conflicts, bounds its process-local conflict maps at 10,000 records, and rejects HMAC secrets shorter than 32 bytes.

### Upstream research references

- GraphSense maintained library and REST API source (MIT-licensed software): https://github.com/graphsense/graphsense-lib
- GraphSense public attribution TagPacks: https://github.com/graphsense/graphsense-tagpacks
- The maintained REST API exposes Litecoin transaction, address-tag and tag-summary resources. The current generated SDK sends the API key in the Authorization header. Confirm data-pack license and coverage/source quality separately before production use.
