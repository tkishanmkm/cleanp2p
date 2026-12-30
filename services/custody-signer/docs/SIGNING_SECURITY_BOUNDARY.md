# WAYONES Custody Signer — Mandatory Signing Security Boundary

## Enforced Order of Operations (`PeerDaemonState::handle_round1`)
Every signing request on a peer executes the following fail-closed sequence with **no bypass flags or debug overrides**:

1. **Allowlist & Policy Intent Verification:** `allowed_key_ids` check, `verify_signing_intent_policy`, and `verify_signed_policy_authorization` (Ed25519 policy attestor signature + KYT + approvals + expiry).
2. **Share Unsealing:** `unseal_party_share` via `open_share_file_no_follow` (rejects symlinks/reparse points, enforces size bounds and Unix `0o600` ownership/permissions, verifies envelope SHA-256 and AES-256-GCM AAD).
3. **Mandatory Canonical Package & Share Verification (`verify_local_share_with_authenticated_package`):**
   - Requires a `COMMITTED` receipt in `peer_public_packages` (fails closed on missing or `RESERVED` receipts).
   - Loads `<key_id>.public_package.v1.json` via `open_share_file_no_follow`, verifies file SHA-256 against the SQLite receipt, and verifies `key_id`, `epoch`, `ceremony_id`, and `session_id_hex`.
   - Verifies all 3 peer Ed25519 attestations against `peer_directory` (`verify_authenticated_public_package`).
   - Verifies local `Party.session_id`, `chain_code`, and `pk` match the authenticated package.
   - Executes `verify_party_share_against_public_package(&root_party, &auth_pkg.public_package, self.party_index)` (`G * poly_point == verifying_share[party_index]`, `threshold == 2`, `share_count == 3`, all 3 verifying shares present).
4. **Derivation & Chain Reconstruction:** `derive_party_for_intent` and `reconstruct_chain_signing_task` (EVM RLP/EIP-2718, TRON raw_data SHA-256, BTC BIP-143 P2WPKH; `LTC` explicitly disabled).
5. **At-Most-Once Reservation & Signing:** Only after all checks above pass does the peer call `reserve_peer_attestation_task`, `record_peer_phase`, and `effective_party.sign_phase1(&data)`.

The same `verify_local_share_with_authenticated_package` boundary is also enforced in `validate_key_share_preflight`, `handle_refresh_phase1`, and `handle_repair_term`.
