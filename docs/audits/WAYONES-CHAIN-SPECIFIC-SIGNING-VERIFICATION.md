# WAYONES — Chain-Specific Signing, Construction & Quorum Verification

**Date:** 2026-12-16  
**Scope:** Independent per-chain cryptographic construction, canonical serialization, signature normalization, pre-broadcast verification, and multi-provider quorum across all 6 supported asset/network pairs (`BTC`, `LTC`, `ETH`, `USDT_ERC20`, `USDT_BEP20`, `USDT_TRC20`).

---

## 1. Per-Chain Cryptographic Matrix

| Asset / Network | Address & Path Standard | Unsigned Intent & Tx Format | Signing Digest & Normalization | Pre-Broadcast Verification Enforced in Code |
|---|---|---|---|---|
| **BTC** | BIP84 Native SegWit (`bc1q...`, `m/84'/0'/0'/0/i`, `i >= 1`) | BIP174 PSBT v2 (`psbt.setVersion(2)`, `locktime=0`, RBF `sequence=0xfffffffd`, exact witnessUtxo, destination & change scripts) | BIP143 witness-v0 sighash over `secp256k1`, canonical low-S (`s <= SECP256K1_HALF_ORDER`), DER + sighash | `buildAndSignUtxoPsbtWithDigestSigner` (`src/lib/blockchain/chain-signing-rehearsal.ts`), `sweeperWorker.ts` (`psbt.validateSignaturesOfAllInputs`), `verifyBitcoinLikeSignedIntent`, Electrum 80-byte header & Merkle branch (`reconciled withdrawalWorker`) |
| **LTC** | BIP84 Native SegWit (`ltc1q...`, `m/84'/2'/0'/0/i`, `LITECOIN_MAINNET_PARAMS` bech32 `'ltc'`, `wif: 0xb0`, BIP32 `0x019da462/0x019d9cfe`) | Independent Litecoin BIP174 PSBT v2 (never reuses Bitcoin bech32/WIF constants or SegWit/conf heuristics blindly) | BIP143 witness-v0 sighash with independent `LITECOIN_MAINNET_PARAMS`, low-S normalized | Independent Litecoin vector verification in `tests/custody-chain-signing-psbt-evm-tron.test.ts`; minimum **6 confirmations** required; no automatic refund once UTXO `tx_hash` is persisted (`20261129073430`) |
| **ETH / USDT ERC20** | EIP-55 EVM (`0x...`, `m/44'/60'/0'/0/i`, `chainId = 1`) | EIP-1559 Type-2 (or EIP-155 legacy); native value transfer has empty calldata (`SIGNING_NATIVE_EVM_CANNOT_HAVE_CALLDATA`), ERC20 allows ONLY `transfer(address,uint256)` (`0xa9059cbb`) to `CANONICAL_CHAIN_CONTRACTS['USDT:ERC20'] = 0xdac17f958d2ee523a2206206994597c13d831ec7` | Keccak-256 over canonical unsigned RLP tx; canonical low-S `isCanonicalLowSEcdsa`; `ecrecover` matches `sourceHotWalletAddress` | `verifySigningIntentPolicy` blocks `approve(0x095ea7b3)` and wrong token contracts; `buildAndSignEvmTxWithDigestSigner` validates parsed tx `chainId`, `to`, `nonce`, `from`, `data`, `value`; DB locks `hot_wallet_nonces` cross-stream (`FOR UPDATE`) |
| **USDT BEP20** | EIP-55 EVM (`0x...`, `m/44'/60'/0'/0/i`, `chainId = 56`) | EIP-1559 / EIP-155 targeting `CANONICAL_CHAIN_CONTRACTS['USDT:BEP20'] = 0x55d398326f99059ff775485246999027b3197955` with **18 decimals** (`parseUnits(..., 18)`) | Keccak-256 + EIP-155 `chainId=56` replay protection + low-S | Rejects `chainId != 56`, non-canonical contract, wrong calldata recipient/amount, or stale pending nonce conflicts; confirmation finality requires 15 canonical blocks + `Transfer` log match |
| **USDT TRC20** | TRON Base58Check (`T...` / `0x41...`, `m/44'/195'/0'/0/i`) | Protobuf serialized `raw_data_hex` triggerSmartContract on `TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t` (`6` decimals) with TAPOS `expiration > now` | **SHA-256(`raw_data_hex` bytes)** — never JSON reserialization; canonical **65-byte `r \|\| s \|\| v` (`v` in `{0, 1}`)** low-S normalized | `signTronProtobufTransactionWithDigestSigner` (`src/lib/blockchain/tron-protobuf-signer.ts`) re-derives `raw_data_hex` via `txPbToRawDataHex`, asserts `sha256(raw_data_hex) == txID`, recovers signer Base58Check address from digest+signature, and runs `verifyTronSignedWithdrawalPayload` |

---

## 2. Independent TRON Quorum Architecture (`src/lib/blockchain/tron.ts`)

Single-provider RPC responses cannot authorize TRON deposit credits or withdrawal broadcasts:
1. **Distinct Upstream Host Requirement:** `probeAndVerifyTronQuorum` normalizes URLs, checks hostname/origin distinctness (`normalizeRpcUrl`), and rejects duplicated/aliased URLs to the same provider (`TRON_QUORUM_PROVIDERS_NOT_DISTINCT`).
2. **Height & Finality Verification:** Both primary and secondary FullNode instances must report numeric non-null heights (`primaryHeight`, `secondaryHeight`) and diverge by at most `maxBlockSkew` (failing closed on missing height or stale divergence).
3. **Genesis Block Consensus:** Calls `fetchTronGenesisBlockId` on both providers (`wallet/getblockbynum { num: 0 }`) when enabled and rejects cross-network mismatches (`mainnet` vs `Shasta`/`Nile` genesis hash) before trusting block/transaction confirmations (`TRON_QUORUM_GENESIS_MISMATCH`).
4. **Current Blocker:** A distinct commercial secondary TRON FullNode URL (`TRON_SECONDARY_RPC_URL`) is not yet configured in the live environment (`nonExportableSigner=false`, no production wallet rows).

---

## 3. Automated Chain-Signing Test Evidence

Executed via `npx tsx --test tests/custody-chain-signing-psbt-evm-tron.test.ts` (**4/4 PASS**):
- **BTC P2WPKH PSBT Test:** Verifies BIP84 mainnet derivation, BIP174 PSBT v2 construction with external `Secp256k1DigestSigner`, canonical low-S signature validation, output destination/change verification, and rejection when tampered output script is injected.
- **LTC P2WPKH PSBT Test:** Uses independent `LITECOIN_MAINNET_PARAMS` (`ltc1q...`, `0xb0` WIF), validates witness input signatures, and asserts Litecoin addresses/networks never collide with Bitcoin parameters.
- **EVM EIP-1559 ETH & USDT ERC20/BEP20 Test:** Signs with external `Secp256k1DigestSigner`, validates recovered `from` signer, exact `chainId` (`1` vs `56`), decoded `0xa9059cbb` calldata, and explicitly rejects `approve` calldata or mismatched recipient/contract.
- **TRON Protobuf Digest Test:** Builds `raw_data` -> `txPbToRawDataHex` -> SHA-256 `txID`, enforces 65-byte `r||s||v` low-S recovery to expected `T...` signer address, passes `verifyTronSignedWithdrawalPayload`, and fails closed when any byte of `raw_data_hex` is modified.

> **Honest Scope Caveat:** All unit/rehearsal tests above use ephemeral in-memory keys and synthetic tx structures. Funded live testnet broadcasts (Bitcoin Testnet3/4, Litecoin Testnet, Sepolia, BSC Testnet, TRON Shasta/Nile) remain unexecuted pending external test RPC credentials and faucet funding.
