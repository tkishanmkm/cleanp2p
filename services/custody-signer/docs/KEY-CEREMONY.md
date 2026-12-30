# WAYONES 2-of-3 Custody Signer — Distributed Key Ceremony Protocol

**Engine:** `0xCarbon/DKLs23` `v0.6.2` (`beb6d3b066f870421e1707a22bd400b735e300d7`, Apache-2.0 OR MIT)  
**Threshold Topology:** 2-of-3 genuinely distributed DKG (`DkgSession`) across 3 independent peer daemons with zero single-process share assembly and zero trusted dealer.

---

## 1. Non-Negotiable Pre-Conditions Before Generating Mainnet Keys

Before any production DKG, complete and independently review the peer hardware inventory and evidence gate in [PEER-INVENTORY-AND-CEREMONY-EVIDENCE.md](PEER-INVENTORY-AND-CEREMONY-EVIDENCE.md). The structural validator is necessary but is not proof of physical hardware or signed evidence.

1. Three **physically or administratively separate host environments** exist (`peer-1`, `peer-2`, `peer-3`) in distinct failure domains (separate accounts/clouds/availability zones or on-prem hardware HSM-backed VMs).
2. Each peer daemon holds its own isolated credentials loaded from protected files (`*_FILE` / tmpfs — **never** CLI arguments):
   - Independent `CUSTODY_PEER_KEK_FILE` (or KMS-sealed secret; never accessible to peer-N+1, the Gateway, or WAYONES web/worker hosts).
   - Unique per-peer Ed25519 RPC identity (`CUSTODY_PEER_ED25519_KEY_FILE`) and unique secp256k1 P2P encryption key (`CUSTODY_PEER_BOX_PRIVKEY_FILE`).
   - Independent mTLS leaf certificate signed by WAYONES internal PKI CA with role-scoped X.509 SAN (`peer-<N>.custody.internal`).
   - Explicit Gateway identity pin (`CUSTODY_TRUSTED_GATEWAY_PUBKEY_HEX` + `CUSTODY_EXPECTED_GATEWAY_TLS_SAN=gateway.custody.internal`) and full peer public identity directory (`CUSTODY_PEER_DIRECTORY`).
   - Trusted Policy Attestor public keys (`CUSTODY_TRUSTED_ATTESTOR_PUBKEYS`).
   - Local storage for sealed share blobs (`<key_id>.party<N>.sealed.json`) and SQLite WAL replay DB (`peer<N>-state.db`).
3. Gateway host holds its own unique Ed25519 identity (`CUSTODY_GATEWAY_ED25519_KEY_FILE`), its mTLS identity (`gateway.custody.internal`), `CUSTODY_SIGNER_HMAC_SECRET`, and `CUSTODY_PEER_ENDPOINTS` (`1=https://peer1...:9443|<ed_pk>|<box_pk>|<san>,...`), with **zero** peer KEKs or shares.
4. Policy Attestor Ed25519 signing key (`CUSTODY_POLICY_ATTESTOR_PRIVATE_KEY_HEX` / HSM) is provisioned separately from web application bundles and custody shares.
5. No mainnet funds are transferred to derived hot-wallet or deposit-xpub addresses until Steps 2–4 below complete cleanly.

---

## 2. Genuine Distributed Key Generation (Per-Peer Isolation)

Boot each peer daemon (`wayones-custody-signer peer`) independently on its own host, then run the coordinator once from the ceremony console:

```bash
wayones-custody-signer distributed-dkg <key_id> <out_public_package_json>
```

- Protocol guarantees enforced in `services/custody-signer/src/transport/mod.rs` & `peer/mod.rs`:
  - **Phase 1–4** execute over authenticated mTLS (`gateway.custody.internal` SAN + Ed25519 caller signature + nonce replay guard).
  - Secret polynomial fragments (`KeepInitZeroSharePhase*`, `KeepInitMulPhase*`) are end-to-end encrypted peer-to-peer inside `SealedPeerMessage` (ephemeral `k256` ECDH + HKDF-SHA256 + AES-256-GCM + sender Ed25519 signature). The coordinator/gateway **cannot decrypt** any secret P2P message.
  - Each peer locally seals **only its own** `Party` share under its host-local `KEK` (`AES-256-GCM`).
  - Coordinator receives and writes **only** `<key_id>.public_package.json` (`verifying_key`, per-peer `verifying_shares`, `chain_code`) + public account `xpub`/`zpub` and root hot-wallet addresses (`BTC`, `ETH/BSC`, `TRON`).
- Verify zero plaintext secret (`poly_point`, `zero_share`, `mul_senders`) exists in stdout, logs, public packages, or PostgreSQL.
- Verify no KEK or private key appears in any OS process listing (`ps` / `Get-CimInstance Win32_Process`).

### One-time DKG key-ID reservation

Each peer atomically reserves the requested `key_id` and `ceremony_id` in its durable SQLite state before starting DKG. A key ID can be used for only one DKG attempt on that peer. Duplicate or overlapping attempts fail closed. Reservations survive process restarts and are not automatically released when a ceremony is interrupted or expires; this prevents a second ceremony from silently replacing or diverging from a partially generated share. If any peer reports a reserved key ID, stop the ceremony, preserve its database and evidence, and use a new key ID only after the operator and independent witness have reviewed the failed attempt. Never delete reservation rows or edit SQLite state to force a retry. Refresh and lost-peer repair use their separate, explicitly authorized flows and do not create a new DKG reservation.

---

## 3. Public-Key & HD Compatibility Attestation

1. Record the root `pk` (compressed hex), `accountXpub`, `accountZpub`, and root addresses (`eth`, `tron`, `btc`).
2. Derive deterministic test deposit indices (`0`, `1`, `7`, `42`) using both:
   - `wayones-custody-signer derive-address <key_id> <pkg_path> <chain_code_hex> <index>`
   - WAYONES `deriveAllDepositAddressesFromXpubs` (`src/lib/crypto/hd-derivation.ts`)
3. Confirm bit-for-bit equality across all chains before loading `accountXpub`/`accountZpub` into WAYONES.
4. Execute a **$0-value / testnet** rehearsal transaction for EVM, TRON, and BTC through `RemoteKmsSignerAdapter` -> `custody-signer gateway` -> `peer-1` + `peer-2`, plus failover test `peer-1` + `peer-3` and `peer-2` + `peer-3`.

---

## 4. Ceremony Sign-Off

Every production ceremony must record:
- Ceremony date (UTC), operator identities, witness identities.
- Public `key_id`, `dkls23` SHA, public `accountXpub`/`accountZpub` fingerprints.
- Confirmation that each share is backed up offline in quorum-split encrypted custody (KEK held separately from ciphertext) and that Gateway/web processes have zero access to KEKs.
