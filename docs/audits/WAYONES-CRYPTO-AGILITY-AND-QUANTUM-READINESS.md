# WAYONES — Cryptographic Inventory, Agility & Post-Quantum Readiness

**Audit Date:** 2026-12-16  
**Standards Baseline:** NIST FIPS 203 (ML-KEM / Kyber), FIPS 204 (ML-DSA / Dilithium), FIPS 205 (SLH-DSA / SPHINCS+), NIST SP 800-131A / IR 8547, OWASP ASVS 5.0 V6.

> **Honest Scope Statement:** WAYONES is **NOT quantum-proof**. No claim of quantum-resistance is made. Bitcoin, Ethereum, BSC, Litecoin, and TRON transactions are constrained by Layer-1 consensus signature rules (`secp256k1` ECDSA / Schnorr) until those underlying blockchains adopt post-quantum signature schemes. Application encryption upgrades do NOT protect existing L1 elliptic-curve blockchain keys against CRQC (Cryptanalytically Relevant Quantum Computers).

---

## 1. Current Cryptographic Inventory

| Surface / Subsystem | Algorithm / Primitive Observed | Key / Secret Source | Agility / Versioning | Quantum Exposure Assessment |
|---|---|---|---|---|
| **Transport (Browser -> Render, Render -> Supabase/B2/RPCs)** | TLS 1.2 / TLS 1.3 (`https://` enforced on Render & Supabase/B2 endpoints) | Managed platform certs (Render / Cloudflare / Supabase) | Negotiated by CDN / Node TLS stack | **Harvest-Now-Decrypt-Later (HNDL):** Classical ECDHE key exchange; migrate edge/TLS termination when platform providers enable hybrid X25519+ML-KEM-768 (FIPS 203) |
| **User & Admin 2FA TOTP Secrets** | **AES-256-GCM** (`createCipheriv('aes-256-gcm')`, 12B IV, 16B tag) (`user-2fa-crypto.ts`, `admin-2fa-crypto.ts`) | Dedicated 256-bit `USER_2FA_ENCRYPTION_KEY`, `ADMIN_2FA_ENCRYPTION_KEY` (fail-closed) | Prefix-versioned (`v1:enc:<iv>:<tag>:<ct>`) | **Symmetric AES-256** retains ~128-bit security under Grover's algorithm (adequate near-term); keep envelope prefix ready for `v2:enc:` rotation |
| **2FA Session Cookies & Recovery Peppers** | **HMAC-SHA256** via **HKDF-SHA256** key separation (`crypto.hkdfSync('sha256', key, 'PAXONES_2FA_HKDF_SALT_V1', ...)`) | Derived from dedicated 2FA keys | Versioned context info strings | Symmetric HMAC-SHA256 (~128-bit collision/256-bit preimage); easily agile to SHA-3 / KMAC |
| **Backblaze B2 Private Media & KYC** | **AES-256-GCM** (`private-b2-encryption.ts`) | Dedicated 256-bit `B2_PRIVATE_DATA_ENCRYPTION_KEY` | Binary envelope header `PAXONES_B2_PRIVATE_V1` | **HNDL Risk on KYC Docs:** Long-lived identity documents stored encrypted at rest; AES-256 is strong today, maintain key-rotation & strict data-retention/deletion lifecycle to shrink HNDL window |
| **Webhook Verification (Didit / Alchemy / Worker HMAC)** | **HMAC-SHA256** (raw body + timestamp window) / Ed25519 where vendor specifies | Dedicated provider webhook secrets | Vendor-dictated per webhook version | Auth-only (non-HNDL confidential, authenticates live transport); upgrade as vendors adopt PQC signatures |
| **Auth Passwords & JWTs** | Supabase GoTrue (`bcrypt`/Argon2 hashes; RS256/HS256 JWTs managed by Supabase Auth) | Supabase Auth project config | Key ID / JWKS managed by Supabase | Asymmetric JWT signing (RS256/ES256) vulnerable to future CRQC signature forgery; migrate when Supabase Auth adds FIPS 204/205 support |
| **Blockchain Signing (BTC/LTC/ETH/BSC/TRON)** | `secp256k1` ECDSA / BIP-32/39/44/84 HD derivation (`ethers`, `bitcoinjs-lib`, `ecpair`, `tiny-secp256k1`) | Custody Vault (`nonExportableSigner=false` currently; target KMS/HSM/MPC) | Strictly coupled to L1 consensus protocols | **Protocol-Constrained:** Public-key reuse exposes public keys on-chain after first spend; mitigate today by avoiding address reuse (UTXO fresh change) & separating hot/cold custody tiers |

---

## 2. Crypto-Agility & Phased Post-Quantum Migration Plan

1. **Maintain Strict Envelope Versioning (`v1:enc:` -> `v2:` / `PAXONES_B2_PRIVATE_V2`):**
   - Never hardcode unversioned ciphertexts. Support decrypting `v1` and re-encrypting lazily or via batch rotation to `v2` (e.g., KMS envelope encryption / hybrid key wrapping with FIPS 203 ML-KEM-768+X25519 once Node.js OpenSSL 3.5+ LTS runtime support stabilizes in Render/Node).
2. **Eliminate Homemade Crypto & Centralize Crypto Wrappers:**
   - Continue routing all encryption strictly through `user-2fa-crypto.ts`, `admin-2fa-crypto.ts`, and `private-b2-encryption.ts` (`node:crypto` primitives only).
3. **Shrink Long-Term HNDL Exposure (KYC PII Retention):**
   - Enforce minimum-necessary B2 retention & automated deletion cleanup (`cron/process-account-deletion-cleanup`) aligned with legal retention periods (FIU-IND PMLA 5-year statutory retention vs redundant ephemeral captures) so archived PII exposure is bounded.
4. **TLS Hybrid Key Agreement Tracking:**
   - Verify Render/Cloudflare upstream TLS terminates with X25519MLKEM768 hybrid KEM support when enabled on Render's proxy tier.
5. **Blockchain Protocol Readiness Monitoring:**
   - Track Bitcoin BIPs (post-quantum Taproot/Lamport/SLH-DSA proposals), Ethereum ERC/PQC EIPs (Account Abstraction EIP-4337/7702 + ML-DSA/Falcon verification precompiles), and TRON protocol roadmaps. Do not substitute non-standard cryptography onto L1 transactions.
