# WAYONES — Custody Key Ceremony & Attestation Protocol

**Security Rule:** NEVER place private keys, seed phrases, BIP39 mnemonics, `xprv` strings, KMS API secrets, or HMAC secrets into Git, chat transcripts, logs, tickets, or ordinary workspace files. This ceremony collects ONLY hardware metadata, public extended keys (`xpub`), uncompressed public keys, and expected derived addresses.

---

## 1. Derivation Standards & Paths (Locked Across Application & Tests)

| Family | Coins / Tokens Covered | Standard | Account Derivation Path | Address Index Constraints |
|---|---|---|---|---|
| **Bitcoin** | `BTC` | BIP84 Native SegWit (`bc1q`) | `m/84'/0'/0'` -> `/0/{index}` | `index >= 1` (`0` reserved/forbidden) |
| **Litecoin** | `LTC` | BIP84 Native SegWit (`ltc1q`, `LITECOIN_MAINNET_PARAMS`) | `m/84'/2'/0'` -> `/0/{index}` | `index >= 1` (`0` reserved/forbidden) |
| **Ethereum / BSC** | `ETH`, `USDT_ERC20` (`chainId=1`), `USDT_BEP20` (`chainId=56`) | BIP44 / EIP-55 | `m/44'/60'/0'/0` -> `/{index}` | `index >= 1`; shared `0x...` address |
| **TRON** | `USDT_TRC20` | BIP44 / Base58Check (`T...`) | `m/44'/195'/0'/0` -> `/{index}` | `index >= 1` |

---

## 2. Deposit XPUB Ceremony (Watch-Only Server Environment)

1. Generate deposit HD entropy on an air-gapped / offline hardware security device under two-person custody witness; split physical backup shares securely offline.
2. Export **account-level public keys ONLY**:
   - `DEPOSIT_BTC_XPUB`
   - `DEPOSIT_LTC_XPUB`
   - `DEPOSIT_ETH_XPUB`
   - `DEPOSIT_TRX_XPUB`
3. Run offline address-vector parity against independent derivation hardware at test indexes (`1`, `7`, `316`) without exporting private keys.
4. Set `XPUB_ONLY_DERIVATION_MODE=true` on the web/application runtime and confirm `DEPOSIT_HD_MNEMONIC` is NEVER present on Next.js web containers.
5. Record the deterministic SHA-256 `xpub_fingerprint` tuple in `hot_wallet_config` / production release attestation before provisioning customer index `1`.

---

## 3. Hot-Wallet Signer Ceremony (AWS KMS / GCP Cloud HSM / Institutional MPC)

1. Create dedicated non-exportable `secp256k1` signing keys inside Cloud HSM / AWS KMS (`ECC_SECG_P256K1`) or MPC vaults (separate key material per failure domain where operational policy dictates):
   - Record Key ARN / Resource ID + **uncompressed secp256k1 public key** + derived canonical hot-wallet public address (`0x...`, `T...`, `bc1q...`, `ltc1q...`).
2. Bind IAM / policy permissions so ONLY the isolated signing gateway service can invoke `Sign` / `AsymmetricSign`, conditioned on a valid `SigningIntentContract` verification + dual admin 2FA approval (`> $2,000`).
3. Verify test signature generation using a **synthetic dry-run digest**, recover the exact signer address (`ecrecover` / `recoverTronAddressFromProtobufDigest` / witness hash), and confirm key export fails (`ExportPrivateKey` denied / unsupported).
4. Document emergency incident freeze (`global_kill_switch_active=true`, Cron pause) and pre-staged replacement cold-sweep key IDs in the incident runbook.
