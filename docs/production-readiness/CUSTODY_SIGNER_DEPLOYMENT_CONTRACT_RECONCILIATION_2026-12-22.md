# Custody signer deployment contract reconciliation — 2026-12-22

**Candidate:** `wayones/production-hardening-20261215` at `b4853f466ff46c8faa336090d0f6aa2280a873a7` (baseline reviewed; this note is additive).
**Disposition:** documentation reconciliation only. No production configuration, secrets, migrations, signer capability, or financial controls are changed by this note.

## Verified software boundary

Source review of `services/custody-signer/src/config.rs` confirms production peer startup rejects file/environment KEKs with `CUSTODY_PRODUCTION_FILE_OR_ENV_KEK_FORBIDDEN` and then fails with `CUSTODY_PRODUCTION_HSM_KMS_UNPROVISIONED` because no verified hardware HSM/managed KMS envelope-unsealing provider is integrated. `services/custody-signer/src/share_store/mod.rs` explicitly describes file/env KEK loading as non-production only.

Therefore, the older owner setup instruction to provision three ordinary `CUSTODY_PEER_KEK_FILE` values is **not an executable production setup step**. Do not create or deploy those file/env KEKs for production. Each peer requires an independently isolated, vendor-backed HSM/KMS KEK integration, with a reviewed envelope-unsealing implementation and provider-specific evidence. Until implemented and tested, production peer startup must remain fail-closed.

## Required trust-domain topology

Use separate administrative/security failure domains for:
- WAYONES web/worker runtime;
- signer gateway;
- peer 1;
- peer 2;
- peer 3;
- policy-attestor authority.

The three peers must not share a host kernel, cloud account/IAM administrator, KEK, share ciphertext, or operator credentials. Gateway must hold no peer shares or KEKs. The policy attestor private key must be held only by the isolated attestor authority/HSM; Gateway and peers receive only the attestor public-key allowlist. The attestor must not run inside the WAYONES web/worker process or share its secrets.

A four-host diagram is insufficient if it omits the separately isolated attestor authority. The practical minimum is six distinct trust domains as listed above; an independently controlled PKI/CA authority is also recommended.

## Documentation conflicts resolved for deployment decisions

1. `docs/production-readiness/CUSTODY_SIGNER_OWNER_SETUP.md` Step 2 describes per-peer KEK files. Superseding implementation constraint: production file/env KEKs are rejected; only a future verified hardware HSM/KMS provider can satisfy production mode.
2. `services/custody-signer/docs/OPERATIONS.md` lists `CUSTODY_POLICY_ATTESTOR_PRIVATE_KEY_HEX` under WAYONES Worker/Server. This conflicts with the same guide's isolated-attestor boundary and the authorization review. Do not place this private key in Render web/worker environment. It belongs only in the isolated attestor service/HSM. WAYONES and signer peers receive public verification keys only.
3. The attestor service source accepts a private key in its service options, but this is not proof of HSM-backed key custody. Production deployment must use a non-exportable signing integration or otherwise independently approved protected boundary; the currently documented hex-key implementation is not sufficient evidence of HSM protection.
4. Gateway HMAC, Gateway Ed25519 identity, each peer Ed25519/box identity, per-peer HSM/KMS KEKs, peer mTLS identities, and attestor signing identity are distinct credentials. Never reuse a key across roles or hosts.

## Safe owner-side sequence (not yet completed)

1. Select and document the HSM/KMS vendor and supported non-exportable key operations for each peer; implement and independently test the Rust envelope-unsealing adapter. Do not substitute plaintext env vars or local files.
2. Provision the six trust domains and private network ACLs; issue short-lived, role-scoped mTLS certificates from an offline/controlled CA. Keep peer ports private; allow only gateway-to-peer ingress and worker-to-gateway ingress.
3. Deploy an isolated attestor with its own non-exportable Ed25519 signing key and durable replay/approval access. Register only its public key with gateway and all peers.
4. Verify durable encrypted storage, snapshots, restore, WAL replay, time synchronization, monitoring, and operator break-glass controls independently for each host.
5. Run the documented multi-host DKG, xpub/address parity, testnet signing, peer-loss repair, refresh, replay, revocation, and crash drills. Record witnesses and evidence.
6. Complete legacy address/balance reconciliation and independently audited recovery before migrating or deleting any legacy keys.
7. Obtain independent cryptographic and penetration review. Keep `nonExportableSigner=false`, `onchainScreening=false`, and all customer-funds controls closed until every release gate is signed off.

## Current verified status

- Rust signer unit/integration suite, formatting, and release Clippy passed locally in the separate preserved worktree (17 tests total).
- Hosted workflow `51026255732` on candidate `b4853f4` passed both jobs, including Rust adversarial tests, release build, Node-to-three-peer E2E, TypeScript custody/KYT contracts, and PostgreSQL 17 rehearsals.
- These are software/CI results, not proof of independent physical hosts, HSM/KMS key custody, production certificates, a live attestor, or a completed production DKG.
- Production release remains blocked. No live signer, production key ceremony, mainnet fund movement, or financial capability enablement is authorized by these test results.

## Acceptance evidence required before any unlock

Attach: vendor architecture and HSM/KMS assurance; peer-by-peer domain/IAM evidence; redacted certificate/SAN inventory; attestor key-custody evidence; DKG ceremony witness record; public-key/xpub/address parity report; testnet failover/repair/refresh results; backup restore and incident drill results; legacy balance reconciliation; independent audit report; and signed release-gate approval.
