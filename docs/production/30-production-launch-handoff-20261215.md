# WAYONES production launch handoff

**Snapshot:** 2026-12-15  
**Repository:** `tkishanmkm/cleanp2p`  
**Release branch:** `wayones/production-hardening-20261215`  
**Draft PR:** https://github.com/tkishanmkm/cleanp2p/pull/112  
**Current deployed main:** `445458fd1e053df2b6eb1213ad93d636576ac539`  
**Production Supabase project:** `paxonesflows` (`eaiwgfxoiwxepinvcykg`)  
**Render service:** `wayones` — https://wayones.onrender.com

## Release state

The release branch passes the fresh source/build, localization, Didit contract and mocked-browser checks recorded in `docs/AUTONOMOUS-PROGRESS.md`. The PR is deliberately a draft. It is not deployed and is not a live-funds certification.

The production custody-readiness RPC currently returns `blocked`. Its current blockers are:

- No canonical rows in `wallets` or `wallet_assets`.
- No active, owned deposit-address rows. Four legacy address records are orphaned/inactive and must not be reactivated by hand.
- No active `hot_wallet_config` record.
- The required active deposit-confirmation worker dispatch is missing. The `wayones-deposit-confirmation-worker` Cron schedule is inactive.
- The BTC/LTC UTXO withdrawal release interlock is off.

Vault metadata contains the expected provider and custody secret names. Name presence does not prove secret correctness, signing-key/address correspondence, custody isolation or recoverability.

## Owner-controlled provider and deployment configuration

The owner configures provider credentials directly in provider dashboards, Render and Supabase Vault. Never put secret values in this repository, logs, tickets or chat.

### Didit KYC + AML

The candidate workflow is still draft:

- Didit application: `81119e4a-6634-4ad9-af2e-02cda01559aa`
- Candidate KYC + AML workflow: `237880ce-0fd1-4313-8d1c-0e5fb6e499fa`
- Allowed application domain: `wayones.onrender.com`
- Browser callback: `https://wayones.onrender.com/dashboard/kyc/callback`
- Server webhook: `https://wayones.onrender.com/api/webhooks/didit`
- Events: `status.updated` and `data.updated`

Required Render variables:

- `WAYONES_DISABLE_DIDIT_KYC=true` until workflow publication and sandbox delivery are verified.
- `DIDIT_ENVIRONMENT=live`
- `DIDIT_API_URL=https://verification.didit.me/v3`
- `DIDIT_API_KEY` — create a server-side key for this exact application with session creation and `read:sessions` permissions.
- `DIDIT_APPLICATION_ID` — the application ID above.
- `DIDIT_WORKFLOW_ID` — the candidate stable workflow ID after publication.
- `DIDIT_WEBHOOK_SECRET` — copy from the new WAYONES webhook destination.
- `NEXT_PUBLIC_SITE_URL=https://wayones.onrender.com`

Publish the workflow with its ID-verification/OCR, liveness, face-match and AML/IP checks and 18+ decline rule. Do not substitute the older Compliance workflow. Then verify the webhook signature in Didit's sandbox. Only after the provider readiness endpoint and sandbox delivery both pass should the KYC disable flag be reconsidered. KYC readiness does not enable financial custody.

### Chain-provider and derivation configuration

Use `docs/environment-configuration.md` as the canonical variable-name inventory. Configure the chain endpoints and provider-issued credentials in their intended stores, including Ethereum, BSC, TRON, Bitcoin and Litecoin primary/secondary endpoints. Verify mainnet chain IDs and provider host allowlists. The public derivation inputs are `EVM_XPUB`, `TRON_XPUB`, `BTC_XPUB` and `LTC_XPUB`. The live `/api/ready` endpoint currently returns HTTP 200; its implementation requires `PUBLIC_XPUB_DERIVATION_ENABLED=true` and parsable xpub values. This is configuration-only: it does not verify that the xpubs descend from the approved offline root, prove the derivation ceremony or test database connectivity/worker health. Keep this flag true only if independent fingerprints, paths and derived-address test vectors have been verified; otherwise turn it off and do not provision addresses until the ceremony is proven.

Verify separately:

- ETH and BSC asset/network identities and the fixed USDT contract allowlist.
- TRON mainnet address/network and provider API authentication.
- BTC and LTC extended public keys, address formats and confirmation/finality providers.
- All derivation paths, network codes and xpub fingerprints against independently controlled test vectors.
- Hot-wallet address/private-key correspondence by a controlled signing challenge that does not spend funds.

Do not enable public xpub derivation or address provisioning until the supported network fixtures and ownership/fingerprint checks pass.

### Custody architecture

The current Vault-backed signing configuration is not proof of non-exportable key custody. Before holding commercial customer assets, establish an independently controlled HSM/KMS/MPC signer boundary, dual-control key ceremony, backup/recovery procedure, rotation/revocation procedure and audit evidence. A private key or mnemonic merely existing as a Vault secret is not sufficient evidence of non-exportability.

No wallet rows, active addresses, hot-wallet configuration or balances should be fabricated to make readiness appear green. Provision through the audited application workflow only after the custody ceremony and address derivation have been validated.

## Worker and financial release sequence

The intended architecture is Supabase Cron dispatch. Keep `RUN_STANDALONE_WORKER` unset/false; do not introduce a Render wallet worker.

Existing schedule status at this snapshot:

- Deposit sweeper dispatch: scheduled; worker approval and broadcast flags remain separate gates.
- Withdrawal dispatch: scheduled; enable, broadcast approval and settlement approval gates remain separate.
- Read-only wallet reconciliation: scheduled.
- Deposit confirmation: inactive and absent from the readiness RPC's required active route set.

Do not activate the confirmation schedule or set any worker approval flag merely to clear the readiness report. First validate the route, HMAC authentication, replay fence, chain evidence, idempotent database contract and feature gates with isolated test accounts and a non-production environment.

Keep all of these closed until the full end-to-end evidence is complete:

- `ENABLE_WITHDRAWALS=false`
- `ENABLE_UTXO_WITHDRAWALS=false`
- `PUBLIC_XPUB_DERIVATION_ENABLED=false`
- `WAYONES_WORKER_DEPOSIT_CREDIT_APPROVED=false`
- `WAYONES_WORKER_SWEEP_BROADCAST_APPROVED=false`
- `WAYONES_WORKER_WITHDRAWAL_BROADCAST_APPROVED=false`
- `WAYONES_WORKER_WITHDRAWAL_SETTLEMENT_APPROVED=false`

The associated `WAYONES_WORKER_ENABLE_*` flags must remain off until the corresponding independent worker contract is validated. Do not use live customer assets as test fixtures.

## Required pre-launch evidence

Before customer funds can be enabled, all of the following must be recorded and reviewed:

1. Schema-matched disposable database tests for deposit registration/credit, withdrawal reservation/approval/broadcast/confirmation/refund, sweep/gas funding, shared nonce recovery, escrow/dispute settlement, internal transfer and ledger reconciliation.
2. Isolated chain test vectors for EVM, TRON, BTC and LTC, including chain ID, confirmation/finality, exact destination/amount and provider-failure/reorg cases.
3. Custody key ceremony, key/address binding, HSM/KMS/MPC non-exportability, dual control, recovery and rotation evidence.
4. Active owned wallet/address fixtures created through the canonical provisioning path, and a genuinely active chain-aware hot-wallet configuration.
5. Active deposit-confirmation dispatch only after worker authentication and the deposit-credit gate have passed.
6. A fresh `get_wallet_custody_runtime_readiness()` result of `ready`, followed by the complete controlled release checklist and independent approval.

## Production database cautions

- Production migration ledger: 338 version/name matches through `20261215080607`.
- 290 source-only historical/interleaved migration versions still require manual classification. Never bulk replay them.
- Do not re-enable the four orphaned legacy deposit-address records.
- Do not write balances, wallet rows, address ownership or hot-wallet config directly to clear readiness blockers.
- Current controls: `withdrawals_enabled=false`, `global_kill_switch_active=true`, `utxo_withdrawals_enabled=false`, `system_settings.prevent_withdrawals=true`. The separate `system_settings.emergency_mode` field is false.

**Release rule:** a successful build, a green mocked E2E suite, configured environment-variable names or secret-name presence does not certify customer-funds readiness. Keep financial gates closed until the live database-backed and custody evidence above is complete.
