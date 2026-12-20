# Stage LXXXVIII — PublicAML v2 evidence-completeness and sanctions precedence

Date: 2026-12-20

## Source-of-truth contract

Reviewed the checked-in PublicAML OpenAPI snapshot `docs/production-readiness/specs/publicaml-openapi-2026-12-18.json`.

- `not_found`, `risk.scored=false`, `in_graph=false`, `scope=direct_only`, and `scope=graph_partial` must not be treated as clean graph-screening evidence.
- `label_store_unavailable` and `rocksdb_*` mean score/graph evidence is degraded; unknown degradation reasons are fail-closed.
- `label_store_partial` affects display-only label reads while risk and requested axes remain usable.
- `basis=community_claim` is unconfirmed and `affects_score=false`; it is not a definitive sanctions/freeze match.

## Implemented source/test hardening

- Early confirmed-block extraction runs before graph/degradation/missing-risk exits. It preserves legal sanctions, matching USDT/Tether issuer-freeze, severe/critical results, and score >=90 as BLOCKED.
- `label_store_partial` adds `KYT_PROVIDER_DISPLAY_DATA_DEGRADED` but does not mark the evidence partial when the scored risk and required axes are complete.
- Score-affecting/graph degradation, out-of-graph, direct-only/graph-partial risk and missing required axes remain UNAVAILABLE/non-approving.
- Community claims on `legal_status` or `asset_control` are excluded from the definitive block helper and force REVIEW with `KYT_UNCONFIRMED_COMMUNITY_CLAIM_REQUIRES_REVIEW`.
- New tests cover sanctioned out-of-graph and degraded results, issuer freeze, explicit display-only degradation, and unconfirmed community-claim legal/freeze axes.

## Verification

- Targeted PublicAML tests: 17 passed, 0 failed, 0 skipped.
- `npm run typecheck`: PASS.
- `npm run test:production-hardening`: PASS, exit 0, 54.98 seconds.
- PublicAML/KYT subgroup inside the full suite: 28/28 passed.
- Custody adversarial subgroup: 25/25 passed.
- `git diff --check`: PASS.

These are source/test changes only. Production `onchainScreening` remains false, commercial KYT key/SLA are absent/unverified, Litecoin remains unsupported/fail-closed, and signer configuration is still blocked. No production migration, provider credential, Render setting, financial gate or customer balance was changed.