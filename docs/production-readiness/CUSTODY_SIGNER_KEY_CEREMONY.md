# WAYONES Production Custody Signer — Key Ceremony Guide

*(Summary companion to `services/custody-signer/docs/KEY-CEREMONY.md`)*

---

## 1. Purpose

Establish the 2-of-3 DKLs23 mainnet signing key and deterministic account extended public keys (`accountXpub` / `accountZpub`) without ever assembling a full master private key on any single machine.

---

## 2. Owner Prerequisites Before Running Production Ceremony

1. **3 Separate Hosts Provisioned:** `peer-1`, `peer-2`, `peer-3` on independent servers/clouds with persistent encrypted storage and distinct firewall rules.
2. **Gateway Host Provisioned:** `wayones-custody-signer gateway` deployed separately with persistent disk for `gateway-state.db` and network egress restricted solely to `peer-{1,2,3}` via mTLS.
3. **mTLS PKI & Auth Secrets Generated:**
   - Offline internal PKI CA certificate + signed leaf certs for Gateway and each Peer.
   - 32-byte CSPRNG `CUSTODY_SIGNER_HMAC_SECRET` (shared only between WAYONES worker & Gateway).
   - 32-byte CSPRNG `CUSTODY_PEER_AUTH_SECRET` (shared between Gateway & Peers).
   - Three independent 32-byte `CUSTODY_PEER_KEK_HEX` / `--kek-file` keys (`KEK_1`, `KEK_2`, `KEK_3`), held strictly per-peer + offline backup.

---

## 3. Ceremony Execution Checklist

1. Build verified release binary on pinned commit `beb6d3b066f870421e1707a22bd400b735e300d7` (`cargo build --release --locked`).
2. Generate 2-of-3 shares (`ceremony-dkg <key_id> ...`), distribute ONLY `<key_id>.partyN.sealed.json` to Peer `N`'s host, verify SHA-256 of sealed envelopes, and remove temporary ceremony workspace.
3. Publish `<key_id>.public_package.json` (`verifying_key` + `verifying_shares` only; zero secrets) and export `accountXpub` / `accountZpub`.
4. Run deterministic HD verification comparing `wayones-custody-signer derive-address` vs WAYONES `deriveAllDepositAddressesFromXpubs` at indices `1, 2, 7, 42`.
5. Run **$0 / testnet** dry-run signatures across pairs `{1,2}`, `{1,3}`, `{2,3}` for ERC20, BEP20, TRON, and BTC.
6. Sign ceremony attestation log with public `key_id`, `pk_hex`, and witness signatures.
