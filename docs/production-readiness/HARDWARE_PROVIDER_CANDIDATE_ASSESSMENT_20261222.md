# Hardware provider candidate assessment — 2026-12-22

## Scope and safety

Read-only evaluation of provider candidates for (1) custody peer opaque KEK operations and (2) the separate Policy Attestor Ed25519 signing key. No keys were created, no TPM state was changed, no packages installed, and no production configuration or secrets were accessed.

## Candidate matrix

| Candidate | Useful capability | Why it is not yet an approved production provider |
|---|---|---|
| Windows Microsoft Platform Crypto Provider (local Intel TPM) | The connected device reports TPM present/ready; the Windows KSP is present and can be opened. Windows documents TPM-backed non-exportable asymmetric private-key storage and operations. | Microsoft documents the provider as a TPM key-storage provider, but the public KSP algorithm table does not establish the exact required opaque AES-256-GCM seal/unseal interface or Ed25519 signing support. The Rust signer needs opaque operations without returning raw KEK bytes. No verified TPM-specific Ed25519 support. One workstation TPM is only one peer, not five independent trust domains. |
| Windows CNG software AES provider | Windows CNG documents AES-GCM primitives. | AES primitive support is not proof the key itself remains inside the TPM. A software CNG key or an unwrap operation returning a plaintext KEK to the Rust process fails the opaque-key boundary. |
| SoftHSM2 / PKCS#11 | Open-source PKCS#11 software token useful for adapter integration tests and fault/attribute handling. | Software token, not hardware-backed custody; cannot establish non-exportability against host compromise. Exact EdDSA and GCM mechanisms must be tested against the pinned release before use even as a harness. |
| General PKCS#11 HSM | Standard interface can expose non-exportable key objects and mechanism capabilities. | Requires a real hardware-backed module, verified mechanisms/attributes, attestation and operational controls. No free, provisioned, independently administered HSMs are available in the current deployment. |
| Open-source crypto libraries (RustCrypto / OpenSSL) | Suitable for software development and deterministic tests. | In-process software key material; not a hardware custody provider. |

## Local host observations

- Remote device “Kishan” is online. TPM reports present and ready (Intel, firmware 600.7.0.0); `RestartPending=True`. No reboot or TPM mutation.
- Windows lists Microsoft Platform Crypto Provider, Software KSP and Smart Card KSP. Opening the Platform Crypto Provider via NCrypt succeeded.
- A read-only NCrypt algorithm-enumeration probe returned inconsistent/unsafe marshaling results (including an interop access violation); it is explicitly **not** treated as capability evidence. No key-generation or sign/encrypt/decrypt operation was attempted.
- Rust toolchain is installed under `%USERPROFILE%\\.cargo\\bin` (cargo 1.100.1, rustc 1.100.1); it is not on the default PATH. No dependencies were installed.
- `softhsm2-util`, `pkcs11-tool`, `p11-kit`, and `openssl` were not found on PATH.

## Decision

Do not implement a TPM adapter against assumptions. The available evidence does not prove that this TPM/KSP can provide both required opaque custody AEAD and Ed25519 attestor signing operations. A TPM RSA/ECC wrapping design that unwraps a KEK into application memory remains non-conforming.

SoftHSM2 is a possible later **test-only** PKCS#11 harness, never a production substitute. Before adapter implementation, pin a version and test exact mechanisms, key attributes (including sensitive/non-extractable), error behavior, process restart, backup/restore, rotation, and independent attestation. For production, procure/provision no paid service under the current free-only constraint; therefore no approved production HSM candidate is presently available.

## Release impact

- Custody signer remains NOT MAINNET READY; preserve `CUSTODY_PRODUCTION_HSM_KMS_UNPROVISIONED`.
- Policy Attestor remains software-key-backed until a separately administered, hardware-backed Ed25519 signing provider is implemented and verified.
- Do not set `nonExportableSigner=true`, do not bypass validation, and do not treat environment variables as a substitute for provider provisioning.
- Free Render + Supabase Free + one local TPM do not satisfy the five independent trust domains (Gateway, Peer 1, Peer 2, Peer 3, Policy Attestor).
- No push, deploy, production DB/config/secret change, key ceremony, or DKG.

## References

- Microsoft, CNG Key Storage Providers: https://learn.microsoft.com/en-us/windows/win32/seccertenroll/cng-key-storage-providers
- Microsoft, How Windows uses the TPM: https://learn.microsoft.com/en-us/windows/security/hardware-security/tpm/how-windows-uses-the-tpm
- Microsoft, CNG Cryptographic Algorithm Providers: https://learn.microsoft.com/en-us/windows/win32/seccertenroll/cng-cryptographic-algorithm-providers
- OpenDNSSEC, SoftHSM v2 documentation: https://opendnssec.readthedocs.io/en/latest/softhsm2/
- OASIS, PKCS #11 v3.2 EdDSA mechanism: https://docs.oasis-open.org/pkcs11/pkcs11-spec/v3.2/pkcs11-spec-v3.2.pdf
