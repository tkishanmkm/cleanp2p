# WAYONES 2-of-3 Custody Signer — Share Refresh, Loss Recovery & Revocation Runbook

---

## 1. Routine Proactive Share Refresh (`RefreshComplete`)

**When to run:** Quarterly rotation, after any staff access change, or after repairing a lost peer.

- Uses DKLs23 `refresh_complete_phase1..4` across all `n = 3` peers.
- Properties:
  - Updates polynomial shares (`poly_point`), OT multiplication gadgets (`mul_senders` / `mul_receivers`), and `zero_share` seeds.
  - Preserves the group public key (`pk`), `chain_code`, exported `accountXpub`/`accountZpub`, and **all existing deposit & hot-wallet addresses** (zero address migration required).
  - Invalidates any previously compromised single share from before the refresh epoch.

---

## 2. Single Peer Loss Recovery (`Repair` + Mandatory `RefreshComplete`)

If Peer `k` (`1`, `2`, or `3`) experiences unrecoverable hardware failure or suspected isolated single-share compromise:

1. Immediately revoke Peer `k`'s mTLS client certificate and rotate `CUSTODY_PEER_AUTH_SECRET` on Peers `{i, j}`.
2. On a clean replacement host for Peer `k`, provision a fresh OS disk, fresh `KEK_k`, and fresh SQLite state DB.
3. Run DKLs23 `repair_term` on surviving healthy peers `{i, j}` (quorum 2) targeting `party_index = k`, with a unique `repair_id`.
4. Run `repair_assemble` against `<key_id>.public_package.json` to reconstruct Peer `k`'s hollow share.
5. **MANDATORY:** Immediately run `run_complete_share_refresh` (`RefreshComplete`) across all 3 peers `{1, 2, 3}` before resuming signing.
   - As enforced by DKLs23 `v0.6.2`, a repaired hollow share lacks OT/zero-share seeds until a complete refresh restores fresh multiplication/zero-share state.
6. Re-verify `pk` unchanged and run a synthetic `verifyReconstructedSignedEnvelope` smoke test across `{1,2}`, `{1,3}`, `{2,3}`.

---

## 3. Compromised Threshold (`>= 2` Shares Compromised or Suspected)

If 2 or more peer hosts/shares or 2 KEKs + sealed shares are compromised simultaneously:

1. Activate WAYONES `global_kill_switch_active = true` (`npm run emergency:halt`), disabling all withdrawals, sweeps, transfers, and new deposit allocations.
2. Execute emergency key-ID revocation on the gateway (`CUSTODY_ALLOWED_KEY_IDS` removes compromised `key_id`).
3. Perform a brand-new 2-of-3 DKG under new `key_id` + fresh KEKs on clean hosts.
4. Sweep remaining unaffected assets to the newly ceremony-derived hot wallets before re-enabling operations under audit sign-off.

---

## 4. Legacy Exportable Vault Key Decommissioning

Do NOT delete legacy Render/Vault private-key or mnemonic variables until:
1. Full balance and historical deposit address inventory completes against on-chain UTXO/account state.
2. All funds on legacy derived addresses are swept to new threshold-controlled wallets or explicitly reconciled.
3. Archived encrypted emergency recovery record is verified offline.
