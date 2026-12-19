# Custody Staging Deployment Readiness

**Status:** Local attestor deployment hardening implemented and verified. Hosted signer/attestor staging is not deployed. No production or staging database schema was changed.

## 1. Environment inventory

| Component | Verified state |
|---|---|
| Production Supabase | paxonesflows, project eaiwgfxoiwxepinvcykg; read-only refresh 2026-12-19: 370 applied migrations, latest 20261218122210. Release locks remain closed; no database writes were made. |
| Staging Supabase | cleanp2p-staging, project tazvjyrdondcrdrkggqe, PostgreSQL 17.11.0.003, ACTIVE_HEALTHY. |
| Render | Existing WAYONES web service only; no independent policy attestor, signer gateway, or signer peer service deployed. |
| Local build host | Docker is not installed. Node 24.20.0 and OpenSSL are available. |
| Custody code | Rust gateway and peer daemons build and pass their local test suite; production peer startup deliberately fails closed until a hardware-backed key-encryption provider exists. |

## 2. Staging database isolation and migration lineage

Read-only staging checks confirmed zero rows in each of the following: auth.users, profiles, wallets, wallet_assets, ledger_entries, deposit_addresses, onchain_deposits, withdrawals, onchain_withdrawals, trades, and trade_messages.

The staging database reports nine applied migration versions:

- 20261128175038
- 20261128175530
- 20261128175538
- 20261129025936
- 20261129030108
- 20261216071932
- 20261216072056
- 20261216072249
- 20261216072848

The main production migration directory contains 652 files, while the staging-only tree is separate at supabase/staging-migrations. All nine staging ledger versions now have staging-only source files (the two Step 51 files are reconstructed equivalents, not original verbatim artifacts):

- 20261128175038_restore_2fa_rate_limit_contracts
- 20261128175530_prepare_profile_presence_columns_for_rpc_test
- 20261128175538_restore_authenticated_presence_rpc
- 20261129025936_step51_withdrawal_legacy_rpc_acl_lockdown (recovered-equivalent)
- 20261129030108_step51_withdrawal_worker_rpc_acl_lockdown (recovered-equivalent)
- 20261216071932_staging_schema_security_hardening
- 20261216072056_tighten_user_wallets_view_grants
- 20261216072249_consolidate_profile_read_policy
- 20261216072848_optimize_wallet_rls_initplans

The original operator SQL for 20261129025936 and 20261129030108 remains unavailable byte-for-byte. The staging-only directory now contains labelled recovered-equivalent sources reconstructed from the exact ledger names, Step 51 progress record, and surviving ACL state. These sources are not present in the production migration directory and must not be replayed against the already-migrated staging database. The staging-only migration isolation test and the new Step 51 ACL-recovery contract test preserve the separation from the default production migration directory. This closes the missing-file inventory only; it does not establish schema parity. The reconstructed sources must be rehearsed against a disposable PostgreSQL 17 fixture before any use, and must never be replayed against the already-migrated staging project. **Do not replay the production migration chain or reset this staging project.** A migration list alone is not evidence that the schemas match.

Staging advisors reported:
- SECURITY DEFINER warnings for public.is_admin() and public.set_my_presence(boolean). Read-only definition/grant review shows both have search_path set to empty, deny anon execution, and derive the target identity from auth.uid(). is_admin() only checks the current user's own app_admins row and is required by many staging RLS policies plus a server-side middleware RPC. set_my_presence(boolean) only updates the caller's own profile row, rejects a missing/non-authenticated caller and null input, and is used by the client presence RPC. The authenticated grants are deliberate. Blindly revoking these grants would break RLS or presence functionality; retain the warnings as reviewed, identity-bound SECURITY DEFINER exceptions unless a compatible private-schema/RPC redesign is implemented.
- pg_net installed in the public schema; relocation has not been assessed and should not be done without checking extension relocatability and all net.* callers.
- 29 unindexed foreign-key findings and 18 RLS init-plan findings.
- Health advisor returned no findings.
- Empty tables may explain some unused-index warnings; they must be rechecked after representative test traffic.

No migrations, seed data, grants, policies, secrets, or application settings were changed in the staging project during this task.

## 3. Policy attestor runtime contract

The attestor now uses a pure deployment helper in src/lib/custody/policy-attestor-deployment.ts:

- Local defaults remain 127.0.0.1:9455.
- When a hosting platform injects PORT, the listener defaults to 0.0.0.0 and uses that port.
- Explicit host and port overrides are accepted only when the port is an integer in the TCP port range.
- The only route exempted from client-certificate checks is GET /healthz. Query strings on that route are allowed; alternate methods, paths, or trailing slashes do not bypass the check.
- In mTLS mode, all non-health requests still require an authorized client certificate whose SAN matches the configured allowlist, followed by the existing HMAC, timestamp, request-ID, durable replay claim, canonical signing-intent, and database policy checks.
- The TLS listener requests a client certificate but does not abort the handshake before the HTTP handler. This is necessary for an unauthenticated health probe; the handler rejects every non-health request if the TLS socket is not authorized or the SAN is not allowlisted.
- Partial mTLS configuration is rejected at startup.

### Render transport limitation

Render's public web-service edge terminates inbound HTTPS and forwards plain HTTP to the process. It does not pass the caller's TLS client certificate through to the Node process. An in-process HTTPS/mTLS listener therefore cannot be placed directly behind a Render web service.

A fail-closed compatibility guard rejects startup when Render is detected and an in-process TLS server is configured, using POLICY_ATTESTOR_RENDER_TLS_TERMINATION_INCOMPATIBLE. Do not remove this guard to make a Render health probe pass. Render's direct TLS pass-through is not compatible with the current native Node mTLS listener.

### Free-tier Cloudflare mTLS edge proxy (implemented locally)

A separate Cloudflare Worker is now implemented at services/policy-attestor-edge-worker/src/index.ts, with a wrangler.toml template. It is a narrow transport/authentication proxy; attestation policy, Supabase access, durable replay storage, and signature authorization remain in the isolated Node origin.

The opt-in origin mode is CUSTODY_POLICY_ATTESTOR_EDGE_PROXY_MODE=cloudflare-mtls-v1. It is mutually exclusive with native TLS cert/key/CA/SAN settings and fails startup unless an independent edge HMAC secret (32+ characters) and one or more pinned SHA-256 client-certificate fingerprints are configured. With this mode enabled, the Node origin uses HTTP behind the platform edge, but rejects every non-health request without a valid edge envelope. The ordinary native-mTLS production mode remains the default when the opt-in flag is absent.

The Worker:
- accepts only POST /v1/attest and GET /healthz, rejects query strings and every other route/method;
- requires Cloudflare tlsClientAuth certPresented=1, certVerified=SUCCESS, certRevoked=0, and a SHA-256 leaf-certificate fingerprint in its own configured allowlist;
- enforces the 128 KiB request limit and UTF-8 decoding;
- removes all caller-supplied X-Wayones-Edge-* headers and only forwards the three existing caller-attestor authentication headers;
- signs timestamp, random request ID, verified certificate fingerprint, HTTP method/path, all three original caller-attestor authentication headers (request ID, timestamp, HMAC signature), and the exact raw body using a separate HMAC secret before forwarding to the configured HTTPS origin;
- refuses non-HTTPS origins, follows no redirects, and returns only content-type/cache-control response headers.

The Node origin independently checks edge mode, UUID, canonical 10-digit timestamp within 60 seconds, SHA-256 certificate fingerprint against its own allowlist, and the HMAC using timing-safe comparison. Only after edge verification does the existing caller HMAC, database-backed one-time replay claim, canonical signing-intent check, and database authorization run. Thus, a direct POST to the public origin cannot bypass the Worker by inventing certificate headers or caller identity. GET /healthz is intentionally unauthenticated and exposes only public health/key metadata.

The existing RemotePolicyAttestorClient can present a dedicated client certificate/private key and separately verify the HTTPS server CA; it can therefore connect to the Cloudflare mTLS hostname with a Cloudflare-managed client certificate. The Worker-origin HMAC remains separate from the existing caller HMAC and signer-gateway HMAC. Generate fresh staging secrets only; never reuse production credentials.

Cloudflare's documentation says API Shield mTLS with a Cloudflare-managed CA is available on all Cloudflare plans, and Workers Free includes mTLS for Workers. Current Workers Free limits are 100,000 requests/day and 10 ms CPU per request. This Worker is intentionally small; the CPU budget still needs a live Cloudflare measurement. Official references: https://developers.cloudflare.com/api-shield/security/mtls/ ; https://developers.cloudflare.com/ssl/client-certificates/client-certificate-variables/ ; https://developers.cloudflare.com/workers/platform/limits/ ; https://www.cloudflare.com/plans/developer-platform-pricing/.

**Deployment is not complete.** The Worker has no route or zone configured, wrangler.toml contains a staging placeholder origin, no Cloudflare custom-domain/mTLS policy has been activated, and the origin has not been deployed or probed over the Internet. Cloudflare mTLS requires a dedicated custom hostname in a Cloudflare-managed zone. The feature branch is committed and pushed to origin; no Cloudflare Worker deployment, custom-domain route, DNS change, or hosted origin deployment was made.

Render Free services still sleep after idle time, have ephemeral filesystems, and do not provide private-service networking. The edge Worker solves the TLS identity handoff only; it does not make a sleeping Free origin reliable or provide durable custody/HSM. Render Free remains unsuitable for mainnet customer custody. The feature branch is committed and pushed to origin; no Render Blueprint, service or deployment was created.

## 4. Custody signer hard boundary

The Rust service exposes separate gateway and peer processes and a 2-of-3 threshold workflow. A successful Rust build is not proof of production key custody.

The peer daemon's production validation currently returns CUSTODY_PRODUCTION_HSM_KMS_UNPROVISIONED: there is no verified HSM or managed KMS adapter for wrapping custody shares. Do not remove or bypass this check, do not substitute an environment/file KEK in production, and do not create customer keys or sign mainnet transactions until a real non-exportable provider, durable state, peer isolation, and recovery ceremony are implemented and verified.

### Local Windows TPM candidate (read-only inventory)

The connected Windows host reports TPM 2.0 present, enabled, activated, ready and owned. Windows also reports RestartPending=true. No TPM provisioning, key generation, key deletion, PCR changes, clearing or restart was performed. Microsoft documents the Windows Platform Crypto Provider as a TPM-backed CNG key storage provider; TPM-generated non-exportable private keys can be used through provider operations without extracting the private key. This is a potential implementation route for one self-hosted peer, not a deployed custody service. It remains unimplemented and untested for WAYONES share wrapping. A single workstation TPM does not supply three independent signer peers, a high-availability failure domain, managed remote recovery, or an attestation/rotation service. Keep the production KMS/HSM refusal in place.

Google Cloud KMS Autokey currently advertises free usage for 100 active key versions and 10,000 cryptographic operations per month, but that allowance applies only to Autokey-created keys. Google's own billing documentation requires an active Cloud Billing account for Google Cloud services even when using Free Tier allowances. Therefore this is not a no-billing-account/no-financial-commitment option, and no Google Cloud project, billing account, Autokey folder, or key was created. References: https://docs.cloud.google.com/free/docs/free-cloud-features ; https://docs.cloud.google.com/billing/docs/how-to/manage-billing-account ; https://docs.cloud.google.com/kms/docs/enable-autokey .

Official Windows references: https://learn.microsoft.com/en-us/windows/security/information-protection/tpm/how-windows-uses-the-tpm ; https://learn.microsoft.com/en-us/windows/win32/seccertenroll/cng-key-storage-providers ; https://learn.microsoft.com/en-us/windows/security/information-protection/tpm/tpm-fundamentals .

The staging signer, when eventually exercised, must use newly generated test-only keys, testnet chain endpoints, separate gateway/attestor secrets, pinned peer identities, mutual TLS, an isolated durable state store, and no customer funds. Test secrets must never be copied from production.

## 5. Local verification performed

The latest complete verification after the Cloudflare edge-proxy implementation reported:
- npm run typecheck: passed.
- npm run typecheck:edge-worker: passed with strict mode and esModuleInterop.
- npm run build:edge-worker: succeeded; dist/policy-attestor-edge-worker.js approximately 6.0 KB.
- Attestor client/native-mTLS/HTTP/edge-proxy test group: 44 passed, 0 failed. This includes real native TLS socket cases (trusted SAN accepted; unapproved SAN and untrusted CA rejected), Worker certificate checks, origin envelope verification, caller-auth-header substitution rejection, and edge mode configuration tests.
- npm run build:attestor: succeeded; dist/attestor.js approximately 79.5 KB.
- npm run test:production-hardening: exit code 0 after the final caller-auth-header binding change; includes the prior custody, KYT, worker, deposit/withdrawal interlock, app-route and P2P test groups.
- Staging migration isolation test: 2 passed, 0 failed.
- Step 51 recovered ACL migration contract test: 5 passed, 0 failed.
- Disposable PostgreSQL 17 Step 51 ACL rehearsal: 1 passed, 0 failed; actual SQL applied to a temporary cluster. A changed SECURITY INVOKER target was rejected before any ACL mutation; the valid migration then applied and passed role ACL, idempotency, later nonce owner-only and complete_trade exclusion checks. The temporary cluster was stopped and removed.
- Full npm run test:pg17: 18 passed, 0 failed, 0 skipped. This includes the new Step 51 rehearsal, complete custody lifecycle, production migration reconciliation, P2P release interlocks, PublicAML/KYT credit gate, load/recovery, MFA/RLS, Stage 6 reorg and Stage 7 backup/restore.
- Additional 19 December verification on the current branch: `npm run typecheck` passed; the focused policy-attestor/edge-worker/deployment suite passed 23/23; `npm run build:edge-worker` succeeded (6.0 KB bundle); and `npm run test:production-hardening` exited 0. Its attestor/mTLS/edge-proxy group passed 44/44, custody Stage 6 group passed 23/23, UTXO group passed 9/9, signer-boundary group passed 5/5, PublicAML/KYT adversarial group passed 14/14, deposit-credit gate passed 4/4, P2P/financial release interlock group passed 18/18, and all remaining included groups passed with zero failures.
- Rust custody signer release tests: `cargo test --release --locked --manifest-path services/custody-signer/Cargo.toml` passed 12/12 tests (13.97 seconds), including 2-of-3 DKG, share refresh and repair, peer authentication/replay, durable restart recovery, adversarial gateway checks, real mutual-TLS socket BTC/TRON signing, and a regression test proving caller-supplied approval hints do not affect the signing-intent digest.
- Cross-language production-shaped signer E2E: `npm run test:custody-rust-e2e` passed 1/1 (26.87 seconds) using three live peer OS daemons, a gateway, real distributed DKG/refresh/repair, Node/Rust BIP-32 address parity, EVM policy-attested signing, exact-byte idempotent replay after gateway restart, peer-loss quorum failover, and recovery. This test initially exposed and then verified the fix for a TypeScript/Rust digest mismatch: Rust now matches the TypeScript canonical context and ignores caller-supplied approval hints; actual approver quorum, role, AAL2 timestamp and approval digest are enforced only by the separate signed `PolicyAuthorization`.
- Rust quality checks after formatting: `cargo fmt --check` passed; `cargo clippy --locked --all-targets` exited 0 with non-fatal warnings, including deprecated rustls ring-provider calls and existing argument-count/type-complexity/style lints. Release build succeeded; three rustls ring-provider deprecation warnings remain to be reviewed before the cryptographic provider is finalized.
- Full `npm run test:all` on 2026-12-19 exited 0. The 18 PostgreSQL 17 rehearsals self-skipped in this elevated Windows session because they require a standard non-admin token; retain the separately recorded non-elevated 18/18 rehearsal result and do not count this skipped run as a new PG17 pass.
- git diff --check: exit code 0; Git reported only line-ending conversion warnings.

These are local automated results. They do not substitute for a deployed Worker/origin mTLS handshake, testnet signer lifecycle, certificate-rotation/revocation rehearsal, or production failover testing.

## 6. Release blockers remaining

1. Step 51 ACL migration source inventory is closed with staging-only recovered-equivalent files; the original operator SQL remains unavailable byte-for-byte. Disposable PostgreSQL 17 rehearsal passed 1/1, verifying all eight SECURITY DEFINER signatures, Step 51 backend grants, idempotent reapply, later nonce owner-only hardening, and complete_trade exclusion. This does not establish full staging schema parity; keep existing staging read-only until a schema-matched staging target is established.
2. Keep the two reviewed identity-bound SECURITY DEFINER RPCs working; implement a private-schema or alternate RPC redesign only if it preserves RLS and presence behavior. Assess pg_net relocation only after verifying extension relocatability and all dependent jobs/functions.
3. Deploy the tested Cloudflare mTLS edge Worker and an isolated HTTPS attestor origin on the staging hostname; configure the managed mTLS CA, fail-closed route enforcement, Worker secret, independent origin certificate-fingerprint allowlist, and worker-to-origin HMAC; verify direct-origin bypass is impossible, then exercise certificate rotation and revocation. The code and local adversarial tests exist, but hosted edge/origin configuration is not deployed or verified.
4. Implement and independently verify a hardware-backed/non-exportable custody share KEK provider. The current production refusal is intentional.
5. Deploy signer gateway and peers in separate failure domains with durable state, peer-to-peer mTLS, pinned identities, backups, and recovery rehearsal.
6. Configure separate staging-only Supabase URL/service key, KYT credentials, attestor HMAC and Ed25519 keys, gateway HMAC, and client/server certificate material. No secrets are written in this document.
7. Run a complete testnet lifecycle against the deployed services: wallet provisioning, deposit observation, address and transaction KYT, credit interlock, withdrawal approval, signer quorum, broadcast, confirmation, reorg/replay recovery, and reconciliation.
8. Complete Didit production webhook/compliance configuration, monitoring, incident response, external security review, and owner operational sign-off.

**Release decision:** NOT MAINNET READY. Financial release gates remain closed. This document records preparation and blockers; it is not a production approval.

## 7. Live Render deployment refresh (2026-12-19, read-only)

- **Workspace/service:** `My Workspace`; Render service `wayones` (`srv-dc1eip942hec73a581n0`), `https://wayones.onrender.com`.
- **Current deployment:** branch `main`, live commit `445458fd1e053df2b6eb1213ad93d636576ac539` (deployed 2026-12-12); auto-deploy on commit; one instance; Singapore; Free plan; no HTTP health-check path configured. The production-hardening branch is not deployed, and pushing it does not change this service.
- **Service-level environment-variable names only (values were not read):** Didit API/application/workflow/webhook key names are present. `KYT_PROVIDER_NAME` and `KYT_SCREENING_API_URL` are present, but `KYT_SCREENING_API_KEY` is absent from the service-level list. No `CUSTODY_SIGNER_ENDPOINT`, signer HMAC/key-ID, or signer mTLS client/CA variable names are present in the service-level list. The Render tool's service-level listing does not include linked environment-group variables, so those must be checked separately before treating a key as definitively absent.
- **Legacy key exposure:** service-level environment-variable names still include BTC/EVM/LTC/TRON hot-wallet private-key variables and `wayones_deposit_hd_mnemonic`. Their values were not accessed. Do not remove them blindly: first complete address reconciliation and deploy/verify the non-exportable signer path, then remove legacy variables in a controlled rotation. The live `main` commit predates the current signer hardening branch.
- **Worker topology:** the workspace service inventory contains no dedicated WayOnes background-worker or cron-job service. The current WayOnes resource is a single Free web service; this is not a verified multi-peer signer/worker deployment.
- **Action:** no deploy, environment mutation, restart, secret read, or plan change was performed. Do not deploy this financial application to the current Free service as a mainnet release. The tested branch still needs the external signer, KYT, mTLS origin/edge, durable worker and independent failure-domain setup described above.
