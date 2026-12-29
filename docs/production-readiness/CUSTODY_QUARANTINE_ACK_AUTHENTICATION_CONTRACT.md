# Custody quarantine ACK authentication contract

Status: implemented in the PR #119 candidate; local verification passed on 2026-12-29. This is not a production approval.

## Threat addressed

The gateway authenticates its request to a peer and validates the peer TLS server certificate. The PR candidate now requires a versioned application-level Ed25519 signature over the acknowledgement payload; unsigned JSON acknowledgements are not accepted. The durable outbox also pins each recipient's public identity and endpoint before any fan-out request is sent.

## Required response envelope

The peer returns the versioned envelope below and signs the exact canonical payload with the Ed25519 private key corresponding to the gateway's configured peer public key.

Required payload fields:

- `protocol`: fixed string `wayones-peer-quarantine-ack-v1`
- `incidentId`: exact request incident ID
- `keyId`: exact request key ID
- `incidentDigest`: exact request digest
- `partyIndex`: peer's own configured party index
- `locked`: must be `true`
- `requestNonce`: fresh gateway-generated nonce for this HTTP attempt
- `sessionKey`: exact request session key
- `issuedAt`: UTC Unix timestamp in seconds

Envelope fields:

- `payload`: the typed payload above
- `signature`: lowercase hex Ed25519 signature over the protocol's canonical binary payload bytes

Canonicalization must be deterministic and versioned. Implementations must not sign arbitrary map serialization. The current Rust primitive defines the bytes as the ASCII domain separator `WAYONES-PEER-QUARANTINE-ACK-V1`, followed by the nine payload fields in the exact struct order, each prefixed by a four-byte unsigned big-endian byte length. The fields are protocol, incident ID, key ID, lowercase incident digest, one-byte party index, one-byte boolean (`1` only), request nonce, session key, and signed 64-bit big-endian issued-at seconds. Each field is limited to 4096 bytes. This is a binary protocol ABI, not UTF-8 JSON. Cross-language implementations must reproduce these exact bytes and publish test vectors before rollout.

## Gateway verification requirements

Before persisting an ACK, the gateway must:

1. Recompute the current peer identity snapshot and require exact equality with the snapshot persisted for that party index; only then resolve the configured Ed25519 public key.
2. Verify the Ed25519 signature over the canonical payload.
3. Require all incident, key, digest, party, session and nonce fields to match the exact request attempt.
4. Enforce a small documented timestamp window and reject timestamps outside it.
5. Ensure the request nonce is unpredictable and unique per attempt; accept it only for the in-flight attempt and reject replayed responses.
6. Require `locked == true`; reject unknown protocol versions and malformed signatures.
7. Persist ACKNOWLEDGED only after all checks pass. Any failure leaves the row PENDING and the key quarantined.

A successful TLS handshake alone must never satisfy these application-level checks.

## Durable outbox identity binding - implemented

The gateway serializes a strict `GatewayQuarantineOutboxPayload` containing the original request and the complete `BTreeMap` of `QuarantinePeerIdentitySnapshot` values. The same immutable envelope is persisted in every peer fan-out row in the atomic lock/outbox transaction before the first network request.

Each snapshot includes version, party index, normalized endpoint, SHA-256 fingerprints of the Ed25519 and box public keys, and expected TLS SAN. The gateway recomputes the complete roster snapshot before initial dispatch and on every restart/periodic retry. Exact equality is required across all dimensions; a missing, malformed, unsupported-version, or mismatched snapshot blocks dispatch and acknowledgement while retaining the key lock.

Legacy bare-request rows do not deserialize as the new strict envelope and are rejected by the reconciler. Their identity is never silently populated from current configuration. The state layer also rejects missing, malformed, wrong-roster, and changed snapshots, and an existing outbox cannot be replayed with a different snapshot.

## Regression coverage and interoperability vectors

Locally implemented and verified on 2026-12-29:

- Valid ACK signatures are accepted only under the pinned peer key; wrong peer keys and tampered payloads are rejected.
- Unsupported protocol, unlocked payload, stale timestamp, wrong nonce, wrong session, and cross-incident/key/digest/party bindings are rejected.
- Snapshot normalization and deterministic serialization are tested; endpoint, Ed25519 key, box key, TLS SAN, and roster drift are rejected.
- Missing/malformed snapshots and legacy bare-request payloads are rejected without removing the key lock.
- Reusing an incident with a changed identity snapshot is rejected; persisted snapshot data survives the outbox read/restart path.
- The real HTTP peer restart/reconciliation test verifies persisted signed ACK recovery and exactly-once durable acknowledgement.
- The endpoint-drift restart test proves changed peer endpoint configuration fails closed without acknowledging the row.

A public deterministic interoperability vector is published at `services/custody-signer/tests/quarantine_ack_v1_vector.json`. It includes the exact 225-byte canonical payload, expected Ed25519 public key and signature, and an explicitly test-only private seed. Independent Node.js and Rust implementations both reproduce the same canonical bytes and signature:
- Node test: `node --test tests/quarantine_ack_v1_vectors.test.mjs`.
- Rust test: `cargo test --locked published_node_interop_vector_matches_rust_encoding_and_signature`.
- The GitHub custody-signer workflow runs the Node 22 vector test as well as the Rust suite.

The Rust and Node vector tests and Rust formatting check passed locally on the follow-up worktree. Full exact-head Rust tests, strict Clippy and hosted CI for the vector follow-up are recorded separately after completion.

## Remaining release requirements

- Complete independent multi-host 2-of-3 operational drills and external security review.
- Obtain successful hosted CI for the follow-up commit containing the interoperability vector.

## Release gate

The protocol implementation and its Rust/Node interoperability vector are present in the PR #119 candidate. The exact-head real-peer restart, signed-ACK and endpoint-drift acceptance tests have passed. This contract remains the normative specification; local tests do not replace hosted CI for the follow-up commit, independent security review, or production key-ceremony evidence. The custody signer must remain production NO-GO until the independent infrastructure, key-protection and operational gates are separately verified.