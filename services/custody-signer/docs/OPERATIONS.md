# WAYONES 2-of-3 Custody Signer â€” Production Operations Guide

---

## 1. Runtime Isolation Topology

- **WAYONES Application Runtime (hosting not verified):** Never holds key shares or raw signing secrets; obtains cryptographically signed `SignedPolicyAuthorization` from an isolated Policy Attestor bound to verified PostgreSQL `onchain_kyt_screenings` and admin AAL2 approval records, reserves the operation durably in Supabase (`reserve_custody_signer_operation_v2` after `check_custody_signer_durable_state_ready()`), and calls `CUSTODY_SIGNER_ENDPOINT` (`https://.../sign`) over HTTPS + HMAC-SHA256. When routed through the Cloudflare Worker proxy, the app authenticates to Cloudflare Access with a service token and Workers VPC presents a dedicated mTLS client certificate to the private gateway; do not claim app-to-origin mTLS across an edge TLS termination.
- **Policy Attestor Key:** Isolated Ed25519 key (`CUSTODY_POLICY_ATTESTOR_KEY_ID` + `CUSTODY_POLICY_ATTESTOR_PRIVATE_KEY_HEX`) kept separate from client bundles and custody peer shares.
- **Gateway Process (`wayones-custody-signer gateway`):** Holds **ZERO** key shares (`ShareKek` never loaded). Enforces `CUSTODY_GATEWAY_CLIENT_SANS` mTLS SAN check, HMAC-SHA256 + `<=60s` timestamp drift, `keyId` allowlist, canonical intent digest, mandatory `SignedPolicyAuthorization` verification + `gateway_seen_attestations` replay lock, SQLite WAL idempotency/operation lock, 2-of-3 peer orchestration, and independent signed-tx reconstruction & verification.
- **Peer Daemons (`wayones-custody-signer peer` x 3):** Run on 3 separate physical/administrative hosts (`peer-1`, `peer-2`, `peer-3`). Each peer verifies Gateway mTLS SAN (`CUSTODY_EXPECTED_GATEWAY_TLS_SAN`), `"gateway"` caller role, Gateway Ed25519 RPC signature + `peer_seen_nonces` replay lock, re-verifies `SigningIntentContract` + `SignedPolicyAuthorization` (`CUSTODY_TRUSTED_ATTESTOR_PUBKEYS`) + `peer_seen_attestations` independently, loads only its own host-local sealed share through the configured `ShareProtectionProvider`, and retires any interrupted protocol sessions on startup. Production peers require `CUSTODY_SHARE_KEY_PROVIDER=pkcs11`, a build compiled with `--features pkcs11-hsm`, and a local PKCS#11 token whose non-exportable AES-256 key policy is verified at startup; file/env KEKs remain non-production only.

---

## 2. Required Environment Variables & Files

### On WAYONES Worker / Server
- `CUSTODY_SIGNER_ENDPOINT` (`https://.../sign`; use the Cloudflare Worker proxy URL when routing through Workers VPC)
- `CUSTODY_SIGNER_HMAC_SECRET` (`>= 32` chars)
- `CUSTODY_SIGNER_KEY_ID`
- `CUSTODY_SIGNER_ACCESS_CLIENT_ID` + `CUSTODY_SIGNER_ACCESS_CLIENT_SECRET` (optional pair; set both when the proxy hostname is protected by Cloudflare Access Service Auth; the app sends them to Access and the proxy does not forward them to the native gateway)
- `CUSTODY_REQUIRE_DURABLE_STORE=true` (mandatory in `NODE_ENV=production`)
- `CUSTODY_REQUIRE_POLICY_ATTESTATION=true` (mandatory in `NODE_ENV=production`)
- `CUSTODY_POLICY_ATTESTOR_KEY_ID` & `CUSTODY_POLICY_ATTESTOR_PRIVATE_KEY_HEX` (configured only on trusted server/attestor boundary)

### On Gateway Host
- `CUSTODY_ENV=production` (forbids HTTP loopback, forbids `:memory:` DB, requires TLS + mTLS CA)
- `CUSTODY_GATEWAY_LISTEN=0.0.0.0:9443`
- `CUSTODY_SIGNER_HMAC_SECRET`
- `CUSTODY_GATEWAY_ED25519_KEY_FILE` (or `CUSTODY_GATEWAY_ED25519_KEY_HEX`)
- `CUSTODY_TRUSTED_ATTESTOR_PUBKEYS=<keyId>=<ed25519_pub_hex>,...`
- `CUSTODY_REVOKED_ATTESTATIONS` (optional comma-separated revoked attestation IDs)
- `CUSTODY_ALLOWED_KEY_IDS`
- `CUSTODY_THRESHOLD=2`
- `CUSTODY_PEER_ENDPOINTS=1=https://peer1...:9443|<ed_pk>|<box_pk>|peer-1.custody.internal,2=...,3=...`
- `CUSTODY_GATEWAY_CLIENT_SANS=wayones-app.internal`
- `CUSTODY_GATEWAY_STATE_DB=/var/lib/wayones-signer/gateway-state.db`
- `CUSTODY_GATEWAY_TLS_CERT_PEM`, `CUSTODY_GATEWAY_TLS_KEY_PEM`, `CUSTODY_GATEWAY_TLS_CLIENT_CA_PEM`
- `CUSTODY_PEER_CA_CERT_PEM`, `CUSTODY_PEER_CLIENT_IDENTITY_PEM`

### On Each Peer Host (`N = 1, 2, 3`)
- `CUSTODY_ENV=production`
- `CUSTODY_PEER_INDEX=<N>`
- `CUSTODY_PEER_LISTEN=0.0.0.0:9443`
- `CUSTODY_PEER_ED25519_KEY_FILE=/etc/wayones/custody-signer/peer-<N>-credentials/peer-ed25519.hex` and `CUSTODY_PEER_BOX_PRIVKEY_FILE=/etc/wayones/custody-signer/peer-<N>-credentials/peer-box-private.hex`. Production requires these file sources; `CUSTODY_PEER_ED25519_KEY_HEX` and `CUSTODY_PEER_BOX_PRIVKEY_HEX` are rejected. Each file must be a regular non-symlink file owned by the peer service UID, mode 0400. The credentials directory is outside the writable `StateDirectory`, at `/etc/wayones/custody-signer/peer-<N>-credentials`, root-owned `root:wayones-signer` mode 0750. The signer can read its credentials but cannot rename, replace, or modify the directory or files. Parent directories must be root-owned and not group/other-writable. The reader uses bounded reads and Linux `O_NOFOLLOW`.
- `CUSTODY_TRUSTED_GATEWAY_PUBKEY_HEX` & `CUSTODY_EXPECTED_GATEWAY_TLS_SAN=gateway.custody.internal`
- `CUSTODY_PEER_DIRECTORY=1=https://...|ed_pk|box_pk|peer-1.custody.internal,2=...,3=...`
- `CUSTODY_TRUSTED_ATTESTOR_PUBKEYS=<keyId>=<ed25519_pub_hex>,...`
- `CUSTODY_REVOKED_ATTESTATIONS` (optional)
- `CUSTODY_ALLOWED_KEY_IDS`
- `CUSTODY_PEER_SHARE_DIR=/var/lib/wayones-peer-peer-<N>/shares`
- `CUSTODY_PEER_STATE_DB=/var/lib/wayones-peer-peer-<N>/peer-state.db`
- Share replacement uses a persistent same-directory sidecar lock named `.<share-filename>.replace.lock` to serialize the expected-digest check and atomic replacement across signer processes. Keep the share directory service-owned and non-writable by untrusted users; do not delete or replace sidecar lock files while any signer process may be running. Use a local filesystem with verified OS advisory-lock semantics; do not assume a network filesystem provides equivalent locking behavior. Sidecar files contain no share secret and may be recreated only during a fully stopped, controlled maintenance window.
- `CUSTODY_SHARE_KEY_PROVIDER=pkcs11` (mandatory for production peer)
- `WAYONES_PKCS11_MODULE` (PKCS#11 provider library path)
- `WAYONES_PKCS11_TOKEN_LABEL` and `WAYONES_PKCS11_TOKEN_SERIAL` (exact token identity; exactly one token must match)
- `WAYONES_PKCS11_USER_PIN_FILE` is mandatory in production and is set by systemd `LoadCredential` to `%d/pkcs11-user-pin`. The production peer rejects `WAYONES_PKCS11_USER_PIN` and rejects a PIN-file override in the peer environment file. The original root-owned PIN file is mode 0600; systemd's runtime credential may be mode 0400. Never commit a PIN or put it in CLI arguments.
- `WAYONES_PKCS11_KEY_OBJECTS_JSON` (required JSON array of `[logical_key_id, object_id_hex]` pairs; must map every `CUSTODY_ALLOWED_KEY_IDS` entry exactly once, with a distinct pre-provisioned object ID per logical key; example: `[["usdt-mainnet","01020304"],["btc-mainnet","05060708"]]`)
- Every referenced object must be a pre-provisioned AES-256 secret key generated independently inside that peer's token; never import or clone the same AES key material under multiple IDs. Each must be sensitive, non-extractable, always-sensitive, never-extractable, and permit AES-GCM encrypt/decrypt. The provider rejects duplicate logical IDs, duplicate object IDs, missing/extra mappings, ambiguous object matches, or any object whose policy cannot be proven. The disposable-token integration test must also prove cross-key ciphertext cannot be decrypted by another mapped object.
- Build command: `cargo build --release --locked --features pkcs11-hsm`; do not start production with the default feature set.
- `CUSTODY_PEER_KEK_FILE` is forbidden in production. Production gateway identity keys also require `_FILE` sources; inline `_HEX` values are rejected by the shared secret loader. Each secret file must be service-UID-owned, mode 0400, non-symlink, at most 4096 bytes, and located under canonical root/service-owned non-group/other-writable parent directories.
- `CUSTODY_PEER_TLS_CERT_PEM`, `CUSTODY_PEER_TLS_KEY_PEM`, `CUSTODY_PEER_TLS_CLIENT_CA_PEM`
- The peer TLS private-key file must be a canonical, non-symlink regular file owned by the signer service UID with exact mode `0400`; peer preflight rejects `0600` and other modes. Keep the certificate and client-CA files public/read-only, and keep their parent directories root- or service-owned and non-writable by untrusted users.

---

## 3. Health Monitoring & Alerts

- `GET /healthz` on Gateway verifies `verify_audit_chain()` integrity (`prev_hash -> entry_hash`) without exposing secrets or shares.
- `GET /healthz` on each Peer returns HTTP `200` only when the share-protection backend health check and durable audit-chain integrity check both pass; otherwise it returns HTTP `503` with coarse `unavailable` / `failed` states only. With PKCS#11, the live check locks the token session and runs an ephemeral AES-256-GCM round-trip for every mapped key using a fresh token-generated nonce. It never returns token errors, object IDs, PIN state, key material, or database diagnostics.
- Configure the infrastructure monitor to probe each peer's `/healthz` over authenticated mTLS and alert on any non-200 response. In production, an absent verified client certificate is rejected with HTTP `401` before any HSM operation, preventing unauthenticated health-probe floods from exhausting token operations. Treat a peer that is unhealthy or unreachable as unavailable; the gateway's existing 2-of-3 quorum requirement must not be relaxed to compensate. Avoid excessive probe frequency because health checks perform real token operations and serialize on the PKCS#11 session mutex; a 30-60 second interval is a reasonable initial operational setting, subject to validation against the selected token's latency and vendor limits.
- Monitor: HTTP `401/403` bursts on `/sign` or peers (mTLS SAN mismatch / Ed25519 invalid / attestation rejected), `409` idempotency/nonce/attestation replay spikes, `502` peer quorum degradation, and Supabase `custody_signer_operations` stuck `RESERVED` rows (`retire_interrupted_custody_signer_operations()`).

### PKCS#11 production gate (important)

The peer startup path now selects the PKCS#11 provider only when `CUSTODY_ENV=production` and `CUSTODY_SHARE_KEY_PROVIDER=pkcs11`. Configuration validation rejects the unprovisioned provider and rejects production builds without the feature. Before the peer serves traffic, `Pkcs11ShareProtection::from_env(allowed_key_ids)` must load the module, match exactly one token by label and serial, authenticate, and locate exactly one AES-256 object for every configured logical key ID. Each object is independently checked for sensitivity, non-extractability, always-sensitive, never-extractable, and AES-GCM encrypt/decrypt policy. Before the peer binds its listener, startup also performs an ephemeral AES-256-GCM encrypt/decrypt round-trip with every mapped object using a fresh token-generated nonce; any unsupported mechanism, operation failure, invalid tag length, or plaintext mismatch aborts startup. The probe creates no HSM objects and persists no test data. Object IDs must be unique and every allowed logical key must have exactly one mapping; any missing, extra, duplicate, ambiguous, or policy-invalid object aborts startup.

This is a provider integration, not evidence that any production HSM is currently provisioned. The ignored PKCS#11 round-trip test must be run against a disposable token with multiple test objects, including a cross-key decrypt rejection check.

**Linux production process guard:** `CUSTODY_ENV=production` is accepted only on Linux. Before reading production credentials, the binary sets `RLIMIT_CORE` to zero, disables Linux process dumpability with `PR_SET_DUMPABLE=0`, and sets `umask(0077)`. Startup aborts if either kernel protection fails. These controls do not disable privileged kernel-level memory acquisition, swap, hypervisor snapshots, or administrator debugging; host-level controls remain mandatory. Windows/macOS builds are for development/testing only and fail closed in production mode.

**Security boundary:** PKCS#11 protects the at-rest share-encryption key (KEK); it does not perform DKLS23 threshold signing inside the token. The peer decrypts its own sealed DKLS23 share into process memory for protocol operations, and the returned plaintext buffer is zeroized on drop. Therefore, do not describe the DKLS23 signing share itself as HSM-non-exportable. Production peer hosts must be isolated and access-controlled, disable core dumps and memory dumps, protect swap/page files, restrict debugger/administrator access, and use a secret manager for the token PIN. This memory-residency boundary must be accepted in the peer threat model before mainnet enablement. Each peer must have its own token/object provisioning and independently controlled PIN; never copy peer HSM object mappings or PINs between hosts. A Cloudflare Worker/Durable Object is not a PKCS#11 token and cannot replace the isolated peer host.

### Non-mutating peer host preflight

The systemd unit runs `peer --preflight` automatically as `ExecStartPre`, using the exact production service account, `EnvironmentFile`, and `LoadCredential` context that the daemon will receive. This mode applies the production process protections, validates the production peer configuration and identities, initializes the configured PKCS#11 token, performs an ephemeral AES-GCM health round-trip for every mapped logical key, and checks that the share directory, state directory, existing state DB (if present), and TLS certificate/key/CA files use absolute paths with no symlinked parent components; private directories and private files must be owned by the service UID and have no group/other permissions. It prints only a coarse pass result and party index.

`peer --preflight` exits without opening or migrating the SQLite state DB, starting a listener, creating HSM objects, writing share data, or changing the signing pause. A missing state DB is allowed because the normal peer startup creates it after preflight. A failed preflight prevents the systemd unit from starting; do not weaken file permissions or switch to a software KEK to make it pass. The actual peer startup performs its own startup checks again. This preflight does not validate remote network reachability, certificate-chain trust against a live gateway, a complete DKLs23 ceremony, or real 2-of-3 signing. Those remain separate release gates.

Do not run the preflight by putting PINs or private keys on a command line. Use the systemd unit so its protected credential is injected through `LoadCredential`.

### Linux peer service hardening

The example unit is `deploy/systemd/wayones-custody-peer@.service`. It runs the peer as an unprivileged `wayones-signer` account, uses a private state directory, applies a restrictive umask and core-dump limit, and enables systemd filesystem, kernel, namespace, and address-family restrictions. It intentionally keeps `PrivateDevices=no` so the configured PKCS#11 device remains visible; constrain the device separately with host udev ownership/permissions and a dedicated `wayones-hsm` group. Do not enable `PrivateDevices=yes` unless the exact HSM device is explicitly made available and verified.

For each peer host, provision `/etc/wayones/custody-signer/<instance>.env` (root-owned, readable only by the service account as required, no PIN values) and `/etc/wayones/credentials/<instance>-pkcs11-pin` (root-owned mode 0600). The unit uses systemd `LoadCredential` and sets `WAYONES_PKCS11_USER_PIN_FILE` to the protected per-service credential copy. Configure the environment file's `CUSTODY_PEER_SHARE_DIR` and `CUSTODY_PEER_STATE_DB` under `/var/lib/wayones-peer-<instance>/`; keep peer indexes, keys, certificates, and endpoints unique to that peer. Install the binary as a regular, non-symlink file at `/opt/wayones/bin/wayones-custody-signer`, owned by `root:wayones-signer` with exact mode `0750` (for example, `chown root:wayones-signer ... && chmod 0750 ...`). The host verifier enforces this so the unprivileged service can execute the binary without granting write access. Create the `wayones-signer` account and `wayones-hsm` group, and grant only the required HSM device access.

The unit requires a systemd version supporting `LoadCredential`, `ProtectProc`, and `ProcSubset` (systemd 247+). Validate on the actual Linux distribution with `systemd-analyze verify` and `systemd-analyze security`, then test service startup, HSM access, restart behavior, and a complete 2-of-3 signing rehearsal before production. This template is not yet validated on a live Linux host or token.

### TLS identity and trust separation

Do not reuse one certificate/key pair or CA trust root across these four distinct mTLS roles:

- **Peer server identity:** each peer has a unique DNS SAN (for example, peer-1.custody.example) and serverAuth EKU. Its chain is issued by the peer-server CA; the native gateway trusts that CA through CUSTODY_PEER_CA_CERT_PEM.
- **Gateway-to-peer client identity:** the native Rust gateway has its own client certificate with DNS SAN gateway.custody.internal and clientAuth EKU. It is issued by the gateway-to-peer client CA; each peer trusts that CA through CUSTODY_PEER_TLS_CLIENT_CA_PEM. The gateway presents the combined certificate/private-key PEM through CUSTODY_PEER_CLIENT_IDENTITY_PEM.
- **Gateway server identity:** the native gateway has a separate server certificate with DNS SAN gateway.custody.internal and serverAuth EKU. The Cloudflare Workers VPC Service validates it against a separate gateway-server CA and the configured hostname.
- **Cloudflare Worker client identity:** the VPC Service presents a separate client certificate with a SAN explicitly allowed by CUSTODY_GATEWAY_CLIENT_SANS and clientAuth EKU. The native gateway trusts its issuer through CUSTODY_GATEWAY_TLS_CLIENT_CA_PEM. Use a separate worker-client CA; this is not the gateway-to-peer client CA.

Each role's private key must be generated and retained on the host or managed platform that uses it. The peer CSR script below provisions only peer server identities. Gateway server and gateway-to-peer client CSRs can be generated on the native gateway host with the separate gateway CSR provisioner below. The Cloudflare Worker client identity must be created and managed as a separate VPC client certificate and issued by the worker-client CA. Do not improvise a shared CA or copy private keys between roles.

#### Gateway host CSR generation (no local CA)

After the native gateway host has its locked `wayones-signer` account and root-owned `/etc/wayones/custody-signer` parent directory, run the root-owned release script on that gateway host:

    sudo /path/to/root-owned-release/services/custody-signer/deploy/scripts/provision-wayones-gateway-tls-csrs.sh gateway.custody.internal gateway.custody.internal

The script creates two independent P-256 keypairs and CSRs: a serverAuth CSR for the gateway HTTPS listener, and a clientAuth CSR for the gateway's outbound connections to peers. Both CSRs contain the supplied DNS SAN; the private keys stay on the gateway host as service-owned mode 0400 under the root-owned mode-0750 directory `/etc/wayones/custody-signer/gateway-credentials`. Only the CSRs may be submitted to their respective offline CAs:

- `gateway-server.csr` â†’ gateway-server CA; returned certificate must have serverAuth EKU and the gateway server DNS SAN.
- `gateway-peer-client.csr` â†’ gateway-to-peer client CA; returned certificate must have clientAuth EKU and the SAN expected by peer configuration.

This script creates no CA and signs no certificates. It does not create the Cloudflare Worker client certificate.

#### Gateway certificate installation (after separate CA issuance)

On the gateway host, stage six CA-returned public files as root-owned mode 0440 files: the two leaf-first gateway certificate chains and their issuing CA bundles, plus the separate Worker-client CA and peer-server CA bundles. All four trust roots must be independent. Then run the root-owned installer from the trusted release tree:

```sh
sudo /path/to/root-owned-release/services/custody-signer/deploy/scripts/install-wayones-gateway-tls-certificates.sh \
  gateway.custody.internal gateway.custody.internal \
  /root/wayones-pki/gateway-server-chain.pem \
  /root/wayones-pki/gateway-server-ca.pem \
  /root/wayones-pki/gateway-peer-client-chain.pem \
  /root/wayones-pki/gateway-peer-client-ca.pem \
  /root/wayones-pki/worker-client-ca.pem \
  /root/wayones-pki/peer-server-ca.pem
```

The installer requires the two host-local private keys created by the CSR step plus the separately issued Worker-client CA and peer-server CA bundles (all four CA roots must remain distinct). It verifies every CA bundle member has CA:TRUE and keyCertSign and verifies each CA certificate chain and expiry, verifies each leaf's explicit DNS SAN and required EKU, verifies the chain for the relevant TLS purpose and hostname, and matches each leaf public key to its corresponding private key. It refuses overwrite and publishes all installed artifacts with one directory rename. The combined gateway-to-peer identity PEM is service-owned mode 0400 inside the root-owned mode-0750 credential directory; the certificate and public CA files are root:wayones-signer mode 0440. It never prints private key material and never starts the service.

After installation, set:
- CUSTODY_GATEWAY_TLS_CERT_PEM=/etc/wayones/custody-signer/gateway-credentials/tls/gateway-server-chain.pem
- CUSTODY_GATEWAY_TLS_KEY_PEM=/etc/wayones/custody-signer/gateway-credentials/gateway-server-key.pem
- CUSTODY_PEER_CLIENT_IDENTITY_PEM=/etc/wayones/custody-signer/gateway-credentials/tls/gateway-peer-client-identity.pem
- CUSTODY_GATEWAY_TLS_CLIENT_CA_PEM=/etc/wayones/custody-signer/gateway-credentials/tls/worker-client-ca.pem
- CUSTODY_PEER_CA_CERT_PEM=/etc/wayones/custody-signer/gateway-credentials/tls/peer-server-ca.pem

The gateway-server CA bundle is delivered to the Cloudflare VPC Service as its trust anchor. The gateway-to-peer client CA bundle is installed for peer-side CUSTODY_PEER_TLS_CLIENT_CA_PEM. The Worker-client CA is installed as CUSTODY_GATEWAY_TLS_CLIENT_CA_PEM and the peer-server CA as CUSTODY_PEER_CA_CERT_PEM. These four trust roots are not interchangeable. Do not start the gateway or peers until the independent peer-server and Worker-client trust roots, runtime configuration, and gateway preflight are also verified.

### Peer TLS CSR and certificate installation (no local CA)

After the identity provisioner has created the peer's service account and private credentials directory, install the two public trust roots on each peer host before running the peer service installer. Transfer only the public gateway-to-peer client CA output from the gateway and the independently issued peer-server CA. Stage both as root-owned mode 0440 files, then run the following root-owned release script:

sudo /path/to/root-owned-release/services/custody-signer/deploy/scripts/install-wayones-peer-tls-trust-roots.sh /root/wayones-pki/gateway-peer-client-ca.pem /root/wayones-pki/peer-server-ca.pem

The helper validates every certificate in both CA bundles, including CA:TRUE, keyCertSign, chain and expiry, and rejects any shared X.509 fingerprint between the two trust roles, and atomically creates /etc/wayones/custody-signer/tls as root:wayones-signer mode 0750, with root-owned mode-0644 gateway-client-ca.pem and peer-server-ca.pem. This directory ownership and mode intentionally match the peer installer and allow the unprivileged signer to traverse the directory while keeping the CA files non-writable. It refuses to overwrite an existing TLS directory. The peer leaf server chain can then be installed at the peer-specific path documented below. Do not transfer the gateway's combined client identity or any private key to a peer.
After the identity provisioner has created the peer's service account and private credentials directory, run the root-owned release script on that peer host:

    sudo /path/to/root-owned-release/services/custody-signer/deploy/scripts/provision-wayones-peer-tls-csr.sh peer-1 peer-1.custody.example

Use the exact DNS hostname that will be configured for that peer endpoint. The script generates a P-256 TLS server key inside /run (tmpfs), creates a CSR containing that DNS SAN and serverAuth EKU, then installs the private key at /etc/wayones/custody-signer/peer-1-credentials/tls/peer-tls-key.pem as wayones-signer:wayones-signer mode 0400. The public CSR is stored beside it at credentials/tls/peer-tls.csr; only the CSR may leave the peer host. The script refuses overwrite, wildcard SANs, non-root-owned release paths, and non-tmpfs temporary storage. It does not create or use a CA, sign a certificate, or export the private key.

Submit the CSR to the independently controlled offline peer-server CA. The returned PEM file must contain the leaf server certificate first, followed by any intermediate certificates (do not append the root). The certificate must contain the requested DNS SAN and serverAuth EKU. Install the files with these exact locations and permissions:

- Peer leaf + intermediate chain: /etc/wayones/custody-signer/tls/peer-1-server-chain.pem, owner root:wayones-signer, mode 0640.
- Peer-server CA trust anchor: /etc/wayones/custody-signer/tls/peer-server-ca.pem, owner root:root, mode 0644.
- Gateway-to-peer client CA trust anchor: /etc/wayones/custody-signer/tls/gateway-client-ca.pem, owner root:root, mode 0644. This CA issues only the native Rust gateway's client certificate used when the gateway connects to peers. Do not use it for the Cloudflare Worker certificate.

The peer environment file must contain each of these exact path assignments once, plus the peer's DNS SAN and the gateway's expected TLS SAN. The `gateway-client-ca.pem` file below is specifically the trust anchor for the gateway-to-peer client certificate:

    CUSTODY_PEER_TLS_CERT_PEM=/etc/wayones/custody-signer/tls/peer-1-server-chain.pem
    CUSTODY_PEER_TLS_KEY_PEM=/etc/wayones/custody-signer/peer-1-credentials/tls/peer-tls-key.pem
    CUSTODY_PEER_TLS_CLIENT_CA_PEM=/etc/wayones/custody-signer/tls/gateway-client-ca.pem
    CUSTODY_PEER_TLS_SERVER_CA_PEM=/etc/wayones/custody-signer/tls/peer-server-ca.pem
    CUSTODY_PEER_PUBLIC_TLS_SAN=peer-1.custody.example
    CUSTODY_EXPECTED_GATEWAY_TLS_SAN=gateway.custody.internal

The installer validates both trust anchors' CA and certificate-signing constraints, verifies the peer certificate's DNS SAN, chain and serverAuth purpose, and compares the certificate public key to the host-local private key. It rejects missing, symlinked, wrongly owned, or wrongly permissioned files and does not start the service.

**Required per-peer execution order:** (1) run `provision-wayones-peer-identity.sh` to create the locked service account and host-local Ed25519/X25519 identity; (2) run `install-wayones-peer-tls-trust-roots.sh` with the two distinct public CA bundles; (3) run `provision-wayones-peer-tls-csr.sh`, submit only its CSR to the independently controlled peer-server CA, and install the issued leaf/intermediate chain at the exact path above; (4) create the peer environment file with the exact peer index, TLS paths, SANs, PKCS#11 token/object mapping and no PIN; separately provision `/etc/wayones/credentials/<instance>-pkcs11-pin` as root-owned mode 0600; (5) run `install-wayones-custody-peer.sh <instance> <release-binary> <hsm-device>`. The installer performs a read-only host preflight and installs the binary/unit but never enables or starts the service. Keep activation blocked until independent HSM provisioning, witnessed DKLs23 key ceremony, and release approval are complete. Never put the PIN in command-line arguments or shell history. The Cloudflare Worker-to-gateway VPC client certificate is a separate identity: issue it from a separate worker-client CA and configure that CA as `CUSTODY_GATEWAY_TLS_CLIENT_CA_PEM` on the native gateway. The gateway's own server certificate must be issued from a separate gateway-server CA trusted by the Cloudflare VPC Service. Never reuse the peer-server, gateway-to-peer client, gateway-server, or Worker-client private keys across roles. The root CA private key and Cloudflare Worker client private key are never created by the peer CSR script. Do not use one peer's CSR, key, certificate, or identity on another peer.

### Read-only Linux host verifier

The script deploy/scripts/wayones-peer-host-preflight.sh is a root-run, read-only host check for peer-1, peer-2, or peer-3. Invoke it on the actual peer host with the peer environment file, systemd PIN credential file, and exact HSM device path:

    sudo /opt/wayones/bin/wayones-peer-host-preflight.sh peer-1 /etc/wayones/custody-signer/peer-1.env /etc/wayones/credentials/peer-1-pkcs11-pin /dev/<vendor-hsm-device>

Install the script at that path from this repository's deploy/scripts/ directory using install -o root -g root -m 0755. Keep the systemd unit installed at /etc/systemd/system/wayones-custody-peer@.service. The verifier checks Linux/root execution, canonical absolute paths without symlink components, systemd 247+, service and HSM groups, the unit's explicit HSM supplementary-group grant, root-owned configuration and binary, mode-0600 environment and PIN credential files, absence of inline PIN variables, the HSM device's presence and restrictive root/group device permissions, the systemd LoadCredential and ExecStartPre boundaries, and systemd-analyze verify. It binds the supplied environment and PIN credential paths to the selected peer instance (peer-1, peer-2, or peer-3), requires each critical systemd directive exactly once, checks the effective template fragment, rejects all systemd drop-in overrides for the selected instance, and confirms the effective service user and group. It does not source or print the environment file, read the PIN contents, access token objects, create files, enable/start services, or perform signing. Its success is only a static host prerequisite check; it does not prove PKCS#11 authentication, token policy, live mTLS, DKLs23 ceremony, or 2-of-3 signing. Run the binary's own peer --preflight through systemd after provisioning; retain the independent release gates.


### PKCS#11 wrapping-key object policy (production requirement)

Every configured `WAYONES_PKCS11_KEY_OBJECTS_JSON` mapping must resolve to exactly one pre-provisioned AES-256 secret-key object on the expected token. Startup now fails closed unless the token reports all of the following:

- `CKA_CLASS=CKO_SECRET_KEY`, `CKA_KEY_TYPE=CKK_AES`, and `CKA_VALUE_LEN=32`.
- `CKA_SENSITIVE=true`, `CKA_EXTRACTABLE=false`, `CKA_ALWAYS_SENSITIVE=true`, and `CKA_NEVER_EXTRACTABLE=true`.
- `CKA_TOKEN=true` (persistent token object) and `CKA_PRIVATE=true`.
- `CKA_MODIFIABLE=false` and `CKA_COPYABLE=false`.
- `CKA_ENCRYPT=true`, `CKA_DECRYPT=true`, and `CKA_ALLOWED_MECHANISMS` contains AES-GCM only.

Missing, unsupported, or broader mechanism-policy attributes are rejected; do not weaken the checks to accommodate a token that cannot prove the policy. The startup self-test also performs an authenticated AES-GCM round trip using ephemeral probe data before the listener binds. No key objects are created, changed, or exported by startup.

These checks validate attributes exposed by the PKCS#11 provider; they do not independently prove tamper resistance, physical security, firmware integrity, vendor certification, backup/recovery properties, or isolation between separate physical peer tokens. Those require vendor documentation and an on-device acceptance ceremony. Use a separate token and independently generated wrapping key for each peer; never clone or reuse a peer's HSM wrapping key.


## Peer hardware inventory and ceremony evidence gate

Before any production DKG, complete `PEER-INVENTORY-AND-CEREMONY-EVIDENCE.md`. Validate the protected inventory with `npm run validate:custody-peer-inventory -- <path>`. The validator requires three unique token serials, independent provider/account references and failure domains, unique host/mTLS/RPC/verifying-share fingerprints, correct party/SAN binding, timestamped evidence references, and distinct operator/witness references. Structural validity does not authenticate hardware or signatures and does not replace independent review.

## Peer token identity and isolation audit (2026-12-28)

The peer PKCS#11 initialization path was reviewed against the peer configuration and mTLS identity boundaries.

Verified in code:
- Token selection enumerates all token-present slots and requires an exact match on both `WAYONES_PKCS11_TOKEN_LABEL` and `WAYONES_PKCS11_TOKEN_SERIAL`; it rejects zero or multiple matches. Slot numbers are not treated as stable identity.
- Every configured logical key ID must map exactly once; duplicate/empty logical IDs, missing mappings, empty/oversized object IDs, and reused object IDs are rejected before token lookup.
- Each mapped object must resolve to exactly one AES-256 secret-key object and pass the persistent/private/immutable/non-copyable/AES-GCM-only policy checks before startup.
- Production peer configuration requires the exact 1/2/3 peer directory and distinct Ed25519 and box public keys; peer index zero and duplicate peer indices are rejected by the endpoint parser/config validation.
- Production gateway calls require a verified client certificate, configured expected gateway SAN, gateway caller role, and signed RPC envelope. This authenticates the gateway role; it is not evidence that the three peer hosts or HSM tokens are independently controlled.

Isolation limitation / provisioning gate:
- The local process can verify its configured token serial, but cannot prove that peer-1, peer-2, and peer-3 have different physical devices unless an independently reviewed peer inventory/attestation records all three serials and binds each serial to its peer index.
- Reusing the same token serial and copied peer configuration on separate hosts is not prevented by a distributed inventory check in the current code. Do not claim independent HSM custody until all three token serials are collected during provisioning, compared for uniqueness, and recorded in the controlled key-ceremony evidence.
- PKCS#11 serial/label values are vendor-reported identifiers; their uniqueness/authenticity and tamper resistance must be confirmed against the physical token vendor and hardware.
- Gateway mTLS SAN binding is not a substitute for peer host identity attestation. Peer key distinctness in config does not prove distinct operators, networks, machines, or hardware.
- No token was connected or queried during this source audit. The hardware integration test remains the only way to prove the vendor's actual attribute/mechanism behavior.

Decision: source-level token selection and per-key mapping checks are present; cross-peer physical-token independence remains UNVERIFIED and blocks production key ceremony and mainnet signing.


## Peer-index binding and production PIN source enforcement (2026-12-28)

Each production peer environment file must contain exactly its assigned party binding:
- peer-1: `WAYONES_PKCS11_PEER_INDEX=1`
- peer-2: `WAYONES_PKCS11_PEER_INDEX=2`
- peer-3: `WAYONES_PKCS11_PEER_INDEX=3`

At peer startup, the signer compares this value to the configured DKLS party index and fails closed if it is missing, malformed, outside 1..3, or mismatched. Production peer startup also rejects the plaintext `WAYONES_PKCS11_USER_PIN` environment variable; the PIN must arrive through the systemd LoadCredential file. The Linux host preflight verifies the exact peer-index binding in the selected peer's environment file before service installation/activation.

This is a configuration consistency guard, not cryptographic hardware attestation. Copying a complete peer environment to another machine can still copy the party index; independent physical host/token ownership must be proven by the provisioning inventory and ceremony. The separate import/maintenance command path is not changed by this peer-daemon-specific guard and must continue to be operated under controlled credential handling.


### Read-only native gateway preflight

After installing the gateway certificate artifacts and configuring all four distinct trust roles, run the gateway binary with its production environment and the gateway --preflight arguments. The preflight checks absolute non-symlink paths, protected parent directories, exact 0440 permissions for public certificate/CA files, and service-owned exact 0400 permissions for the gateway server key and combined gateway-to-peer identity. It requires both the Worker-client CA and peer-server CA separately. It does not open the state database, bind the listener, or start the service. It does not cryptographically validate certificate contents; the installer and TLS stack perform certificate-chain/purpose checks.

## Cloudflare VPC origin configuration preflight (2026-12-28)

Before creating a Workers VPC connectivity service for the custody gateway, prepare a non-secret JSON manifest and run:

    node scripts/validate-cloudflare-custody-vpc-config.mjs <config.json>

The local contract requires the configured gateway hostname and HTTPS port to match the actual gateway listener, a private resolver/tunnel network, service type `http` with `https_port` only (no `http_port`), `tls_settings.cert_verification_mode=verify_full`, a Cloudflare custom CA resource ID explicitly labelled `gateway-server-ca`, and a distinct Cloudflare Worker-client mTLS certificate resource ID explicitly labelled `cloudflare-worker-client-mtls`. The service's CA and client-certificate references must match those IDs. The manifest must not contain PEM or private-key material.

Cloudflare's API schema names the TLS fields `cert_verification_mode`, `certificate_authority`, and `client_certificate`; `verify_full` is the full origin certificate/hostname verification mode. The certificate resource IDs in the example are placeholders only. A successful local validation does not verify that those IDs exist or that a certificate chain, live origin, or mTLS handshake works. Complete a read-only Cloudflare inventory and a live authenticated end-to-end test after the gateway host and four independent CA roles have been provisioned. Do not create the VPC service until the real gateway SAN, endpoint, and certificate resource IDs are independently verified. The checker performs no Cloudflare API calls and changes no resources.


## Cloudflare certificate-resource inventory update (2026-12-28)

A read-only Cloudflare API inventory was performed across Primary, Peer1, Peer2, and Peer3. All four accounts returned zero Workers VPC connectivity services. Peer1, Peer2, and Peer3 returned zero mTLS certificate resources. Primary returned one `gateway_managed` CA resource and zero `custom` mTLS certificate resources. The managed Gateway CA is not the custody gateway-server CA and must not be used as the VPC custom origin trust anchor. No Cloudflare resource was created or modified.

The local VPC manifest validator now requires Cloudflare resource metadata to match the intended certificate roles: gateway-server trust resource `type=custom` and `ca=true`; Worker client identity `type=custom` and `ca=false`. It rejects Cloudflare-managed Gateway CA resources and rejects using a CA as the Worker leaf identity or a leaf as the gateway CA. These metadata checks still do not prove cryptographic issuance, hostname SAN, EKU, private-key custody, or a live handshake; those require certificate inspection and an end-to-end test.

### Production PKCS#11 hardware-slot check

When CUSTODY_ENV=production, startup now checks the selected token's PKCS#11 slot metadata and rejects the token unless CK_SLOT_INFO reports CKF_HW_SLOT (hardware_slot() == true). Non-production development may still use software tokens. This prevents a normally advertised software slot (for example, a SoftHSM slot) from being accepted as a production HSM by label/serial matching alone.

**Important limitation:** CKF_HW_SLOT is a PKCS#11 module/provider assertion, not cryptographic proof of a genuine device, secure firmware, supply-chain provenance, or vendor attestation. A malicious or misconfigured provider can lie. Production acceptance still requires independent vendor/device identity verification, firmware and security certification evidence, a controlled physical-token ceremony, and a live test with the selected hardware. Do not treat this check as HSM certification or as permission to enable real funds.

## Single-peer-per-host local binding (2026-12-28)

The native peer runtime uses a shared unprivileged Unix service account on each host. Because that account can read files owned by its own UID, multiple peer instances on one Linux host would not have independent filesystem confidentiality: one instance could read another instance's Ed25519/X25519 identity keys and TLS private key. Production provisioning therefore permits exactly one peer identity per host.

provision-wayones-peer-identity.sh <peer-1|peer-2|peer-3> now takes an exclusive flock lock on tmpfs and atomically creates /etc/wayones/custody-signer/peer-host-instance as root:root mode 0600. It refuses a different peer marker and also rejects pre-existing state or identity directories belonging to another peer. The peer TLS CSR provisioner, peer installer and read-only host preflight all require that marker to match their selected instance and enforce its owner/mode. The marker is intentionally not automatically removable or reassignable; host retirement/re-provisioning requires a controlled decommission and independent review, not a routine install override.

This is a local configuration guard, not cryptographic hardware attestation. It does not prevent a privileged operator from cloning a VM/disk image or manually copying the marker and keys. Continue to prove distinct physical/administrative hosts, independent failure domains, unique token serials and independent operators/witnesses through the protected peer inventory and witnessed ceremony. Never run peer-1, peer-2 and peer-3 services on the same host.


### Gateway-versus-peer host role binding (2026-12-28)

The host marker is a signer-role marker, not merely a peer number. The native gateway's `provision-wayones-gateway-tls-csrs.sh` claims the value `gateway` under the same exclusive tmpfs flock used by peer identity provisioning. It refuses a conflicting peer marker and pre-existing peer state/credential directories. Conversely, peer identity provisioning rejects an existing gateway credential directory and a gateway marker. Gateway certificate installation requires the gateway marker; peer trust-root installation accepts only peer-1/peer-2/peer-3. This prevents the shared `wayones-signer` UID on a host from spanning both gateway and peer credentials. Keep the gateway on its own independent host, separate from all three signer peers.

The marker prevents routine co-location and concurrent first-time role claims only. It is not anti-cloning or cryptographic host attestation; privileged disk/VM cloning and manual copying remain outside this local guard. A host decommission/reassignment must be a separately reviewed process. Do not delete or edit the marker to force an install.


### Native gateway Linux service installation (non-activating)

The native gateway now has its own systemd unit and static host preflight. It is a separate host role from all three peers. The gateway service account must be the locked `wayones-signer` user with primary group `wayones-signer`, shell `/usr/sbin/nologin`, and **no** `wayones-hsm` supplementary membership. It must not have access to peer share directories, peer identity credentials, or HSM devices.

On the dedicated gateway host, after the `gateway` host-role marker has been created by `provision-wayones-gateway-tls-csrs.sh` and all four distinct mTLS trust roles/certificates have been installed, prepare:
- `/etc/wayones/custody-signer/gateway.env`, root:root mode 0600. It must set `CUSTODY_ENV=production`, `CUSTODY_GATEWAY_LISTEN=0.0.0.0:9443`, `CUSTODY_GATEWAY_STATE_DB=/var/lib/wayones-signer/gateway-state.db`, `CUSTODY_THRESHOLD=2`, the three peer endpoints/public identities, trusted Policy Attestor public keys, allowed key IDs, allowed gateway client SANs, and the exact TLS/CA paths emitted above.
- `/etc/wayones/credentials/gateway-hmac-secret` and `/etc/wayones/credentials/gateway-ed25519-key`, both root:root mode 0600. The first contains the HMAC secret (at least 32 characters); the second contains the gateway Ed25519 seed in the format accepted by the Rust gateway. Never place either value or any `*_HEX`/secret `*_FILE` assignment in `gateway.env`.
- Use the exact installed TLS paths: gateway server chain and Worker-client CA from `gateway-credentials/tls`, gateway server key from `gateway-credentials`, peer-server CA from `gateway-credentials/tls`, and the gateway-to-peer combined client identity from `gateway-credentials/tls`.

The `wayones-custody-gateway.service` unit runs as the unprivileged gateway account, creates a mode-0700 persistent `/var/lib/wayones-signer` state directory, disables core dumps, uses strict systemd filesystem/kernel/process restrictions, and sets `PrivateDevices=true`. HMAC and gateway identity keys are delivered only with systemd `LoadCredential`; the runtime path is passed to the Rust secret loader through the unit's `%d` credential directory. The Rust `gateway --preflight` is the service's `ExecStartPre`, before the listener opens.

From the trusted root-owned release tree, run the installer with an absolute, root-owned, executable release binary:

```sh
sudo /path/to/root-owned-release/services/custody-signer/deploy/scripts/install-wayones-custody-gateway.sh /root/wayones-release/wayones-custody-signer
```

The installer installs the binary, read-only host verifier and pinned unit, runs `systemd-analyze verify`, reloads systemd metadata, and runs the static gateway host preflight. Unknown/different existing binaries, units or verifier scripts are not overwritten; controlled maintenance is required. It does **not** enable or start the unit. Before any manual activation, independently verify that ingress on port 9443 is restricted to the Cloudflare VPC/private network and that no public interface can reach the gateway; the configured `0.0.0.0` bind is not a firewall. Keep the gateway stopped until the complete peer inventory, witnessed 2-of-3 ceremony, live mTLS checks and independent release approval are complete.


The gateway host verifier enforces a plain one-line `NAME=value` EnvironmentFile format with unique assignment names; duplicate keys and malformed records are rejected before any pinned production setting is accepted. This matters because systemd EnvironmentFile processing can otherwise allow later assignments to override earlier values. HMAC and gateway signing-key values must not appear in this file; use only the dedicated `LoadCredential` sources described above.


### Verified peer certificate publication helper (2026-12-30)

Do not manually copy an issued peer leaf/intermediate chain into the runtime directory. After the peer CSR has been signed by the independently controlled peer-server CA, stage the returned PEM bundle as a root-owned, canonical, mode-0440 file on that same peer host and publish it with:

```sh
sudo /path/to/root-owned-release/services/custody-signer/deploy/scripts/install-wayones-peer-tls-certificate.sh peer-1 /root/wayones-pki/peer-1-server-chain.pem
```

Replace `peer-1` with the host's exact role. The helper binds to the root-owned host-role marker and peer-specific environment, requires the already-installed independent peer-server CA, checks the peer SAN and serverAuth EKU, verifies the certificate chain and hostname, and proves that the leaf public key matches the private key generated locally by the CSR provisioner. It refuses overwrite, symlinked or untrusted input, non-tmpfs verification staging, and invalid ownership/modes. It atomically publishes only the public certificate chain as root:wayones-signer mode 0640. The private key never leaves the peer host. The helper does not issue certificates, create a CA, activate systemd, or perform signing. The existing peer installer repeats certificate-chain and private-key-match checks before preparing the peer unit.
