# WAYONES custody signer — free-tier feasibility and minimum production boundary

**Date:** 2026-12-26  
**Disposition:** NOT APPROVED for customer funds. No free-only production signer topology is currently verified.

## Decision

Keep the existing Rust DKLs23 2-of-3 custody signer. Do not replace it with a single-key signer, move private shares into Supabase/Cloudflare application secrets, use the web application as a signing peer, or bypass the signer for sweeps/withdrawals.

A smaller deployment is not the same as a weaker trust model. The minimum safe topology remains:
- one isolated signing gateway;
- three independently administered/persistently available MPC peer hosts, with a 2-of-3 signing threshold;
- distinct peer identities and protected per-peer share-encryption keys;
- authenticated mTLS peer transport;
- a policy attestor isolated from the application and gateway;
- durable replay/idempotency/audit state and fail-closed KYT/policy authorization.

## Free-tier hosting assessment

### Cloudflare Workers Free

Cloudflare's current Workers Free limits include 10 ms CPU per HTTP request and 10 ms per Cron Trigger, 100,000 requests/day, and 128 MB memory. Durable Objects on Workers Free also run under the Workers CPU limit. This is suitable for lightweight routing, authentication, policy checks and queue coordination, not a native Rust MPC peer executing multi-round threshold ECDSA. A Worker/DO is not an always-on independent machine with a separate hardware trust boundary.

Official limits: https://developers.cloudflare.com/workers/platform/limits/

### Render Free

Render explicitly says Free instances should not be used for production. Free web services spin down after 15 minutes without inbound traffic, take about one minute to wake, have ephemeral local filesystems, may restart at any time, and share 750 free instance hours per workspace per month. Background workers and cron jobs do not have a Free compute option. This is incompatible with three persistent peer daemons and local durable peer state.

Official documentation: https://render.com/docs/free

### Result

The requested combination — zero cost, no owner PC online, three independent persistent MPC peers, durable state, and non-exportable hardware-backed key protection — is not presently achievable using the verified free tiers above. Splitting one Cloudflare account into three Workers does not create three independent custodians. Keeping Render services awake with synthetic pings does not make them production-supported and consumes the shared 750-hour allowance; it does not fix ephemeral peer state or restart risk.

Do not promise automatic customer-fund sweeps or withdrawals until the signer topology is genuinely available. Automatic scheduling/queueing can be built separately, but the signing and broadcast stages must remain disabled until they have a safe signer.

## Repository findings to close before release

The production-hardening branch currently pins 0xCarbon/DKLs23 v0.6.2 at commit `beb6d3b066f870421e1707a22bd400b735e300d7` and wraps it in a Rust 2-of-3 gateway/peer service.

A critical protocol integration gap remains:
- Peer signing aborts are converted to formatted strings (for example `PEER_SIGN_PHASE1_ABORT:{e:?}`) in `services/custody-signer/src/peer/mod.rs`.
- Gateway quorum selection records a string `last_err` and iterates candidate quorums in `services/custody-signer/src/api/mod.rs`.
- Durable SQLite state includes request, attestation, idempotency, operation, audit, peer nonce, peer session and ceremony-session records, but no durable counterparty quarantine/ban registry in `services/custody-signer/src/state/mod.rs`.
- The pinned DKLs23 security guidance requires permanent exclusion when an abort reports `AbortKind::BanCounterparty(index)`; ignoring that signal can enable gradual private-key extraction across sessions.

This must be fixed with typed abort preservation (not parsing debug strings), durable key/cluster quarantine, authenticated propagation to every peer, acknowledgement before further signing or key ceremonies, restart persistence, and adversarial tests. Until then, alternative-quorum retry can undermine the library's required peer-exclusion response.

## Scope simplification — safe reductions only

Keep only the existing required chain set and operations that have end-to-end intent verification:
- retain EVM, TRON and BTC only where each path is independently verified;
- keep Litecoin disabled until its signer, KYT and deposit/withdrawal policy are all verified;
- do not add extra signing protocols, local-key fallback, single-node mode, or owner-PC dependency;
- separate automatic job scheduling from authorization: jobs may enqueue and reconcile, but cannot bypass KYT, policy attestation, signer approval, durable idempotency or broadcast finality.

Do not enable sweep/withdrawal cron jobs merely because the queue code exists. The production kill switch and withdrawal controls must stay closed until the signer and complete chain lifecycle are independently verified.

## Release checklist

- [ ] Typed DKLs23 abort classification reaches gateway and peer control plane without debug-string parsing.
- [ ] `BanCounterparty` causes an atomic affected-key/cluster lock and permanent durable quarantine.
- [ ] All peers acknowledge the same monotonic quarantine epoch before any later signing, DKG, refresh, repair or recovery operation.
- [ ] Quarantine survives gateway and peer restart; missing persistence/acknowledgement fails closed.
- [ ] Adversarial tests cover malicious peer, alternate quorum, crash/restart, stale peer, DKG/refresh/repair and recovery paths.
- [ ] Three independently administered persistent hosts and isolated gateway are provisioned.
- [ ] Per-peer key protection is genuinely non-exportable or an explicitly reviewed equivalent; application environment secrets are not represented as HSM.
- [ ] Production mTLS identities, DKG ceremony, public-key/address reconciliation, backup/recovery and rotation are completed.
- [ ] Deposit, sweep, gas funding, withdrawal, broadcast and confirmation flows pass funded testnet and independently witnessed mainnet-read-only checks.
- [ ] KYT is fresh and complete before deposit credit, sweep signing and withdrawal signing; all unsupported assets remain disabled.
- [ ] Only after all gates pass may a separately reviewed release change consider lifting financial kill switches.

## Actions taken for this report

- Read the signer gateway, peer, durable-state and Cargo dependency files from the current GitHub production-hardening branch.
- Confirmed the pinned DKLs23 dependency and current quorum retry / stringified abort structure.
- Checked official Cloudflare and Render free-tier limits.
- No production database, secrets, provider configuration, signer keys, deployment, cron, financial control, customer balance or blockchain transaction was changed.
