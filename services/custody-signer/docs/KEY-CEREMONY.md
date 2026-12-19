# WAYONES 2-of-3 Custody Signer — Key Ceremony Protocol

**Engine:** `0xCarbon/DKLs23` `v0.6.2` (`beb6d3b066f870421e1707a22bd400b735e300d7`, Apache-2.0 OR MIT)  
**Threshold Topology:** 2-of-3 Distributed Key Generation (`DkgSession`) with zero trusted dealer.

---

## 1. Non-Negotiable Pre-Conditions Before Generating Mainnet Keys

1. Three **physically or administratively separate host environments** exist (`peer-1`, `peer-2`, `peer-3`) in distinct failure domains (different accounts/clouds/availability zones or on-prem hardware HSM-backed VMs).
2. Each peer host holds:
   - An independent `CUSTODY_PEER_KEK_HEX` or KMS/CloudHSM-sealed `--kek-file` never accessible to peer-N+1 or to the WAYONES web/worker hosts.
   - Isolated local storage for sealed share blobs (`<key_id>.party<N>.sealed.json`) and SQLite WAL replay DB (`peer<N>-state.db`).
   - Independent mTLS client/server leaf certificates signed by the WAYONES internal PKI CA.
3. Mutual `CUSTODY_PEER_AUTH_SECRET` and `CUSTODY_SIGNER_HMAC_SECRET` (>= 32 bytes CSPRNG each) are provisioned via owner-only secret stores and never logged or committed.
4. No mainnet funds are transferred to derived hot-wallet or deposit-xpub addresses until Steps 2–4 below complete cleanly.

---

## 2. Distributed Key Generation (No Trusted Dealer)

Each peer host executes DKG locally (or via the isolated ceremony orchestration in offline/air-gapped validation for testing, and over authenticated peer transport for production hosts):

- Verify binary build commit SHA and pinned `Cargo.lock` hashes across all 3 hosts (`beb6d3b066f870421e1707a22bd400b735e300d7`).
- Run 2-of-3 DKG ceremony creating:
  - Peer 1 sealed share `<key_id>.party1.sealed.json` on Peer 1 host encrypted with `KEK_1` (AES-256-GCM + HKDF-SHA256).
  - Peer 2 sealed share `<key_id>.party2.sealed.json` on Peer 2 host encrypted with `KEK_2`.
  - Peer 3 sealed share `<key_id>.party3.sealed.json` on Peer 3 host encrypted with `KEK_3`.
  - Non-secret public artifact `<key_id>.public_package.json` (`verifying_key`, per-peer `verifying_shares`, `chain_code`) + derived account `xpub` / `zpub` and root hot-wallet addresses (`BTC`, `ETH/BSC`, `TRON`).
- Verify zero plaintext secret (`poly_point`, `zero_share`, `mul_senders`) exists in stdout, files, or PostgreSQL.

---

## 3. Public-Key & HD Compatibility Attestation

1. Record the root `pk` (compressed hex), `accountXpub`, `accountZpub`, and root addresses (`eth`, `tron`, `btc`).
2. Derive deterministic test deposit indices (`0`, `1`, `7`, `42`) using both:
   - `wayones-custody-signer derive-address ...` (Rust DKLs23 `DerivData`)
   - WAYONES `deriveAllDepositAddressesFromXpubs` (`src/lib/crypto/hd-derivation.ts`)
3. Confirm bit-for-bit equality across all chains before loading `accountXpub`/`accountZpub` into WAYONES.
4. Execute a **$0-value / testnet** rehearsal transaction for EVM, TRON, and BTC through `RemoteKmsSignerAdapter` -> `custody-signer gateway` -> `peer-1` + `peer-2`, plus failover test `peer-1` + `peer-3` and `peer-2` + `peer-3`.

---

## 4. Ceremony Sign-Off

Every production ceremony must record:
- Ceremony date (UTC), operator identities, witness identities.
- Public `key_id`, `dkls23` SHA, public `accountXpub`/`accountZpub` fingerprints.
- Confirmation that each share is backed up offline in quorum-split encrypted custody (KEK held separately from ciphertext).
