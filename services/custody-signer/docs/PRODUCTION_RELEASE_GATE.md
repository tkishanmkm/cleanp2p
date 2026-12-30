# WAYONES Custody Signer — Production Release Gate & Owner-Side Actions

> **Honest Status:** Software engineering controls, authenticated public-package distribution, mandatory pre-signing share verification, Policy Attestor PKCS#11 bridge wiring, and release-gate diagnostics (`node scripts/custody-release-gate-diagnostics.mjs`) are implemented and tested with disposable keys. **Mainnet production acceptance is NOT complete** until all external/owner-side gates below are independently executed and evidenced.

## Authoritative Architecture Boundary
1. **Native Production Signer (`services/custody-signer/`):**
   - Three independent native Linux peer daemons + one isolated native Gateway + independent CAs/mTLS identities + genuine PKCS#11 hardware-backed local share protection (`AES-256-GCM`) + Policy Attestor PKCS#11 Ed25519 HSM bridge (`policy-attestor-hsm-bridge`).
2. **Cloudflare Compatibility Layer (`services/custody-signer-cloudflare-compat/`, `services/custody-signer-cloudflare-proxy/`):**
   - Protocol coordination/relay and edge proxy only. Its Worker-secret KEK is software-held, NOT a physical HSM, and NOT an independent native peer. It must never be represented as production hardware-backed custody.

## Mandatory Owner-Side Release Gates
1. **Genuine Hardware-Backed Key Protection (HSM / PKCS#11):**
   - Software file/env KEKs (`LocalTestFileOrEnv`) are forbidden in production.
   - Provision 3 independent hardware PKCS#11 tokens/HSMs on 3 separate Linux hosts and run `services/custody-signer/deploy/scripts/run-pkcs11-hardware-acceptance.sh` (the `pkcs11_aes_gcm_roundtrip_and_authentication_fail_closed` test remains `ignored` until a physical token is attached).
   - Provision the separate Policy Attestor Ed25519 HSM and independently authenticated vendor evidence (`POLICY_ATTESTOR_HARDWARE_SIGNING_PROVIDER_CONTRACT_20261222.md`).
2. **Independent Three-Peer Infrastructure & Failure Domains:**
   - Do not run production signing on a local Windows workstation or rely on Cloudflare free-tier cron triggers for continuous signer availability.
   - Provision 3 independent Linux peer hosts + 1 isolated Gateway host with separate mTLS client/server CAs (`install-wayones-peer-tls-trust-roots.sh`, `install-wayones-gateway-tls-certificates.sh`) and unique Ed25519/X25519 identities (`provision-wayones-peer-identity.sh`).
3. **Owner-Controlled Key Ceremony & Witnessing:**
   - Execute `distributed-dkg` under dual-control with independent witnesses, record `deploy/peer-inventory.template.json` evidence, and verify `node scripts/validate-custody-peer-inventory.mjs <inventory.json>` and `node scripts/custody-release-gate-diagnostics.mjs --inventory <inventory.json>`.
4. **Supported Assets & Closed Release Flags:**
   - Enabled when released: `USDT:ERC20`, `ETH:ERC20`, `USDT:BEP20`, `USDT:TRC20`, `BTC:BTC` (P2WPKH).
   - Disabled: `LTC` (`SIGNING_LTC_MAINNET_DISABLED`).
   - Source-controlled flags in `src/lib/security/production-funds-readiness.ts` remain closed: `nonExportableSigner = false`, `onchainScreening = false`, `diditLtcScreening = false`.
5. **Disaster Recovery & Rotation Rehearsal:**
   - Rehearse `distributed-refresh` and `distributed-repair` on staging/testnet before mainnet cutover, and verify zero-secret-leakage in logs.
