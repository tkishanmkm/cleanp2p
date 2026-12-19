# WAYONES 2-of-3 Custody Signer — Production Operations Guide

---

## 1. Runtime Isolation Topology

- **WAYONES Web/Worker (Render):** Never holds key shares or raw secrets; calls `CUSTODY_SIGNER_ENDPOINT` (`https://.../sign`) via `RemoteKmsSignerAdapter` authenticated with `CUSTODY_SIGNER_HMAC_SECRET` + mTLS client cert.
- **Gateway Process (`wayones-custody-signer gateway`):** Holds **ZERO** key shares (`ShareKek` not loaded). Verifies HMAC, timestamp drift (`<= 60s`), `keyId` allowlist, canonical intent digest, policy & KYT freshness, SQLite WAL replay/idempotency lock, orchestrates 2-of-3 peer signing, reconstructs & verifies final signed tx.
- **Peer Daemons (`wayones-custody-signer peer` x 3):** Run on 3 separate isolated hosts (`peer-1`, `peer-2`, `peer-3`). Each peer loads ONLY its own sealed share using its host-local `KEK`, re-verifies the entire `SigningIntentContract` + reconstructs chain tx sighash independently, enforces local `peer_seen_sessions` SQLite replay guard, and participates in DKLs23 4-round signing.

---

## 2. Required Environment Variables

### On WAYONES Web/Worker
- `CUSTODY_SIGNER_ENDPOINT` (`https://.../sign`)
- `CUSTODY_SIGNER_HMAC_SECRET` (exact shared HMAC-SHA256 secret, `>= 32` chars)
- `CUSTODY_SIGNER_KEY_ID` (active allowed key identifier)
- `CUSTODY_SIGNER_DURABLE_STORE=true` (enables atomic Supabase `reserve_custody_signer_operation` + immutable audit logging)

### On Gateway Host
- `CUSTODY_ENV=production` (strictly forbids plain HTTP, forbids missing mTLS CA, enforces HTTPS peer URLs)
- `CUSTODY_GATEWAY_LISTEN=0.0.0.0:9443`
- `CUSTODY_SIGNER_HMAC_SECRET`
- `CUSTODY_PEER_AUTH_SECRET`
- `CUSTODY_ALLOWED_KEY_IDS` (comma-separated active `key_id` list)
- `CUSTODY_THRESHOLD=2`
- `CUSTODY_PEER_ENDPOINTS=1=https://peer1...:9443,2=https://peer2...:9443,3=https://peer3...:9443`
- `CUSTODY_GATEWAY_STATE_DB=/var/lib/wayones-signer/gateway-state.db`
- `CUSTODY_GATEWAY_TLS_CERT_PEM`, `CUSTODY_GATEWAY_TLS_KEY_PEM`, `CUSTODY_GATEWAY_TLS_CLIENT_CA_PEM`
- `CUSTODY_PEER_CA_CERT_PEM`, `CUSTODY_PEER_CLIENT_IDENTITY_PEM`

### On Each Peer Host (`N = 1, 2, 3`)
- `CUSTODY_ENV=production`
- `CUSTODY_PEER_INDEX=<N>`
- `CUSTODY_PEER_LISTEN=0.0.0.0:9443`
- `CUSTODY_PEER_AUTH_SECRET`
- `CUSTODY_ALLOWED_KEY_IDS`
- `CUSTODY_PEER_SHARE_DIR=/var/lib/wayones-peer<N>/shares`
- `CUSTODY_PEER_STATE_DB=/var/lib/wayones-peer<N>/peer-state.db`
- `CUSTODY_PEER_KEK_FILE` (or `CUSTODY_PEER_KEK_HEX` injected by KMS/tmpfs, separate from share dir)
- `CUSTODY_PEER_TLS_CERT_PEM`, `CUSTODY_PEER_TLS_KEY_PEM`, `CUSTODY_PEER_TLS_CLIENT_CA_PEM`

---

## 3. Health Monitoring & Alerts

- `GET /healthz` on Gateway checks `verify_audit_chain()` integrity (`prev_hash -> entry_hash`) + peer topology metadata without exposing secrets.
- Monitor: HTTP `401/403` bursts on `/sign`, `409` idempotency/replay spikes, `502` peer quorum degradation, and Supabase `custody_signer_operations` stuck `RESERVED` rows (`> 5m`).
