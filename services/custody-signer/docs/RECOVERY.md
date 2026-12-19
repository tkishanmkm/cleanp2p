# WAYONES 2-of-3 Custody Signer — Distributed Share Refresh, Loss Recovery & Revocation Runbook

---

## 1. Routine Proactive Distributed Share Refresh (`RefreshComplete`)

**When to run:** Quarterly rotation, after any staff access change, or after repairing a lost peer.

```bash
wayones-custody-signer distributed-refresh <key_id> <public_package_json>
```

- Uses DKLs23 `refresh_complete_phase1..4` across all `n = 3` peer daemons with `SealedPeerMessage` E2E encryption.
- Properties:
  - Updates polynomial shares (`poly_point`), OT multiplication gadgets (`mul_senders` / `mul_receivers`), and `zero_share` seeds on each peer independently.
  - Merges updated `verifying_shares` into `<key_id>.public_package.json`.
  - Preserves the group public key (`pk`), `chain_code`, exported `accountXpub`/`accountZpub`, and **all existing deposit & hot-wallet addresses** (zero address migration required).
  - Invalidates any previously compromised single share from before the refresh epoch.

---

## 2. Single Peer Loss Recovery (`distributed-repair` + Automatic `RefreshComplete`)

If Peer `k` (`1`, `2`, or `3`) experiences unrecoverable hardware failure or suspected isolated single-share compromise:

1. Immediately revoke Peer `k`'s mTLS client certificate and update Peer `k`'s replacement Ed25519 / ECDH box public keys in `CUSTODY_PEER_DIRECTORY` on `{i, j}` and `CUSTODY_PEER_ENDPOINTS` on Gateway (no shared secret rotation needed because each peer holds an independent keypair).
2. On a clean replacement host for Peer `k`, provision a fresh OS disk, fresh `CUSTODY_PEER_KEK_FILE`, fresh mTLS cert, and fresh SQLite state DB, and boot `wayones-custody-signer peer` for `CUSTODY_PEER_INDEX=k`.
3. Execute the distributed repair command:

```bash
wayones-custody-signer distributed-repair <key_id> <k> <i,j> <public_package_json>
```

   - Helpers `{i, j}` compute sealed DKLs23 `repair_term` values encrypted strictly to replacement Peer `k`'s `box_pubkey_hex` (`SealedPeerMessage`).
   - Replacement Peer `k` calls `repair_assemble`, seals its hollow share locally with its new `KEK_k`, and the coordinator **automatically immediately triggers** `coordinate_distributed_refresh` (`RefreshComplete`) across `{1, 2, 3}` to populate fresh OT/zero-share seeds and update `public_package.json`.
4. Re-verify `pk` unchanged and run a testnet smoke test across `{1,2}`, `{1,3}`, `{2,3}`.

---

## 3. Compromised Gateway / Attestor / Quorum Incidents

### Compromised Gateway Host
- **What an attacker can/cannot do:** Gateway holds **zero key shares** (`KEK` absent) and **cannot mint `SignedPolicyAuthorization` attestations**. Peers reject tampered destinations, amounts, or unsigned intents even from an authenticated Gateway.
- **Response:** Revoke `gateway.custody.internal` mTLS cert and `CUSTODY_TRUSTED_GATEWAY_PUBKEY_HEX` on all 3 peers; provision fresh Gateway Ed25519 key + mTLS cert + HMAC secret.

### Compromised Policy Attestor Key
- **Response:** Remove old `attestorKeyId` from `CUSTODY_TRUSTED_ATTESTOR_PUBKEYS` on both Gateway and all 3 Peers immediately; revoke any suspicious `attestationId`s via `CUSTODY_REVOKED_ATTESTATIONS`; issue fresh HSM/external Ed25519 attestor keypair.

### Interrupted Signing or Ceremony Session After Crash / Restart
- On peer restart, `DurableState::open()` executes `retire_interrupted_sessions_on_startup()`, permanently retiring all in-flight `peer_seen_sessions` (`phase_completed BETWEEN 1 AND 3`) and `peer_ceremony_sessions` (`phase_completed BETWEEN 1 AND 3`) to `phase_completed = -1` (`CUSTODY_PEER_SESSION_INTERRUPTED_RETIRED`). In-flight protocol sessions are never resumed across restarts.
- In PostgreSQL, `retire_interrupted_custody_signer_operations()` transitions expired incomplete `RESERVED`/`SIGNING` rows to `'EXPIRED'`, while preserving `'SIGNED'`/`'BROADCASTED'`/`'CONFIRMED'` rows for exact-byte idempotent recovery without minting a second transaction.

### Compromised Threshold (`>= 2` Shares Compromised)
1. Activate WAYONES `global_kill_switch_active = true` (`npm run emergency:halt`), disabling all withdrawals, sweeps, transfers, and new deposit allocations.
2. Execute emergency key-ID revocation on Gateway & Peers (`CUSTODY_ALLOWED_KEY_IDS` removes compromised `key_id`).
3. Perform a brand-new distributed 2-of-3 DKG under new `key_id` + fresh KEKs on clean hosts.
4. Sweep remaining unaffected assets to the newly ceremony-derived hot wallets before re-enabling operations under audit sign-off.

---

## 4. Legacy Exportable Vault Key Decommissioning

Do NOT delete legacy Render/Vault private-key or mnemonic variables until:
1. Full balance and historical deposit address inventory completes against on-chain UTXO/account state.
2. All funds on legacy derived addresses are swept to new threshold-controlled wallets or explicitly reconciled.
3. Archived encrypted emergency recovery record is verified offline.
