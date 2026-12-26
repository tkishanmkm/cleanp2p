# DKLs23 Durable Quarantine Protocol Contract

**Status:** design/audit artifact; not an implementation or production approval  
**Date:** 2026-12-26  
**Applies to:** pinned DKLs23 v0.6.2 at `beb6d3b066f870421e1707a22bd400b735e300d7`

## Verified implementation facts

1. The peer daemon has a stable numeric party identity (`PeerDaemonState.party_index`) and a trusted peer directory keyed by party index. Configuration validation requires each directory key to equal `TrustedPeerIdentity.party_index`, and validates unique Ed25519 and box public keys.
2. The gateway peer endpoint configuration also identifies each endpoint by `party_index`; the HTTP transport stores clients keyed by that index.
3. The peer durable SQLite schema currently has replay, attestation, signing-session, and ceremony-session tables, but no persistent quarantine/ban table.
4. The peer handlers for signing rounds, DKG phases, refresh phases, and repair validate the key against `allowed_key_ids`; no common durable quarantine guard currently blocks those operations.
5. `PeerTransport` currently exposes signing, DKG, refresh, and repair methods, but no authenticated quarantine/lock operation.
6. The typed abort transport change preserves DKLs23 `Abort` data at the peer HTTP boundary. It does not yet persist or distribute a ban. The gateway's first-failed-quorum behavior is a conservative stop, not a permanent quarantine mechanism.
7. No hosted CI run or status check was reported for the typed-abort PR at the time of this audit.

## Security invariant

If any participant returns `AbortKind::BanCounterparty(p)`, the affected key must not be used by any signing, DKG, refresh, repair, recovery, or share-maintenance operation until an explicit, audited recovery ceremony completes. The counterparty index must be interpreted using the DKLs23 party-index namespace and authenticated roster; it must never be guessed from HTTP request order or array position.

A recoverable abort is not itself a ban. A malformed, missing, unauthenticated, or unparseable abort must fail closed for the affected signing operation. It must not be silently downgraded to a recoverable error.

## Required implementation design

### 1. Durable local state on every peer

Add a schema-versioned table keyed by `(key_id, banned_party_index)`, with immutable incident identity and fields for abort phase, local party index, reason encoding, authenticated reporter identity, session/ceremony ID, evidence digest, creation time, and propagation status. Use a transaction and uniqueness constraints so repeated reports are idempotent and conflicting incident payloads are rejected.

Also add an affected-key lock state. A BanCounterparty incident must atomically lock the key locally before acknowledging receipt. Startup must load this state before serving any RPC.

### 2. Common operation guard

Every peer operation that can use or modify a key share must consult the durable lock/ban state before unsealing a share or creating protocol state. This includes all signing rounds, all DKG and refresh phases, repair term/assemble, recovery, and any future export or maintenance path. Tests must prove that restart does not clear the lock.

### 3. Authenticated propagation and acknowledgement

Add a dedicated gateway-to-peer quarantine RPC protected by the same production mTLS, gateway role, Ed25519 request signature, timestamp, and nonce replay protections as existing peer RPCs. Bind the signed payload to the key ID, incident ID, DKLs23 party index, abort kind/reason, reporter party, session, and evidence digest.

The gateway must persist its own key lock first, then send the exact incident to every configured peer, verify each acknowledgement is authenticated and bound to the same incident digest, and keep the key globally unavailable unless every configured peer has durably acknowledged. A timeout or partial acknowledgement leaves the key locked and propagation pending; it must never cause a retry using a different quorum.

Each peer must independently validate that the banned index belongs to its configured roster, record the incident durably, lock the affected key, and acknowledge only after the database transaction commits. Repeated identical incident delivery must be idempotent.

### 4. Gateway enforcement

Before reserving any signing intent, the gateway must reject a key with an active quarantine record. It must also reject in-flight operations if quarantine is raised during execution, and must never return a signature after a ban incident is observed. The quarantine check and intent reservation must be serialized to avoid a race.

### 5. Recovery

There is no automatic unban, timeout, TTL, or administrative boolean override. Recovery requires an operator-reviewed incident, peer credential/host investigation, revocation or replacement of the affected peer identity, a separately authorized share-repair or DKG/refresh ceremony, address/public-key invariance verification, and two-person approval. Recovery itself must be recorded in the tamper-evident audit chain and acknowledged by every peer.

## Required tests before merge

- Serialize/deserialize the pinned DKLs23 Abort and preserve all fields, including party indexes and reason.
- A valid BanCounterparty incident durably locks the key on every peer and gateway.
- Restart each peer and gateway; the lock remains active.
- Attempt every signing, DKG, refresh, repair, recovery, and maintenance route while locked; all are rejected before share unseal or protocol state mutation.
- A peer that does not acknowledge keeps the gateway key locked and blocks all signing.
- Replayed identical incidents are idempotent; conflicting incidents are rejected and audited.
- Forged, stale, replayed, wrong-roster, wrong-key, wrong-session, and wrong-digest quarantine messages are rejected.
- A Recoverable abort does not create a permanent ban; malformed aborts stop the current operation fail-closed.
- Concurrent signing reservation and quarantine cannot race to produce a signature after quarantine.
- Recovery requires the complete explicit ceremony and cannot be invoked by ordinary signing credentials.

## Release gate

This document does not implement the protocol. The signer must remain disabled for mainnet signing, sweeps, and withdrawals until the durable quarantine protocol is implemented, adversarially tested, independently reviewed, deployed to all peers, and verified with production peer identity and key-ceremony evidence. No migration or production configuration was changed by this audit.
