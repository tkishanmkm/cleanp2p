# WAYONES Production Custody Signer — Owner Setup Checklist

Complete every step below **in order** before requesting mainnet custody unlock (`nonExportableSigner = true`).

---

## Step 1: Provision Infrastructure (4 Persistent Hosts + Persistent Disks)
- Deploy 3 isolated peer VMs/nodes (`peer-1`, `peer-2`, `peer-3`) in separate accounts/failure domains (`services/custody-signer` compiled with `cargo build --release --locked`).
- Deploy 1 gateway VM/service (`wayones-custody-signer gateway`) that can reach `peer-1..3` over private VPN/mTLS only.
- **Do NOT deploy all 3 peers on the same host, same container host, or Render free ephemeral storage.**

## Step 2: Issue Offline PKI CA & mTLS Certificates
- Generate a private internal PKI root CA.
- Sign leaf TLS server+client certs for `gateway`, `peer-1`, `peer-2`, and `peer-3`.
- Generate `CUSTODY_SIGNER_HMAC_SECRET` (`openssl rand -hex 32`) and `CUSTODY_PEER_AUTH_SECRET` (`openssl rand -hex 32`).
- Provision 3 independent 32-byte `KEK` secrets (`KEK_1`, `KEK_2`, `KEK_3`), one per peer host (`CUSTODY_PEER_KEK_FILE`), stored separately from share ciphertext paths.

## Step 3: Execute 2-of-3 Key Ceremony & HD Verification
- Follow `docs/production-readiness/CUSTODY_SIGNER_KEY_CEREMONY.md`.
- Record resulting public `key_id`, `accountXpub`, `accountZpub`, and root hot-wallet addresses.
- Cross-check deposit index `1, 2, 7, 42` derivations between Rust `derive-address` and `src/lib/crypto/hd-derivation.ts`.
- Perform testnet-only transfers and a live `ceremony-refresh` + simulated peer-loss `ceremony-repair` drill.

## Step 4: Configure Database & Render Secrets (When Ready for Controlled Staging/Mainnet)
- Apply verified Supabase migrations via formal release change window (`20261219100000_custody_signer_durable_state.sql` and pending schema prerequisites after verified backup).
- Configure Render env vars:
  - `CUSTODY_SIGNER_ENDPOINT=https://<gateway-domain>/sign`
  - `CUSTODY_SIGNER_HMAC_SECRET=<gateway-hmac-secret>`
  - `CUSTODY_SIGNER_KEY_ID=<ceremony-key-id>`
  - `CUSTODY_SIGNER_DURABLE_STORE=true`

## Step 5: External Audit & Final Flip Check
- Obtain independent security review covering `services/custody-signer/` + `DKLs23 v0.6.2`.
- Verify PublicAML/KYT transaction screening (`onchainScreening`) gate separately.
- Only after ALL Gate A–L items are closed may PR approval flip `PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner = true`.
