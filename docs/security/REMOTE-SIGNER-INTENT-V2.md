# WAYONES remote signer intent contract — v2

Status: source-side policy and envelope verification hardened; no production signer endpoint is provisioned or integrated into the financial workers.

## Digest binding

The v2 SHA-256 signing-intent digest includes the immutable transaction fields and a deterministic representation of the entire supported policy context:
- KYT decision and screening reference;
- initiator, wallet and spend-limit fields;
- destination allowlist;
- approval identities, roles, TOTP flags, timestamps and approval digests;
- EVM calldata;
- UTXO inputs and outputs;
- TRON raw protobuf data;
- expected signer public key evidence.

Arrays with set semantics are sorted before hashing. The version marker is `wayones-signing-intent-v2`. A signer gateway must implement the same canonicalization and reject unknown/unsupported versions; it must not recompute a v1 digest.

## Mandatory pre-signing evidence

All financial signing intents require a policy context with an explicit `APPROVED` KYT decision and non-empty screening reference.
- ERC20/BEP20: exact calldata is mandatory and is checked against the approved recipient and amount. Only ERC-20 `transfer` is allowed for token payouts; native EVM transfers must have empty calldata.
- BTC/LTC: a non-empty, duplicate-free UTXO input and output plan is mandatory; the returned transaction must spend exactly the approved outpoints, reproduce every approved output/change amount, and remain within the fee ceiling.
- TRC20: raw protobuf data is mandatory and its SHA-256 digest must match `nonceOrUtxoDigest` and the returned transaction hash; the recovered signer address must equal the approved source wallet.
- EVM: returned calldata must exactly match the approved calldata, and gas limit multiplied by maximum gas price must remain within the approved fee ceiling.

## TRON response verification

A TRON signer response is accepted only when:
- raw protobuf data is present and its SHA-256 equals the approved `nonceOrUtxoDigest` and returned transaction hash;
- signature is exactly 65-byte `r || s || v`;
- r/s are canonical low-S secp256k1 values;
- recovery byte is valid;
- recovered public key maps to the exact approved source TRON address.

A signature with a valid shape but from a different key is rejected.

## Release boundary

The source-side verifier does not create an HSM/KMS service. The following remain required before release:
- independently operated signer endpoint with non-exportable key material and secure key ceremony;
- implementation of the v2 digest protocol in that endpoint;
- authenticated request timestamp/replay protection, key ID binding, strict response schema and bounded timeouts;
- production worker integration for EVM, TRON and BTC/LTC, including durable signed-payload persistence and exact-byte recovery;
- independent key recovery/rotation test and external security review.

Production capability gates remain closed until all of those controls are proven.
