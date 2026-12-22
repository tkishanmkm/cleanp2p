# WAYONES Production Custody Signer — Operations & Monitoring

*(Summary companion to `services/custody-signer/docs/OPERATIONS.md`)*

---

## 1. Processes & Ports

1. **Gateway (`wayones-custody-signer gateway`)**
   - Public-to-worker endpoint: `POST /sign` (mTLS + HMAC-SHA256 authenticated).
   - Health endpoint: `GET /healthz` (verifies SQLite audit hash-chain continuity and reports active peer IDs without secrets).
   - Holds zero shares and zero peer KEKs.
2. **Peers 1, 2, 3 (`wayones-custody-signer peer`)**
   - Peer RPC endpoints: `/peer/sign/round1..round4`, `/healthz` (mTLS + Peer HMAC-SHA256 authenticated).
   - Fail-closed in `CUSTODY_ENV=production` if TLS or client CA mTLS is missing.

## 2. Fail-Closed Guarantees in Operation
- If any peer rejects intent policy, KYT staleness (`>15m`), or reconstructed chain sighash mismatch -> abort session & return error.
- If `peer-2` is unavailable, Gateway automatically retries surviving `[1, 3]` quorum.
- If fewer than 2 peers respond/agree -> fail closed HTTP `502` + `FAILED` durable outcome recorded; zero fallback to legacy Vault/env private keys.
- Production application (`Render`) never loads raw secrets or `ShareKek`.
