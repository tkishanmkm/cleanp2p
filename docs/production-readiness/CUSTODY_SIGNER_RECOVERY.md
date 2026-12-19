# WAYONES Production Custody Signer — Recovery & Share Rotation Runbook

*(Summary companion to `services/custody-signer/docs/RECOVERY.md`)*

---

## 1. Proactive Key Share Refresh (`RefreshComplete`)
- Rotates all 3 peers' `poly_point`, `zero_share` seeds, and multiplication OT gadgets **without** changing `pk`, `chain_code`, or user deposit addresses.
- **CRITICAL INVARIANT:** Always overwrite `<key_id>.public_package.json` with the updated post-refresh verifying shares emitted by `run_complete_share_refresh` / `ceremony-refresh` so future `ceremony-repair` operations match current polynomial commitments.

## 2. Single-Peer Loss or Suspected Single-Share Compromise (`Repair + Refresh`)
1. Revoke the lost peer's mTLS certificate and rotate `CUSTODY_PEER_AUTH_SECRET`.
2. Provision clean replacement host with new `KEK_k` and empty `peer<k>-state.db`.
3. Use 2 surviving peers (`repair_term` -> `repair_assemble`) against `<key_id>.public_package.json` to rebuild Peer `k`'s hollow share.
4. Immediately run `run_complete_share_refresh` (`RefreshComplete`) across all 3 peers `{1, 2, 3}` (repaired hollow shares cannot sign until OT & zero-share states are refreshed).
5. Save refreshed shares + updated `public_package.json`, then verify signing across `{1,2}`, `{1,3}`, and `{2,3}`.

## 3. Quorum-Loss (`>= 2` Peers Compromised)
1. Enable kill switch (`npm run emergency:halt`), keep `nonExportableSigner = false`.
2. Drop compromised `key_id` from `CUSTODY_ALLOWED_KEY_IDS`.
3. Provision new 2-of-3 DKG key ID across clean hosts and sweep unaffected addresses under manual incident sign-off.
