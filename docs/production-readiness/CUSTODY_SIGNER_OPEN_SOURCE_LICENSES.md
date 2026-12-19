# WAYONES Production Custody Signer — Open-Source Licenses & Provenance

This document records the license inventory, upstream provenance, and zero-runtime-license-fee verification for `services/custody-signer/`.

---

## 1. Selected Threshold Cryptography Engine

- **Crate:** `dkls23-core` & `dkls23-secp256k1` (`v0.6.2`)
- **Upstream Repository:** `https://github.com/0xCarbon/DKLs23`
- **Pinned Git Commit:** `beb6d3b066f870421e1707a22bd400b735e300d7` (verified tag `refs/tags/v0.6.2`)
- **License:** Dual-licensed **`Apache-2.0 OR MIT`**
- **Commercial Eligibility:** Permissive commercial-use license with zero royalties or source-disclosure copyleft obligations.
- **Provenance Separation:** Built strictly from `0xCarbon/DKLs23` (`Apache-2.0 OR MIT`), **not** copied from proprietary or non-commercial Silence Laboratories repositories.

---

## 2. Core Rust Dependencies & Licenses (Pinned in `Cargo.lock`)

| Crate Family | Purpose | License |
|---|---|---|
| `dkls23-core`, `dkls23-secp256k1` (`0.6.2`) | Threshold ECDSA DKG, 4-round sign, refresh, repair, BIP-32 derivation | `Apache-2.0 OR MIT` |
| `k256`, `elliptic-curve`, `ecdsa`, `ff`, `group` | Pure-Rust secp256k1 curve arithmetic & RFC 6979 / verification | `Apache-2.0 OR MIT` |
| `sha2`, `sha3`, `hmac`, `ripemd`, `aes-gcm`, `subtle`, `zeroize` | Digests, HKDF, AES-256-GCM at-rest share encryption, constant-time compare, zeroization | `Apache-2.0 OR MIT` |
| `bitcoin` (`0.32.x`) | Pure-Rust BIP-143 P2WPKH, BIP-174 PSBT, BIP-32 Xpub serialization | `CC0-1.0` |
| `alloy-rlp` (`0.3.x`) | EVM EIP-2718 Type 2 & Legacy RLP encoding | `Apache-2.0 OR MIT` |
| `tokio`, `axum`, `hyper`, `hyper-util`, `tower`, `reqwest` | Async HTTP runtime & service router | `MIT` / `Apache-2.0 OR MIT` |
| `rustls`, `tokio-rustls`, `rustls-pemfile` | TLS 1.2/1.3 & mTLS X.509 client verification (`ring` crypto provider) | `Apache-2.0 OR ISC OR MIT` |
| `rusqlite` (`0.32.x` bundled) | Embedded ACID WAL state & immutable hash-chained audit database | `MIT` / SQLite Public Domain |
| `serde`, `serde_json`, `postcard`, `chrono`, `uuid`, `hex`, `bs58`, `bech32` | Deterministic canonical serialization & address encoding | `MIT` / `Apache-2.0 OR MIT` |

*(Dev-only dependencies `tempfile`, `rcgen` are not compiled into the release `wayones-custody-signer` binary.)*

---

## 3. Compliance Notice

`services/custody-signer/LICENSE-APACHE`, `LICENSE-MIT`, and `THIRD_PARTY_NOTICES.md` preserve attribution requirements in source and distribution artifacts.
