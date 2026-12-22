# Windows TPM-backed peer KEK feasibility assessment — 2026-12-22

## Decision

Do not implement or advertise a Windows TPM adapter as the production custody KEK provider. A Windows CNG Platform Crypto Provider / TPM-backed non-exportable asymmetric key can be used as a development experiment to protect a wrapped peer KEK at rest, but the current signer API requires a raw 32-byte `ShareKek` in process memory. A conventional unwrap operation therefore exposes the KEK to the peer process and does not meet a strict non-exportable runtime-key boundary.

A proper production provider must expose a narrowly scoped cryptographic operation interface (or a vendor/HSM-backed key handle) so that share encryption/decryption happens inside the protected provider boundary, or explicitly document and independently accept the runtime plaintext-key exposure after threat-model review. The current `ShareKek` interface is not that boundary.

## Read-only host findings

- Desktop Commander device `Kishan` was online.
- `Get-Tpm` reported `TpmPresent=True`, `TpmReady=True`, `AutoProvisioning=Enabled`, manufacturer `INTC`, firmware `600.7.0.0`.
- `RestartPending=True`. No restart was initiated and no TPM state/key/ownership operation was performed.
- Rust toolchain commands `rustc`, `rustup`, and `cargo` were not available on the remote PowerShell PATH during this check. No build or compile test was possible in this session.

## Code boundary findings

- `services/custody-signer/src/share_store/mod.rs`: `ShareKek` owns `raw: [u8; 32]`; `seal_party_share` and `unseal_party_share` derive an HKDF subkey and perform AES-256-GCM in the application process.
- `services/custody-signer/src/main.rs`: production peer mode sets `ExternalKmsOrHsmUnprovisioned`; local file/env KEK loading is restricted to non-production.
- `services/custody-signer/src/config.rs`: `PeerDaemonConfig::validate()` intentionally returns `CUSTODY_PRODUCTION_HSM_KMS_UNPROVISIONED` for production even after earlier checks. Preserve this interlock.
- `Cargo.toml` contains no Windows CNG/NCrypt, TPM, PKCS#11, or cloud KMS adapter dependency.
- Existing trust topology still requires five separately administered domains: gateway, three signer peers, and independent policy attestor. One local TPM can at most be one host's protection primitive and cannot supply this topology.

## Safe next engineering path

1. Keep production startup fail-closed and do not set `nonExportableSigner=true`.
2. If pursuing a Windows-only lab prototype, first resolve the pending host restart through the owner's normal maintenance process; do not initiate it autonomously. Then add an isolated provider abstraction and tests using a non-production test key. Do not use production shares or real funds.
3. Prefer a provider API that performs AES-GCM operations under a TPM/HSM-held key handle rather than returning the KEK bytes to `ShareKek`. Verify CNG provider algorithm support on the exact Windows/TPM firmware, persistence semantics, backup/recovery, key attestation, ACL isolation, and failure behavior before accepting it.
4. Implement a separate hardware-backed Ed25519 Policy Attestor provider. The current software-key attestor remains a separate blocker.
5. Provision and independently administer all five trust domains, complete DKG/refresh/repair and recovery drills, and obtain independent security review before any mainnet ceremony.

## Scope and result

This was a read-only feasibility assessment. No TPM key was created, no TPM settings or reboot state changed, no production secret was read or changed, no code/runtime configuration was changed, and no push or deployment occurred. Result: a Windows TPM is present and ready for investigation, but a simple TPM-wrapped KEK adapter is insufficient to satisfy the current production custody requirement. The five-domain free-tier deployment blocker remains.
