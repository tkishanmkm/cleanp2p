# Policy Attestor hardware-backed Ed25519 provider contract

Date: 2026-12-22
Status: design contract; not an implemented or approved provider

## 1. Source-confirmed current behavior

- `src/attestor.ts` loads `CUSTODY_POLICY_ATTESTOR_PRIVATE_KEY_HEX` or `CUSTODY_POLICY_ATTESTOR_PRIVATE_KEY_FILE` into the Node process.
- `PolicyAttestorServerService` receives `attestorPrivateKeyHex` and derives its public key in-process.
- `issueServerVerifiedPolicyAuthorization` receives the same private seed and signs the final policy authorization in-process; it also derives the public key again for self-verification / trusted-key metadata.
- The existing remote attestor client keeps the private key out of the web/worker callers, but this does not make the isolated attestor's own key hardware-backed.
- HMAC caller authentication, mTLS/edge-proxy transport checks, durable replay claims and policy/KYT/approval checks are separate controls. They do not replace protected Ed25519 key custody.

## 2. Required interface

The attestor service should depend on an injected signing provider rather than a private seed string. Conceptual interface:

```ts
export interface PolicyAttestationSigningProvider {
  readonly providerId: string;
  readonly keyId: string;

  getPublicKey(): Promise<{
    algorithm: 'Ed25519';
    publicKeyHex: string;
    hardwareBacked: boolean;
    exportable: false;
    attestationEvidenceRef: string;
  }>;

  sign(message: Uint8Array): Promise<Uint8Array>;
}
```

The `hardwareBacked`, `exportable`, and evidence reference values must be populated from verified provider metadata / attestation, not trusted environment booleans. Startup must reject missing evidence, an exportable key, algorithm mismatch, key ID mismatch, or a public key that does not match the configured trusted key registry.

The provider API must never return a seed, private key object with export capability, PKCS#8 bytes, or raw HSM key material. Signing requests should be domain-separated and restricted to the exact canonical policy authorization bytes expected by the service.

## 3. Required service refactor

- Replace `attestorPrivateKeyHex` in `PolicyAttestorServerOptions` with an injected `PolicyAttestationSigningProvider`.
- Make public-key discovery async during startup and pin the verified public key to the configured attestor key ID.
- Refactor authorization issuance to accept a signer callback/provider and a verified public key, not a seed.
- Keep canonical serialization, digest validation, DB-derived operation checks, KYT evidence checks, authoritative approval reservation/finalization, expiry and signature self-verification unchanged.
- After signing, verify the returned signature against the provider-reported pinned public key before returning the authorization.
- Health endpoints may expose the public key and non-sensitive provider status only; never expose key handles if those handles grant operational access.
- Remove production env/file seed loading. A development-only software signer can remain behind an explicit non-production gate and test fixtures.

## 4. Provider candidates and proof requirements

Possible implementation families include a PKCS#11 HSM or a managed KMS that explicitly supports Ed25519 signing. Do not assume every KMS supports Ed25519; verify algorithm support in the exact service/region/version before selecting it. Windows CNG/TPM support for Ed25519 signing is not established by the presence of a TPM and must not be claimed.

A candidate is not eligible until independent verification establishes:
- private-key generation/import policy and non-exportability;
- Ed25519 algorithm support and exact signing semantics;
- hardware-backed key identity and attestation evidence;
- signer authorization policy and least-privilege access;
- key rotation/revocation and public-key registry update;
- backup/recovery and host/provider outage behavior;
- audit trail, rate limits, concurrency behavior and failure-closed semantics;
- independent review of provider SDK/FFI and deployment trust boundaries.

## 5. Separation and topology

Policy Attestor remains a separate trust domain from the gateway and all three signer peers. Its HSM/KMS account, administrators, identity, credentials, network policy, audit and recovery must be separately controlled. Reusing a peer KEK or a gateway signing key is prohibited.

## 6. Production gates

- Do not remove or weaken existing production refusal conditions.
- Do not set `nonExportableSigner=true` based on software config alone.
- Do not set `CUSTODY_POLICY_ATTESTOR_PRIVATE_KEY_HEX` or file-path values as a substitute for a provider.
- Do not treat HMAC, TLS, mTLS, database replay protection, or a public-key health response as evidence of HSM custody.
- Do not perform a mainnet key ceremony or enable financial operations until both the peer key-operation provider and the independent attestor signing provider are provisioned, attested, tested and reviewed.

## 7. Current verification

This contract is based on source inspection only. No HSM/KMS/TPM operation, key creation, signature with a hardware provider, deployment, production configuration change, or key ceremony was performed. No provider implementation is approved.
