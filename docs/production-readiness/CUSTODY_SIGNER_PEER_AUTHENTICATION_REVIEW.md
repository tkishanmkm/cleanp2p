# CUSTODY SIGNER PEER AUTHENTICATION REVIEW

**Branch:** `wayones/mainnet-custody-signer-security-fixes`  
**Release Capability Gate:** `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner = false`

---

## 1. Defect Identified & Remediation

| Item | Detail |
|---|---|
| **Source Files** | `services/custody-signer/Cargo.toml`, `services/custody-signer/Cargo.lock`, `services/custody-signer/src/config.rs`, `services/custody-signer/src/transport/mod.rs`, `services/custody-signer/src/peer/mod.rs`, `services/custody-signer/src/api/mod.rs`, `services/custody-signer/src/state/mod.rs`, `services/custody-signer/src/main.rs` |
| **Defect** | Previously, peer RPC authentication relied on a single shared symmetric `CUSTODY_PEER_AUTH_SECRET` HMAC secret without asymmetric sender distinction or X.509 SAN role enforcement, allowing any peer possessing the shared secret (or any CA-signed certificate) to forge requests as the gateway or another peer. |
| **Fix** | Removed `peer_auth_secret` / `CUSTODY_PEER_AUTH_SECRET` entirely. Replaced it with: (1) unique per-service Ed25519 signing keys (`ed25519-dalek` v2 with `verify_strict`) for Gateway (`CUSTODY_GATEWAY_ED25519_KEY_*`) and every Peer (`CUSTODY_PEER_ED25519_KEY_*`), plus `config.rs` validation (`CUSTODY_IDENTITY_KEY_REUSE_FORBIDDEN`, `CUSTODY_DUPLICATE_PEER_ED25519_PUBKEY`, `CUSTODY_DUPLICATE_PEER_SAN`); (2) mTLS X.509 SAN/CN extraction (`x509-parser` v0.16 in `extract_verified_cert_sans`) attached from `tokio-rustls` peer certificates into Axum `Extension<VerifiedClientCert>` (`serve_router`), checking `CUSTODY_EXPECTED_GATEWAY_TLS_SAN` on peers (`CUSTODY_MTLS_SAN_ROLE_MISMATCH`) and `CUSTODY_GATEWAY_CLIENT_SANS` on the Gateway (`CUSTODY_GATEWAY_MTLS_SAN_UNAUTHORIZED`); (3) explicit caller role binding (`X-Wayones-Caller-Role == "gateway"`); (4) short-lived timestamp window (`<= 60s`) + persistent SQLite caller nonce replay table (`peer_seen_nonces` with minimum nonce length `8`); and (5) strict bounded HTTP payload size limit (`MAX_PEER_MESSAGE_BYTES = 4 * 1024 * 1024`). |
| **Implementation Scope** | **Locally implemented** in Rust service & **tested across independent local loopback mTLS sockets and OS processes**; **NOT yet deployed or verified across independent physical host firewalls/PKI**. |

---

## 2. Role & Identity Separation Matrix

| Principal | Transport Identity (mTLS Leaf X.509 SAN) | Asymmetric RPC Identity | Replay / Role Enforcement |
|---|---|---|---|
| **WAYONES Worker/App Client** | Client cert SAN matching `CUSTODY_GATEWAY_CLIENT_SANS` (e.g., `wayones-app.internal`) | Gateway request HMAC-SHA256 + timestamp drift `<= 60s` + request ID / idempotency lock | `CUSTODY_GATEWAY_MTLS_CERT_REQUIRED` / `CUSTODY_GATEWAY_MTLS_SAN_UNAUTHORIZED` |
| **Custody Gateway** | Client/Server SAN `gateway.custody.internal` | `CUSTODY_GATEWAY_ED25519_KEY_*` (cannot match any peer key) | Peers require `VerifiedClientCert` matching `expected_gateway_tls_san`, `X-Wayones-Caller-Role == "gateway"`, valid Ed25519 sig, unique `nonce` |
| **Custody Peer N (`1..3`)** | Server/Peer SAN `peer-<N>.custody.internal` | `CUSTODY_PEER_ED25519_KEY_*` + secp256k1 `CUSTODY_PEER_BOX_PRIVKEY_*` | Distinct `ed25519_pubkey_hex` & `box_pubkey_hex` per peer; peer-1 cert SAN rejected as Gateway (`403`) |

---

## 3. Observed Test & Verification Results

| Test Case | File | Observed Outcome |
|---|---|---|
| `test_production_config_fails_closed_without_tls_mtls_and_unique_identities` | `services/custody-signer/tests/custody_signer_tests.rs` | **PASS** — Rejects gateway/peer identity key reuse (`CUSTODY_IDENTITY_KEY_REUSE_FORBIDDEN`), missing TLS/mTLS CA in `production_mode`, and `:memory:` state DB. |
| `test_peer_authentication_san_role_ed25519_and_nonce_replay` | `services/custody-signer/tests/custody_signer_tests.rs` | **PASS** — Verifies `verify_gateway_caller` rejects: missing client cert in production mode (`401 CUSTODY_MTLS_CLIENT_CERT_REQUIRED`), compromised Peer-1 cert SAN claiming to be Gateway (`403 CUSTODY_MTLS_SAN_ROLE_MISMATCH`), `X-Wayones-Caller-Role: peer:1` (`403 CUSTODY_CALLER_ROLE_NOT_AUTHORIZED`), Gateway call signed with Peer-1 Ed25519 key (`401 CUSTODY_CALLER_ED25519_SIGNATURE_INVALID`), short `< 8` char nonce (`409 PEER_CALLER_NONCE_INVALID`), and replayed nonce (`409 CUSTODY_PEER_RPC_REPLAY_DETECTED`). |
| `test_peer_router_rejects_oversized_payload` | `services/custody-signer/tests/custody_signer_tests.rs` | **PASS** — Returns HTTP `413 PAYLOAD_TOO_LARGE` when body exceeds `MAX_PEER_MESSAGE_BYTES`. |
| `test_btc_p2wpkh_and_tron_trc20_signing_over_real_mtls_sockets` | `services/custody-signer/tests/custody_signer_tests.rs` | **PASS** — Uses separate `rcgen`-signed CA + leaf certificates (`gateway.custody.internal`, `peer-1.custody.internal`, `peer-2.custody.internal`) over live TCP/rustls mTLS sockets (`HttpPeerTransport` + `serve_router`), rejects unauthorized caller SAN `peer-1.custody.internal` (`403`), and signs BTC P2WPKH and TRON TRC20 transactions. |

---

## 4. Remaining Owner & Infrastructure Prerequisites

- **Owner-side provisioning required:** Provision an internal PKI/CA with automated short-lived certificate issuance and revocation (CRL/OCSP/restart rotation) across the 4 separate hosts (`gateway`, `peer-1`, `peer-2`, `peer-3`) and WAYONES worker egress, plus strict network ACLs/security groups so peers accept TCP only from Gateway and peers cannot reach application databases.
- **External audit required:** Independent verification of X.509 certificate chain validation, SAN pinning policies, and host firewall isolation.
