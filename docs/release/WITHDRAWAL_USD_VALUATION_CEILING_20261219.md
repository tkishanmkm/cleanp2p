# Withdrawal USD valuation: exact multiplication and conservative cent ceiling

- **Date:** 2026-12-19
- **Repository:** `tkishanmkm/cleanp2p`
- **Branch:** `wayones/full-app-production-closure-20261219`
- **Scope:** withdrawal USD equivalent calculation, unit/source-contract tests, TypeScript typecheck. No production writes or financial operations.

## Finding

The withdrawal service previously calculated its USD equivalent as:

`Number(amount) * price`, followed by `toFixed(2)`.

That is binary floating-point multiplication followed by nearest-cent rounding. At a configured single-withdrawal or rolling 24-hour threshold, a value above the threshold by a fractional cent could be rounded down before PostgreSQL evaluated the policy. The same expression could also produce a binary representation slightly above an exact-cent value before rounding.

## Implemented correction

Added `src/lib/security/decimal-currency.ts` with `multiplyPositiveDecimalStringsCeil`.

The helper:
- Uses `BigInt` coefficient arithmetic, not JavaScript floating-point multiplication.
- Requires the user withdrawal amount to be a bounded plain decimal string.
- Accepts scientific notation only for the live provider price string produced from `String(number)`.
- Rejects non-positive operands, malformed values, unreasonable exponents, and excessive precision.
- Multiplies the amount and price exactly at their decimal scales.
- Rounds upward only when fractional cents remain; an exact-cent product is not inflated by an unnecessary extra cent.
- Returns a fixed two-decimal string.

Updated `calculateWithdrawalUsdEquivalent` in `src/lib/withdrawal-fee-quote.ts` to return the exact fixed-cent string. The amount is validated with the existing canonical decimal validator before multiplication. The resulting value is still bounded, finite, positive and below the existing maximum numeric range.

Updated `src/lib/services/withdrawalService.ts`:
- Keeps the exact USD equivalent string for the PostgreSQL `NUMERIC` RPC parameter `p_usd_equivalent`.
- Uses a numeric conversion only for the KYT provider's `amountUsd` input, whose contract is numeric.
- Checks the $5 minimum using integer cents rather than binary floating-point comparison.
- Preserves existing fee calculation, destination/amount binding, idempotency lookup, fail-closed KYT gate, reservation RPC, and financial release interlocks.

## Test coverage

Added `tests/withdrawal-usd-equivalent.test.ts`, included in `test:production-hardening`.

Verified cases include:
- Exact-cent products remain unchanged.
- Positive fractional-cent results ceil upward.
- Small values ceil to the minimum cent rather than becoming zero.
- Live prices represented in scientific notation are handled without floating-point multiplication.
- User amount exponent notation, zero/negative values, malformed values, infinities, and unbounded inputs are rejected.

## Verification

Executed on the connected development workstation after fast-forwarding the clean local branch to the GitHub branch:

| Check | Result |
|---|---|
| `tests/withdrawal-usd-equivalent.test.ts` | **4 passed, 0 failed** |
| `tests/withdrawal-fee-quote-contract.test.mjs` | **6 passed, 0 failed** |
| `tests/withdrawal-fee-contract.test.ts` | **PASS** |
| `npm run typecheck` (`tsc --noEmit`) | **PASS** |

The full `test:production-hardening`, full `test:all`, PostgreSQL 17 migration suite, and production-like end-to-end withdrawal settlement were not run as part of this focused change.

## Production status and limitations

This change is source-only. It does not alter a database function, schema, migration ledger, deployment, feature flag, provider credential, or balance.

The live deployment still runs the old `main` revision, and the production Supabase project remains on migration `20261218122210`. The global kill switch remains active; withdrawals remain disabled; and wallet, ledger, and withdrawal tables were empty in the last production inventory. The signer, KYT provider credentials/coverage, production-equivalent migration staging, and approved forward deployment path remain open release blockers.

**Classification: conservative USD valuation change committed and focused tests/typecheck passed; production deployment not performed; withdrawals remain closed.**
