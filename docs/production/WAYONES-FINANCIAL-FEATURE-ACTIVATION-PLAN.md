# WAYONES — Staged Financial Feature Activation Plan

**Date:** 2026-12-16  
**Rule:** Never enable all financial features simultaneously. Every stage requires its prerequisite Launch Gate(s) to pass, monitored canary limits, and verified emergency halt readiness.

---

## Current Baseline (Safe Closed State — Keep Until Prerequisites Clear)
- `withdrawals_enabled = false`, `utxo_withdrawals_enabled = false`, `global_kill_switch_active = true`, `prevent_withdrawals = true`, Cron 17/18/19 `active = false`.
- `PRODUCTION_FUNDS_CAPABILITIES` (`nonExportableSigner=false`, `onchainScreening=false`) fails closed in code.
- **Action Required Immediately:** Flip `system_settings.prevent_transfers = true` and `system_settings.prevent_new_trades = true` via authenticated admin UI (`/adminnarayan/system-controls`) until `445458fd` is replaced (blocked locally without an authenticated admin web session).
- **Phase II Migrations & Hardening Prepared:** Created & PG17-rehearsed (`10/10`) `20261216100000` (`asset_networks`), `20261216101000` (4-row orphan quarantine), `20261216102000` + `src/lib/security/distributed-rate-limit.ts` (multi-instance PG buckets), `20261216103000` (`expire_p2p_trade` admin check), `src/lib/custody/non-exportable-signer.ts`, `src/lib/compliance/onchain-kyt-screening.ts`, and `src/lib/blockchain/tron.ts` `probeAndVerifyTronQuorum`; kept fail-closed until verified DB backup, HSM/KMS gateway, KYT API, and 2nd TRON RPC endpoint are provisioned.

---

## Stage-by-Stage Canary Activation Sequence

| Stage | Capability Activated | Mandatory Prerequisites (Launch Gates) | Canary Guardrails & Monitoring | Rollback Trigger |
|---|---|---|---|---|
| **Stage 0** | App Auth, Profiles, Public Marketplace Read-Only | Gates 1 & 8 (Render `wayones` upgraded + merged commit live + `/api/health` + `exec-sql` removed + leaked password check enabled) | Keep all financial switches & Didit **OFF** | HTTP 5xx spike or middleware error |
| **Stage 1** | Didit KYC+AML Verification | Gate 9 (Owner funds Didit, publishes `237880ce-...`, sets `DIDIT_*` env vars, verifies live webhook) | Enable Didit only; verify KYC state transitions for 2 internal test accounts | Webhook signature failure or stale callback status |
| **Stage 2** | Custodial Address Provisioning & **Deposits (Small Cap)** | Gates 2, 3 & 4 (HSM/KMS signer attested, `asset_networks` reconciled, `onchainScreening=true`, TRON 2nd RPC active, all 6 testnet E2E funded runs PASS) | Enable `deposit-confirmation` Cron 19 (`active=true`) for allowlisted canary users & strict max single deposit; verify ledger credit vs tx receipt | Any mismatch between confirmed deposit receipt, ledger sum, and address owner |
| **Stage 3** | **Internal Transfers** | Stage 2 + Gate 5 (`prevent_transfers = false` only after deployed hardening release + `reconcile-ledger` alerting active) | Monitor `transfers` fees & `ledger_entries` hourly reconciliation | Non-zero reconciliation diff -> set `prevent_transfers=true` |
| **Stage 4** | **P2P Marketplace & Escrow Settlement** | Stage 3 + Gate 5 + verified Tier-2 KYC enforcement (`20261216090000` trade chat guards applied) | Low trade limit per trade (`max_trade_usd`), canary cohort | Dispute anomaly, stuck escrow, or ledger imbalance -> `prevent_new_trades=true` |
| **Stage 5** | **Sweeps & Withdrawals (EVM/TRON first, then UTXO BTC/LTC)** | Stage 4 + Gate 6 (non-exportable signer rejecting tampered intents verified, Cron 17/18 configured, 2-admin / 2FA velocity caps) | Small daily withdrawal limit; dual-admin review queue above threshold; UTXO (`utxo_withdrawals_enabled`) enabled separately after EVM/TRON soak | Nonce divergence, KYT hit, broadcast failure -> `withdrawals_enabled=false` + `global_kill_switch_active=true` |
