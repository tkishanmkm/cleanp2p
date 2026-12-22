# WAYONES Production Custody Signer — System Architecture

---

## 1. Trust & Isolation Boundaries

```
+-------------------------------------------------------------------+
|  WAYONES Web / Standalone Workers (Render)                        |
|  - Has ZERO private keys, mnemonics, or MPC shares                |
|  - Resolves RemoteKmsSignerAdapter + SupabaseCustodySignerStore   |
|  - Reserves intent in PostgreSQL BEFORE remote signing call       |
+------------------------------+------------------------------------+
                               | HTTPS + HMAC-SHA256 + mTLS Client Cert
                               | X-Wayones-Signer-{Request-Id,Timestamp,Signature}
                               v
+-------------------------------------------------------------------+
|  Custody Signer Gateway (`wayones-custody-signer gateway`)        |
|  - Holds ZERO key shares and ZERO ShareKEKs                       |
|  - Verifies HMAC (60s drift), keyId allowlist, canonical digest,  |
|    KYT APPROVED + freshness, SQLite WAL replay/idempotency lock   |
|  - Orchestrates >=2 peers with failover across {1,2}, {1,3}, {2,3}|
|  - Reconstructs & verifies final signed tx + low-S ECDSA          |
+-------+--------------------------+--------------------------+-----+
        | mTLS + Peer HMAC         | mTLS + Peer HMAC         | mTLS + Peer HMAC
        v                          v                          v
+----------------+        +----------------+        +----------------+
| Host 1: Peer 1 |        | Host 2: Peer 2 |        | Host 3: Peer 3 |
| Share 1 + KEK1 |        | Share 2 + KEK2 |        | Share 3 + KEK3 |
| peer1-state.db |        | peer2-state.db |        | peer3-state.db |
+----------------+        +----------------+        +----------------+
Each peer independently validates SigningIntentContract & recomputes tx sighash!
```

---

## 2. Cryptographic Construction (`0xCarbon/DKLs23` `v0.6.2`)

- **Curve & Algorithm:** `k256::Secp256k1` threshold `(t=2, n=3)` ECDSA (`DKLs23` Protocol 3.6 + 2-party OT extension multiplication + ZeroShare cancellation).
- **Private Key Non-Reconstruction:** Neither coordinator nor any single peer ever reconstructs `x = \sum \lambda_i x_i`. Only public `(r, s, recovery_id)` is assembled in Phase 4 after low-S normalization.
- **Rogue Coordinator Defense:** In Round 1, each peer receives the full `SigningIntentContract`, runs `verify_signing_intent_policy`, derives child key if `operationType == "SWEEP"`, and runs `reconstruct_chain_signing_task` locally to derive its own `message_hash`. Even a compromised coordinator cannot substitute an unauthorized recipient, amount, chain ID, or digest hash.
- **HD Deposit Compatibility:** `DKLs23` `DerivData` uses non-hardened BIP-32 public HMAC-SHA512 tweaks (`m/0/<index>`). Exported `accountXpub` matches `@scure/bip32` in `src/lib/crypto/hd-derivation.ts` bit-for-bit across `ETH/BEP20`, `TRON`, and `BTC`.

---

## 3. Dual Durable State Controls

| Layer | Mechanism | Data Stored | Secrets Stored? |
|---|---|---|---|
| **Gateway & Peers** | SQLite WAL (`PRAGMA synchronous=FULL`) + hash-chained `gateway_audit_events` | `request_id`, `idempotency_key`, `op_key`, completed public envelopes, hash-chained events | **NONE** (shares live separately sealed with AES-256-GCM + external KEK) |
| **Supabase PostgreSQL** | `custody_signer_operations` + immutable `custody_signer_audit_events` | Canonical intent metadata, `kyt_screening_id` FK, `tx_hash`, `participating_peers`, `signing_session_id` | **NONE** |
