# Custody quarantine ACK authentication contract

Status: required security contract; implementation is not yet complete.

## Threat addressed

The gateway currently authenticates its request to a peer and validates the peer TLS server certificate, but the quarantine response is decoded as ordinary JSON. The response is not signed by the peer's configured Ed25519 identity key. TLS endpoint authentication and an unsigned application ACK are not a substitute for an application-level peer signature.

## Required response envelope

Replace the unsigned quarantine response with a versioned envelope. The peer must sign the exact canonical payload below with the Ed25519 private key corresponding to the gateway's configured peer public key.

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

1. Resolve the peer's configured Ed25519 public key for the exact party index in the immutable outbox identity snapshot.
2. Verify the Ed25519 signature over the canonical payload.
3. Require all incident, key, digest, party, session and nonce fields to match the exact request attempt.
4. Enforce a small documented timestamp window and reject timestamps outside it.
5. Ensure the request nonce is unpredictable and unique per attempt; accept it only for the in-flight attempt and reject replayed responses.
6. Require `locked == true`; reject unknown protocol versions and malformed signatures.
7. Persist ACKNOWLEDGED only after all checks pass. Any failure leaves the row PENDING and the key quarantined.

A successful TLS handshake alone must never satisfy these application-level checks.

## Durable outbox identity binding

Each outbox row must persist the canonical `QuarantinePeerIdentitySnapshot` captured before the first network request. The snapshot includes party index, normalized endpoint, Ed25519 public-key fingerprint, box-key fingerprint, and expected TLS SAN.

Before initial dispatch and every restart/periodic retry, recompute the configured snapshot and require exact equality with the persisted snapshot. A missing, malformed, unsupported-version, or mismatched snapshot is a hard failure: do not send the request, do not mark the row acknowledged, and retain the key lock.

Existing rows created before this field existed have no trustworthy historical recipient identity. They must remain blocked for explicit operator-reviewed reconciliation; never populate their snapshot from the current configuration automatically.

## Required regression tests

- Valid ACK signature from the configured peer key is accepted.
- Cross-language canonical-byte test vectors match the Rust implementation byte-for-byte.
- Wrong peer key, malformed signature, missing signature, and unsupported version are rejected.
- Incident ID, key ID, digest, party index, session key, or request nonce mismatch is rejected.
- Expired/future timestamp and replayed request nonce are rejected.
- Endpoint, Ed25519 key, box key, or TLS SAN drift blocks initial dispatch and restart retry.
- Missing/invalid legacy snapshot blocks dispatch without changing PENDING status or removing the key lock.
- A restart preserves the exact snapshot and never silently adopts changed configuration.
- Concurrent retry/ACK persistence remains idempotent.

## Release gate

This document is a specification only. It does not implement or prove the protocol. The custody signer must remain production NO-GO until the implementation, cross-language test vectors, regression tests, and CI results are independently verified.