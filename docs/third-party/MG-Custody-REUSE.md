# MG Custody component reuse record

Date: 2026-12-17

## Source and license
- Repository: https://github.com/MG-Trading-Terminal/mg-custody
- Audited source revision: 7d5ffdd0e05a91721f5b20c8ffc8cf2ca4e6788d
- License: MIT; original license text retained in MG-Custody-LICENSE.txt.
- Source component: crates/utxo/src/lib.rs (Branch-and-Bound coin-selection approach).

## Component integrated
WAYONES now uses a bounded TypeScript adaptation of the no-change Branch-and-Bound selection idea in:
- src/lib/blockchain/utxo-coin-selection.ts
- tests/utxo-coin-selection.test.ts
- Integration: src/lib/blockchain/utxo-withdrawal.ts

The adapter uses BigInt arithmetic, WAYONES's existing P2WPKH vbyte estimator, existing dust threshold and maximum fee, a 24-candidate / 50,000-node / 10-input search bound, and falls back to the existing selection path when it cannot find a valid low-waste set.

## Safety boundaries preserved
The helper only chooses among candidate UTXOs. It does not fetch chain data, reserve inputs, access keys, sign, or broadcast.
WAYONES continues to require:
- matching outpoint and value from two independent UTXO providers;
- independently fetched and byte-identical parent transactions;
- parent txid, output value and hot-wallet script verification;
- immutable existing reservations on retry;
- existing fee ceilings, confirmation minimums, signer intent checks and signed-envelope verification.

No database migration, production setting, secret, signer capability, or live transaction path was enabled.

## Explicitly not imported
- HD derivation and signing helpers: WAYONES already has its own implementations and cross-chain tests.
- PKCS#11 backend: upstream uses one static key label per chain and explicitly does not implement per-user BIP-32 derivation inside the HSM. It is not a drop-in for WAYONES.
- Scanner, fee estimator and policy engine: WAYONES already has stronger application-specific participant verification, fail-closed fee quoting, PublicAML screening, signing intent policy and database interlocks. Upstream fee estimation can fall back to a minimum fee when no node estimate is returned, unsuitable for an authoritative withdrawal quote.

## Verification status
- New focused selection tests: 5/5 passed after final algorithm changes.
- `bun run typecheck`: passed.
- `bun run test:production-hardening`: passed.
- Custody vault + BTC/LTC PSBT + EVM + TRON signing regression suites: 14/14 passed.
- `bun run build:worker`: passed.
- `bun run build`: passed after the final refactor (Next.js production build, all 31 static pages generated; existing lint warnings remain elsewhere in the codebase).
- `bun run test:all`: application test groups passed through the PostgreSQL stage. Two PostgreSQL 17 rehearsals could not start because the current Windows account has administrative permissions; seven other PostgreSQL rehearsals were skipped for the same standard-unprivileged-user requirement. The two failing test reports explicitly state that PostgreSQL refuses to run as an administrative user.
- `git diff --check`: passed after the final refactor.

This reuse does not establish production custody readiness. Live HSM/KMS/MPC provisioning, independent audit, deployment and operational key recovery remain separate release gates.
