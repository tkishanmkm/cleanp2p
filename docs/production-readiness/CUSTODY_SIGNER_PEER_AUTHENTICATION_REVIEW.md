# CUSTODY SIGNER PEER AUTHENTICATION REVIEW

**Branch:** `wayones/mainnet-custody-signer-security-fixes`  
**Release Capability Gate:** `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner = false`

---

## 1. Defects Identified & Closures Applied

| Item | Detail |
|---|---|
| **Source Files** | `services/custody-signer/src/config.rs`, `services/custody-signer/src/transport/mod.rs`, `services/custody-signer/src/peer/mod.rs`, `services/custody-signer/src/api/mod.rs`, `services/custody-signer/src/state/mod.rs`, `services/custody-signer/src/main.rs` |
| **Original & Closure Defects** | (1) Earlier peer RPC used a shared symmetric secret without X.509 SAN scoping. (2) Final closure review identified five remaining mTLS enforcement gaps: `process_gateway_sign` could skip client SAN checks if `expected_client_sans` was empty; `expected_tls_san` was only validated as config metadata rather than verified inside the outbound rustls handshake; `GatewayConfig` could treat peer CA / client identity material as optional in `production_mode`; duplicate peer indices/keys in CLI maps could overwrite entries silently; and ceremony commands lacked production mTLS validation. |
| **Remediation** | (1) `process_gateway_sign` (`src/api/mod.rs`) and `GatewayConfig::validate()` (`src/config.rs`) reject empty `expected_client_sans` (`503 CUSTODY_GATEWAY_CLIENT_SANS_NOT_CONFIGURED`) and require client certs matching `CUSTODY_GATEWAY_CLIENT_SANS` (`CUSTODY_GATEWAY_MTLS_SAN_UNAUTHORIZED`). (2) `HttpPeerTransport::new` (`src/transport/mod.rs`) builds `SanPinningServerCertVerifier` wrapping `WebPkiServerVerifier` + `extract_verified_cert_sans` (calling `rustls::crypto::ring::default_provider().install_default()`) to pin each peer's `expected_tls_san` directly inside the TLS handshake, alongside `validate_peer_endpoint_set` checking URL host vs `expected_tls_san` (`CUSTODY_PEER_ENDPOINT_SAN_MISMATCH`). (3) `GatewayConfig::validate()` and `validate_ceremony_environment` require Peer CA + client identity PEM paths in `production_mode`. (4) `parse_kv_map`, `parse_peer_endpoints`, and `validate_peer_endpoint_set` reject duplicate peer indices, duplicate Ed25519 keys, duplicate box keys, and duplicate `expected_tls_san` entries. (5) Preserved unique per-service Ed25519 strict verification, `X-Wayones-Caller-Role == "gateway"`, `verify_gateway_caller` checks when `production_mode || enforce_mtls`, short timestamp drift (`<= 60s`), persistent SQLite nonce replay (`peer_seen_nonces`), and 4 MiB body limits. |
| **Verification Scope** | **Locally implemented** and **verified across live TCP/rustls mTLS sockets and independent local OS daemons**; **NOT yet deployed across physical host firewalls or production internal PKI**. |

---

## 2. Role & Identity Separation Matrix

| Principal | Transport Identity (mTLS Leaf X.509 SAN) | Asymmetric RPC Identity | Replay / Role Enforcement |
|---|---|---|---|
| **WAYONES Worker/App Client** | Client cert SAN matching non-empty `CUSTODY_GATEWAY_CLIENT_SANS` | Gateway HMAC-SHA256 + timestamp drift `<= 60s` + idempotency key | `503 CUSTODY_GATEWAY_CLIENT_SANS_NOT_CONFIGURED`, `401 CUSTODY_GATEWAY_MTLS_CERT_REQUIRED`, `403 CUSTODY_GATEWAY_MTLS_SAN_UNAUTHORIZED` |
| **Custody Gateway** | Client/Server SAN `gateway.custody.internal`; outbound `SanPinningServerCertVerifier` pins peer `expected_tls_san` | `CUSTODY_GATEWAY_ED25519_KEY_*` (cannot match any peer key) | Peers require `VerifiedClientCert` matching `expected_gateway_tls_san`, `X-Wayones-Caller-Role == "gateway"`, strict Ed25519 sig, unique `nonce` |
| **Custody Peer N (`1..3`)** | Server/Peer SAN `peer-<N>.custody.internal` | `CUSTODY_PEER_ED25519_KEY_*` + secp256k1 `CUSTODY_PEER_BOX_PRIVKEY_*` | Unique indices, unique Ed25519/box keys, unique SANs; compromised Peer-1 cert/key rejected as Gateway (`403`/`401`) |

---

## 3. Observed Test & Verification Results

| Test Case / Command | Scope | Observed Outcome |
|---|---|---|
| `cargo test --release --manifest-path services\custody-signer\Cargo.toml` | Rust unit, integration, live mTLS & adversarial tests | **11 passed, 0 failed** (11.35s) — `test_production_config_fails_closed_without_tls_mtls_and_unique_identities`, `test_peer_authentication_san_role_ed25519_and_nonce_replay`, `test_peer_router_rejects_oversized_payload`, and `test_btc_p2wpkh_and_tron_trc20_signing_over_real_mtls_sockets` all pass (covering empty client SANs, unauthorized SANs, endpoint/SAN mismatch, missing peer CA/client identity, duplicate peer indices/keys, compromised Peer-1 SAN/key substitution, and nonce replay). |
| `npx tsx --test tests\custody-mainnet-signer-rust-e2e.test.ts` | Cross-language local OS daemon E2E | **PASS** — 3 peer OS daemons + gateway over HTTP/mTLS + restart recovery. |

---

## 4. Remaining Owner & Infrastructure Prerequisites

- Provision production internal CA + automated short-lived X.509 cert rotation (`gateway.custody.internal`, `peer-1..3.custody.internal`, `wayones-app.internal`) and host-level network ACLs across the 4 physical/administrative hosts defined in [CUSTODY_SIGNER_FOUR_DOMAIN_DEPLOYMENT_SPEC.md](./CUSTODY_SIGNER_FOUR_DOMAIN_DEPLOYMENT_SPEC.md).
- Obtain an independent external security audit of X.509 SAN pinning, Ed25519 key separation, and host network policies.
