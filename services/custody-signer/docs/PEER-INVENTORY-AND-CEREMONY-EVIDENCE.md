# Peer hardware inventory and ceremony evidence gate

This inventory is a **release gate**, not an automated proof that hardware or operators are genuine. The committed template contains deliberate placeholders and must fail validation until populated from actual independently verified peer hosts and HSMs.

## Generate and validate

1. Copy `deploy/peer-inventory.template.json` to a controlled, access-restricted ceremony evidence location. Do not commit populated operational inventory or sensitive operational identifiers to a public repository.
2. Record one independently administered Linux host and one physical PKCS#11 HSM token for each party index 1, 2 and 3. The three failure domains must be demonstrably independent.
3. Obtain token serial/model/vendor/firmware and PKCS#11 module/version directly from the vendor tooling and token. Record vendor attestation evidence reference and SHA-256 digest.
4. Record the host identity fingerprint, mTLS certificate fingerprint and exact peer SAN, RPC identity public-key fingerprint, DKLS party index, and public verifying-share fingerprint from the actual peer and DKG public package.
5. Record the common DKLs23 group public-key fingerprint. Verifying-share fingerprints must be unique; the group key fingerprint is common by design.
6. Record non-secret operator and witness references. Operator and witness must be different for each peer. Attach signed, timestamped evidence references and their SHA-256 digests.
7. Verify signatures and vendor provenance independently against trusted vendor/organizational roots. Record the verification outcome/reference. A reference string or hash alone is not signature verification.
8. Keep PINs, private keys, mnemonics, seed phrases, DKLs23 share blobs, KEKs, credentials, and secrets out of this inventory.

Run:

```bash
node scripts/validate-custody-peer-inventory.mjs /secure/path/peer-inventory.json
node --test tests/custody-peer-inventory-validator.test.mjs
```

The validator fails closed on missing peers, placeholders, malformed fingerprints, peer-index/SAN mismatch, duplicate token serials, duplicate host/certificate/RPC/verifying-share fingerprints, missing evidence, non-UTC or future timestamps, attestations dated after inventory creation, operator/witness reuse, unsupported schema fields, and secret-bearing field names.

## Evidence limitations

The validator performs structural checks only. It does not query PKCS#11 devices, prove a token is physically attached, validate manufacturer signatures, authenticate the host, verify an X.509 chain, validate attestation signatures, or prove that a distributed DKLs23 ceremony completed. Those checks require independent reviewers and the actual vendor/host/ceremony evidence.

## Disposable-token PKCS#11 acceptance test

After a peer host and a separate disposable PKCS#11 token are provisioned, run the hardware test under the peer service identity with the PIN supplied through the systemd credential file. The token label must begin `WAYONES-DISPOSABLE-TEST-`; the allowlist must contain exactly two logical IDs beginning `test-`, mapped to two distinct non-production AES-GCM test objects. Do not run this against a production token or production share objects.

Set the required PKCS#11 module, disposable token label/serial, object mapping, exact two-ID allowlist, test logical IDs, and `WAYONES_PKCS11_USER_PIN_FILE` in the protected environment. Set `WAYONES_PKCS11_INTEGRATION=1` only for the deliberate test invocation. Never set the plaintext PIN variable.

```bash
services/custody-signer/deploy/scripts/run-pkcs11-hardware-acceptance.sh
```

The runner checks Linux, explicit opt-in, a service-owned non-symlink PIN credential file with mode 0400 or 0600, disposable-token naming, and the exact two-key test allowlist. It tests AES-GCM round-trip, wrong-key rejection, altered-AAD rejection, ciphertext-tamper rejection, and invalid logical-key rejection. It creates no signer share and signs/broadcasts no transaction. A successful result proves only the tested token's configured wrapping-key operations; it does not certify the full device, firmware, DKG, or production topology.

## Linux peer identity provisioning and installation

Copy the reviewed release bundle into a root-owned, non-group/other-writable directory on each independent Linux host. Run the identity provisioner separately on each host, once per peer:

```bash
sudo services/custody-signer/deploy/scripts/provision-wayones-peer-identity.sh peer-1
```

Use `peer-2` and `peer-3` on the other hosts. It creates the locked service identity and private directories if absent, generates independent Ed25519 and X25519 transport identity keys using OpenSSL into a tmpfs staging directory, installs the private seed files service-owned mode 0400 inside a root-owned `root:wayones-signer` credentials directory (mode 0750), and prints only public keys and SHA-256 fingerprints. The signer can read these keys but cannot replace credential files or modify their parent directory. Record the public values in the protected inventory and peer directory configuration. Never copy private identity files between hosts. This does not generate DKLs23 signing shares or HSM wrapping keys.

The peer installer is `deploy/scripts/install-wayones-custody-peer.sh`. Run it only from a root-owned, non-group/other-writable, independently verified release bundle on the target Linux host. Before running it, the host operator must provision the peer-specific environment file and root-owned PIN credential at the exact paths checked by the script; independently generate that peer's Ed25519 and X25519 identity private keys under `/etc/wayones/custody-signer/peer-<N>-credentials/` as `peer-ed25519.hex` and `peer-box-private.hex` (service-owned mode 0400 inside a root-owned `root:wayones-signer` directory mode 0750, never copied between peers); configure the HSM device's persistent udev permissions for the `wayones-hsm` group; and verify the Linux release binary against the reviewed build. The environment file must point to those exact peer-specific identity key files. These are peer transport identity keys, not DKLs23 signing shares.

Example after those prerequisites are independently satisfied:

```bash
sudo services/custody-signer/deploy/scripts/install-wayones-custody-peer.sh peer-1 /root/wayones-release/wayones-custody-signer /dev/<verified-hsm-device>
```

Use the corresponding peer-2 or peer-3 configuration and HSM device on the other independent hosts. The installer validates exact peer index/share/state paths, root-only environment/PIN file modes, systemd version and template, service account isolation, existing-state ownership, HSM group access, and trusted release file parent directories. It refuses to overwrite an existing different binary or systemd template. It reloads systemd metadata and runs the read-only host verifier, but never enables, starts, restarts, or signs with the service. The service's own `ExecStartPre=... peer --preflight` remains an additional gate on any later manual start.

The inventory must be populated from real hardware. Never fabricate identifiers or copy one token/host identity across peers. Retain evidence in a protected audit repository with access control and immutable retention.

## Mainnet acceptance gate

Mainnet signing remains disabled until all three independent peer hosts and hardware tokens are provisioned; peer preflight passes on each real Linux host; the PKCS#11 token self-tests pass on each physical token; mTLS and identity bindings are independently checked; a genuine 2-of-3 DKLs23 DKG and key ceremony completes; public-key/HD derivation compatibility is verified; all three 2-of-3 signer pairs pass transaction reconstruction, policy, replay, failover and recovery rehearsals; backup/restore and incident procedures are witnessed; and the overall production-funds release gate passes.

A structurally valid inventory is necessary but never sufficient for production approval.


## Local host-instance binding (2026-12-28)

The peer identity provisioner now binds a Linux host to exactly one of peer-1, peer-2 or peer-3 using /etc/wayones/custody-signer/peer-host-instance (root:root, mode 0600). It uses an exclusive flock lock on /run before creating the marker and refuses conflicting peer state/identity directories. The peer TLS CSR provisioner, peer installer and host preflight require the same marker. This protects against accidental co-location of multiple peer identities under the shared wayones-signer UID, which would otherwise let a peer process read the other instance's service-owned key files.

The marker is only a local guard. It is not a hardware-backed host identity and does not detect cloned virtual machines, disk snapshots or privileged manual copying. Inventory reviewers must still independently verify distinct hosts, failure domains, token serials, mTLS certificates, peer RPC identities, operator/witness separation and physical evidence.


## Gateway host role separation (2026-12-28)

The same root-owned host-role marker also binds the separate native gateway host using the role value `gateway`. Gateway CSR provisioning claims that value under the same flock lock used by peer provisioning and rejects any pre-existing peer state/credential directory or peer marker. Peer provisioning rejects the gateway marker and an existing gateway credentials directory. The gateway certificate installer requires the gateway role; the peer trust-root installer accepts only peer-1, peer-2 or peer-3. Inventory and ceremony review must therefore record four distinct host roles: peer-1, peer-2, peer-3 and gateway, each on its own independently controlled host. The local marker does not prove physical identity or prevent privileged image cloning.
