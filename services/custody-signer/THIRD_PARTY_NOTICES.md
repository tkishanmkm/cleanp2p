# WAYONES Custody Signer — Third-Party & Open-Source Notices

This service (`wayones-custody-signer`) builds on permissively licensed open-source software with zero commercial runtime licensing fees.

## Primary Cryptographic Threshold Engine
- **Project:** `0xCarbon/DKLs23` (`dkls23-core`, `dkls23-secp256k1`)
- **Repository:** https://github.com/0xCarbon/DKLs23
- **Pinned Version / Tag:** `v0.6.2`
- **Pinned Commit SHA:** `beb6d3b066f870421e1707a22bd400b735e300d7`
- **License:** Dual-licensed under `Apache-2.0 OR MIT` (`LICENSE-APACHE` / `LICENSE-MIT` in upstream repository).
- **Important Legal Provenance Notice:** `0xCarbon/DKLs23` is an Apache-2.0/MIT clean implementation (unrelated to Silence Laboratories commercial-restricted codebases). Do NOT introduce code copied from Silence Laboratories commercial repositories.

## Key Ecosystem Crates (all permissive OSI-approved licenses)
- `k256`, `elliptic-curve`, `sha2`, `sha3`, `hmac`, `ripemd`, `aes-gcm` (RustCrypto): `Apache-2.0 OR MIT`
- `bitcoin` (`rust-bitcoin`): `CC0-1.0`
- `alloy-rlp`: `Apache-2.0 OR MIT`
- `tokio`, `axum`, `hyper`, `hyper-util`, `tower`, `reqwest`, `serde`, `serde_json`, `hex`, `uuid`: `MIT` / `Apache-2.0 OR MIT`
- `rustls`, `tokio-rustls`: `Apache-2.0 OR ISC OR MIT`
- `rusqlite` (bundled SQLite is Public Domain; wrapper crate is `MIT`): `MIT` / Public Domain
- `zeroize`, `subtle`: `Apache-2.0 OR MIT`
