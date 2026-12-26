# WAYONES 2-of-3 Custody Signer — Production Operations Guide

---

## 1. Runtime Isolation Topology

- **WAYONES Web/Worker (Render):** Never holds key shares or raw secrets; obtains cryptographically signed `SignedPolicyAuthorization` from an isolated Policy Attestor bound to verified PostgreSQL `onchain_kyt_screenings` and admin AAL2 approval records, reserves the operation durably in Supabase (`reserve_custody_signer_operation_v2` after `check_custody_signer_durable_state_ready()`), and calls `CUSTODY_SIGNER_ENDPOINT` (`https://.../sign`) over mTLS (`wayones-app.internal`) + HMAC-SHA256.
- **Policy Attestor Key:** Isolated Ed25519 key (`CUSTODY_POLICY_ATTESTOR_KEY_ID` + `CUSTODY_POLICY_ATTESTOR_PRIVATE_KEY_HEX`) kept separate from client bundles and custody peer shares.
- **Gateway Process (`wayones-custody-signer gateway`):** Holds **ZERO** key shares (`ShareKek` never loaded). Enforces `CUSTODY_GATEWAY_CLIENT_SANS` mTLS SAN check, HMAC-SHA256 + `<=60s` timestamp drift, `keyId` allowlist, canonical intent digest, mandatory `SignedPolicyAuthorization` verification + `gateway_seen_attestations` replay lock, SQLite WAL idempotency/operation lock, 2-of-3 peer orchestration, and independent signed-tx reconstruction & verification.
- **Peer Daemons (`wayones-custody-signer peer` x 3):** Run on 3 separate physical/administrative hosts (`peer-1`, `peer-2`, `peer-3`). Each peer verifies Gateway mTLS SAN (`CUSTODY_EXPECTED_GATEWAY_TLS_SAN`), `"gateway"` caller role, Gateway Ed25519 RPC signature + `peer_seen_nonces` replay lock, re-verifies `SigningIntentContract` + `SignedPolicyAuthorization` (`CUSTODY_TRUSTED_ATTESTOR_PUBKEYS`) + `peer_seen_attestations` independently, loads only its own host-local sealed share using `CUSTODY_PEER_KEK_FILE`, and retires any interrupted protocol sessions on startup.

---

## 2. Required Environment Variables & Files

### On WAYONES Worker / Server
- `CUSTODY_SIGNER_ENDPOINT` (`https://.../sign`)
- `CUSTODY_SIGNER_HMAC_SECRET` (`>= 32` chars)
- `CUSTODY_SIGNER_KEY_ID`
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
- `CUSTODY_PEER_ED25519_KEY_FILE` (or `_HEX`) & `CUSTODY_PEER_BOX_PRIVKEY_FILE` (or `_HEX`)
- `CUSTODY_TRUSTED_GATEWAY_PUBKEY_HEX` & `CUSTODY_EXPECTED_GATEWAY_TLS_SAN=gateway.custody.internal`
- `CUSTODY_PEER_DIRECTORY=1=https://...|ed_pk|box_pk|peer-1.custody.internal,2=...,3=...`
- `CUSTODY_TRUSTED_ATTESTOR_PUBKEYS=<keyId>=<ed25519_pub_hex>,...`
- `CUSTODY_REVOKED_ATTESTATIONS` (optional)
- `CUSTODY_ALLOWED_KEY_IDS`
- `CUSTODY_PEER_SHARE_DIR=/var/lib/wayones-peer<N>/shares`
- `CUSTODY_PEER_STATE_DB=/var/lib/wayones-peer<N>/peer-state.db`
- `CUSTODY_PEER_KEK_FILE` (never passed as CLI arg)
- `CUSTODY_PEER_TLS_CERT_PEM`, `CUSTODY_PEER_TLS_KEY_PEM`, `CUSTODY_PEER_TLS_CLIENT_CA_PEM`

---

## 3. Health Monitoring & Alerts

- `GET /healthz` on Gateway verifies `verify_audit_chain()` integrity (`prev_hash -> entry_hash`) without exposing secrets or shares.
- Monitor: HTTP `401/403` bursts on `/sign` or peers (mTLS SAN mismatch / Ed25519 invalid / attestation rejected), `409` idempotency/nonce/attestation replay spikes, `502` peer quorum degradation, and Supabase `custody_signer_operations` stuck `RESERVED` rows (`retire_interrupted_custody_signer_operations()`).
