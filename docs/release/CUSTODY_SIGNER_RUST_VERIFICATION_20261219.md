# WAYONES — Custody Signer Rust Verification

**Date:** 2026-12-19  
**Branch:** `wayones/full-app-production-closure-20261219`  
**Scope:** Rust 2-of-3 threshold custody signer, peer/gateway transport, release binary, and Node↔Rust local integration.

## Results

| Check | Result |
|---|---|
| `cargo fmt --manifest-path services/custody-signer/Cargo.toml --all -- --check` | PASS |
| `cargo test --locked --all-targets --no-fail-fast` | PASS — 4 library tests + 13 integration tests, 0 failed |
| Long-running Rust integration group | PASS — 247.81 seconds |
| `cargo clippy --locked --all-targets -- -D warnings` | PASS |
| `cargo build --locked --release --bin wayones-custody-signer` | PASS — release binary 12,231,168 bytes |
| `npx tsx --test tests/custody-mainnet-signer-rust-e2e.test.ts` | PASS — 1/1, 26.87 seconds |

The Rust test suite includes exact-three-peer production topology, strict two-of-three gateway quorum, peer identity and replay checks, production configuration fail-closed tests, hybrid post-quantum TLS negotiation preference, sealed share encryption/tamper detection, BIP-32 child derivation and signing, insufficient-quorum rejection, gateway replay/failover/policy attestation, real local mTLS BTC and TRON signing, distributed DKG, refresh, repair, and peer-to-peer isolation.

The Node↔Rust E2E launches three independent local peer operating-system processes plus a gateway. It runs distributed DKG/refresh/repair, verifies Node↔Rust BIP-32 child address parity, signs EVM, Bitcoin PSBT, and TRON intents, restarts the gateway and checks exact-byte replay, kills a peer and verifies two-of-three failover, then repairs a replacement peer.

## Explicit transport boundary

The E2E intentionally includes a negative control which starts a ceremony without the loopback exception and expects `CUSTODY_PEER_URL_MUST_BE_HTTPS`. Its stderr line is expected and asserted by the test; the E2E completed with exit code 0. The test-only peer daemon uses `CUSTODY_ALLOW_INSECURE_LOOPBACK=true` for local `127.0.0.1` test endpoints only. Production code explicitly rejects this override when `CUSTODY_ENV=production` and still requires HTTPS, TLS, mutual TLS, peer certificate authority, gateway SAN pinning, exact peer identities, durable state, and a non-exportable external key-protection provider.

## What this proves — and does not prove

The source compiles, formats, passes its Rust unit/integration suites, passes Clippy with warnings denied, produces an optimized release binary, and interoperates with the Node adapter in a multi-process local rehearsal.

It does **not** provision independent production hosts, an HSM/Cloud KMS key-wrapping provider, production peer TLS identities, an operator-controlled DKG ceremony, recovery/rotation in an external key store, independently reconciled funded mainnet addresses, or a funded test-chain signing/broadcast/reconciliation drill. The production peer config deliberately returns `CUSTODY_PRODUCTION_HSM_KMS_UNPROVISIONED` until a real external HSM/KMS boundary is implemented. The production signer release capability remains `false`.

**Signer source verification: PASS. Production signer provisioning/release: NOT READY.**

No production secrets, keys, environment variables, migrations, services, deployments, or customer balances were changed during these tests.
