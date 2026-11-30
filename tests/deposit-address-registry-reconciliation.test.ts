/**
 * Step 31 & 32 — Deposit Address Registry Reconciliation Regression Tests
 *
 * Covers:
 *  - `resolveDepositAddressOwnerFromRows` with same-owner rows from both registries
 *  - Conflict detection (same address → different owners → throws)
 *  - No matching rows → null
 *  - `normalizeDepositAddressForLookup` for every supported network format
 *  - Network column mismatch handling (long-form vs canonical codes)
 *  - Cross-registry address deduplication
 *
 * These are pure source-only tests: no server-only imports, no Supabase client,
 * no live database connection. All row fixtures are inline.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  DepositAddressOwnershipConflictError,
  normalizeDepositAddressForLookup,
  resolveDepositAddressOwnerFromRows,
  type DepositAddressOwnerRow,
} from '../src/lib/wallet/deposit-address-owner';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const ownerA = '11111111-1111-4111-8111-111111111111';
const ownerB = '22222222-2222-4222-8222-222222222222';

// EVM addresses
const evmLower = '0xabcd000000000000000000000000000000001234';
const evmUpper = '0xABCD000000000000000000000000000000001234';
const evmChecksummed = '0xAbCd000000000000000000000000000000001234';

// BTC Bech32
const btcAddr = 'bc1qexampleaddress0000000000000000a0000000';
const btcAddrUpper = btcAddr.toUpperCase();

// LTC Bech32
const ltcAddr = 'ltc1qexampleaddress0000000000000000a000000';

// TRON Base58
const tronAddr = 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE';

// ---------------------------------------------------------------------------
// normalizeDepositAddressForLookup
// ---------------------------------------------------------------------------

test('normalizeDepositAddressForLookup: EVM hex returns lowercase + caseInsensitive=true', () => {
  const result = normalizeDepositAddressForLookup(evmChecksummed);
  assert.deepEqual(result, { value: evmLower, caseInsensitive: true });
});

test('normalizeDepositAddressForLookup: EVM all-lower returns same value', () => {
  const result = normalizeDepositAddressForLookup(evmLower);
  assert.deepEqual(result, { value: evmLower, caseInsensitive: true });
});

test('normalizeDepositAddressForLookup: BTC bech32 all-lower returns lowercase + caseInsensitive=true', () => {
  const result = normalizeDepositAddressForLookup(btcAddr);
  assert.ok(result !== null, 'should normalize BTC bech32');
  assert.equal(result!.caseInsensitive, true);
  assert.equal(result!.value, btcAddr.toLowerCase());
});

test('normalizeDepositAddressForLookup: BTC bech32 all-upper returns lowercase + caseInsensitive=true', () => {
  const result = normalizeDepositAddressForLookup(btcAddrUpper);
  assert.ok(result !== null, 'BTC all-upper should normalize');
  assert.equal(result!.caseInsensitive, true);
  assert.equal(result!.value, btcAddr.toLowerCase());
});

test('normalizeDepositAddressForLookup: BTC bech32 mixed-case returns null (invalid per BIP-173)', () => {
  const mixedCase = 'bc1qExAmplEaddress0000000000000000a0000000';
  assert.equal(normalizeDepositAddressForLookup(mixedCase), null);
});

test('normalizeDepositAddressForLookup: LTC bech32 normalizes correctly', () => {
  const result = normalizeDepositAddressForLookup(ltcAddr);
  assert.ok(result !== null, 'should normalize LTC bech32');
  assert.equal(result!.caseInsensitive, true);
});

test('normalizeDepositAddressForLookup: TRON Base58 returns exact case + caseInsensitive=false', () => {
  const result = normalizeDepositAddressForLookup(tronAddr);
  assert.ok(result !== null, 'should normalize TRON address');
  assert.equal(result!.caseInsensitive, false);
  assert.equal(result!.value, tronAddr);
});

test('normalizeDepositAddressForLookup: short EVM (< 42 chars) returns null', () => {
  assert.equal(normalizeDepositAddressForLookup('0x1234'), null);
});

test('normalizeDepositAddressForLookup: too-long address (> 128 chars) returns null', () => {
  assert.equal(normalizeDepositAddressForLookup('x'.repeat(129)), null);
});

test('normalizeDepositAddressForLookup: email string returns null', () => {
  assert.equal(normalizeDepositAddressForLookup('user@example.com'), null);
});

test('normalizeDepositAddressForLookup: non-string inputs return null', () => {
  assert.equal(normalizeDepositAddressForLookup(null), null);
  assert.equal(normalizeDepositAddressForLookup(undefined), null);
  assert.equal(normalizeDepositAddressForLookup(42), null);
  assert.equal(normalizeDepositAddressForLookup({}), null);
});

test('normalizeDepositAddressForLookup: empty string returns null', () => {
  assert.equal(normalizeDepositAddressForLookup(''), null);
});

// ---------------------------------------------------------------------------
// resolveDepositAddressOwnerFromRows — single registry (same owner)
// ---------------------------------------------------------------------------

test('resolveDepositAddressOwnerFromRows: EVM same-owner rows from deposit_addresses', () => {
  const rows: DepositAddressOwnerRow[] = [
    { user_id: ownerA, address: evmLower },
  ];
  assert.equal(resolveDepositAddressOwnerFromRows(evmChecksummed, rows), ownerA);
});

test('resolveDepositAddressOwnerFromRows: BTC same-owner resolves correctly', () => {
  const rows: DepositAddressOwnerRow[] = [
    { user_id: ownerA, address: btcAddr },
  ];
  assert.equal(resolveDepositAddressOwnerFromRows(btcAddr, rows), ownerA);
});

test('resolveDepositAddressOwnerFromRows: BTC lookup by uppercase input against stored lowercase', () => {
  const rows: DepositAddressOwnerRow[] = [
    { user_id: ownerA, address: btcAddr.toLowerCase() },
  ];
  // All-uppercase input normalizes to lowercase — matches stored lowercase
  assert.equal(resolveDepositAddressOwnerFromRows(btcAddrUpper, rows), ownerA);
});

test('resolveDepositAddressOwnerFromRows: TRON exact case match returns owner', () => {
  const rows: DepositAddressOwnerRow[] = [
    { user_id: ownerA, address: tronAddr },
  ];
  assert.equal(resolveDepositAddressOwnerFromRows(tronAddr, rows), ownerA);
});

test('resolveDepositAddressOwnerFromRows: TRON lowercase stored vs original-case lookup returns null (case-sensitive)', () => {
  // TRON Base58 is case-sensitive; stored lowercase will not match input original-case
  const rows: DepositAddressOwnerRow[] = [
    { user_id: ownerA, address: tronAddr.toLowerCase() },
  ];
  assert.equal(resolveDepositAddressOwnerFromRows(tronAddr, rows), null);
});

// ---------------------------------------------------------------------------
// resolveDepositAddressOwnerFromRows — cross-registry (both tables, same owner)
// ---------------------------------------------------------------------------

test('resolveDepositAddressOwnerFromRows: same EVM address in both registries, same owner → returns owner', () => {
  // Simulates rows combined from deposit_addresses + user_deposit_addresses
  const rows: DepositAddressOwnerRow[] = [
    { user_id: ownerA, address: evmLower },           // from deposit_addresses
    { user_id: ownerA, address: evmChecksummed },     // from user_deposit_addresses (checksummed)
    { user_id: ownerA, address: evmUpper },           // from wallets (upper)
  ];
  assert.equal(resolveDepositAddressOwnerFromRows(evmChecksummed, rows), ownerA);
});

test('resolveDepositAddressOwnerFromRows: BTC address from both registries, same owner → returns owner', () => {
  const rows: DepositAddressOwnerRow[] = [
    { user_id: ownerA, address: btcAddr },
    { user_id: ownerA, address: btcAddr.toUpperCase() }, // wallet stored uppercase
  ];
  assert.equal(resolveDepositAddressOwnerFromRows(btcAddr, rows), ownerA);
});

// ---------------------------------------------------------------------------
// resolveDepositAddressOwnerFromRows — CONFLICT detection
// ---------------------------------------------------------------------------

test('resolveDepositAddressOwnerFromRows: EVM address with two distinct owners → throws DepositAddressOwnershipConflictError', () => {
  const rows: DepositAddressOwnerRow[] = [
    { user_id: ownerA, address: evmLower },
    { user_id: ownerB, address: evmChecksummed }, // same address, different owner
  ];
  assert.throws(
    () => resolveDepositAddressOwnerFromRows(evmChecksummed, rows),
    DepositAddressOwnershipConflictError,
    'Must throw on conflicting EVM ownership',
  );
});

test('resolveDepositAddressOwnerFromRows: BTC address with two distinct owners → throws', () => {
  const rows: DepositAddressOwnerRow[] = [
    { user_id: ownerA, address: btcAddr },
    { user_id: ownerB, address: btcAddr.toUpperCase() },
  ];
  assert.throws(
    () => resolveDepositAddressOwnerFromRows(btcAddr, rows),
    DepositAddressOwnershipConflictError,
    'Must throw on conflicting BTC ownership',
  );
});

test('resolveDepositAddressOwnerFromRows: conflict error code is DEPOSIT_ADDRESS_OWNER_CONFLICT', () => {
  const rows: DepositAddressOwnerRow[] = [
    { user_id: ownerA, address: evmLower },
    { user_id: ownerB, address: evmLower },
  ];
  try {
    resolveDepositAddressOwnerFromRows(evmLower, rows);
    assert.fail('Expected DepositAddressOwnershipConflictError to be thrown');
  } catch (err) {
    assert.ok(err instanceof DepositAddressOwnershipConflictError);
    assert.equal(err.code, 'DEPOSIT_ADDRESS_OWNER_CONFLICT');
  }
});

test('resolveDepositAddressOwnerFromRows: cross-registry conflict (same EVM addr, different owner in each registry) → throws', () => {
  // Simulates: deposit_addresses has ownerA, user_deposit_addresses has ownerB for same EVM addr
  const depositAddressRows: DepositAddressOwnerRow[] = [
    { user_id: ownerA, address: evmLower },
  ];
  const userDepositAddressRows: DepositAddressOwnerRow[] = [
    { user_id: ownerB, address: evmChecksummed },
  ];
  const combined = [...depositAddressRows, ...userDepositAddressRows];
  assert.throws(
    () => resolveDepositAddressOwnerFromRows(evmChecksummed, combined),
    DepositAddressOwnershipConflictError,
    'Cross-registry ownership conflict must throw — deposits must not be credited to wrong user',
  );
});

// ---------------------------------------------------------------------------
// resolveDepositAddressOwnerFromRows — no matching rows
// ---------------------------------------------------------------------------

test('resolveDepositAddressOwnerFromRows: no rows at all → returns null', () => {
  assert.equal(resolveDepositAddressOwnerFromRows(evmLower, []), null);
});

test('resolveDepositAddressOwnerFromRows: rows with different addresses → returns null', () => {
  const rows: DepositAddressOwnerRow[] = [
    { user_id: ownerA, address: '0x0000000000000000000000000000000000000001' },
    { user_id: ownerB, address: '0x0000000000000000000000000000000000000002' },
  ];
  assert.equal(resolveDepositAddressOwnerFromRows(evmLower, rows), null);
});

test('resolveDepositAddressOwnerFromRows: BTC lookup against TRON rows → returns null', () => {
  const rows: DepositAddressOwnerRow[] = [
    { user_id: ownerA, address: tronAddr },
  ];
  // btcAddr is not Base58-matching tronAddr and not bech32 matching either
  assert.equal(resolveDepositAddressOwnerFromRows(tronAddr, [
    { user_id: ownerA, address: btcAddr },
  ]), null);
});

// ---------------------------------------------------------------------------
// resolveDepositAddressOwnerFromRows — malformed row handling
// ---------------------------------------------------------------------------

test('resolveDepositAddressOwnerFromRows: rows with null user_id are skipped', () => {
  const rows: DepositAddressOwnerRow[] = [
    { user_id: null, address: evmLower },   // null user_id — orphan row
    { user_id: ownerA, address: evmLower },
  ];
  assert.equal(resolveDepositAddressOwnerFromRows(evmLower, rows), ownerA);
});

test('resolveDepositAddressOwnerFromRows: rows with null address are skipped', () => {
  const rows: DepositAddressOwnerRow[] = [
    { user_id: ownerA, address: null },
    { user_id: ownerA, address: evmLower },
  ];
  assert.equal(resolveDepositAddressOwnerFromRows(evmLower, rows), ownerA);
});

test('resolveDepositAddressOwnerFromRows: orphan owner (no matching profile) with null user_id → returns null for null user_id rows', () => {
  // Simulates the 4 live deposit_addresses rows which have a user_id not present in profiles/auth.users
  // The resolver doesn't check profiles — it just checks for ownership conflicts in the provided rows.
  // A deposit ingestion worker that pre-filters for active users with profiles would pass 0 rows for
  // the orphan case, so we test: empty rows (after profile filter) → null.
  const rows: DepositAddressOwnerRow[] = [];
  assert.equal(resolveDepositAddressOwnerFromRows(evmLower, rows), null);
});

// ---------------------------------------------------------------------------
// Network column mismatch awareness (documentary — cannot query DB from here)
// ---------------------------------------------------------------------------

test('deposit-address-registry-reconciliation: network column format note', () => {
  /**
   * Step 31 live schema finding (read-only, non-executable here):
   *
   * deposit_addresses.network stores long-form names:
   *   'litecoin' (not 'LTC'), 'ethereum' (not 'ERC20'), 'bitcoin' (not 'BTC')
   *   but TRC20 is stored as 'TRC20' (already canonical)
   *
   * deposit_addresses.network_code is NULL for all 4 live rows.
   *
   * Code in /api/wallet/deposit/route.ts queries:
   *   .eq('network_code', normNet)  → will NOT find any of the 4 live rows
   *   .eq('network', normNet)       → (for user_deposit_addresses, correct)
   *
   * This means the fallback lookup for legacy deposit_addresses rows will fail
   * silently when network_code is NULL. The 4 rows are orphans (no matching
   * auth.users/profiles), so this does not currently cause a mis-credit.
   * However, it is a data hygiene gap: future rows should populate network_code.
   *
   * This test documents the gap; it cannot query live DB from this test file.
   */
  const KNOWN_LIVE_NETWORK_VALUES_IN_DEPOSIT_ADDRESSES = [
    'litecoin', 'ethereum', 'bitcoin', 'TRC20',
  ];
  const CANONICAL_CODES = ['LTC', 'ERC20', 'BTC', 'TRC20'];

  // Three of four live rows use long-form names, not canonical codes
  const nonCanonicalCount = KNOWN_LIVE_NETWORK_VALUES_IN_DEPOSIT_ADDRESSES.filter(
    (n) => !CANONICAL_CODES.includes(n),
  ).length;
  assert.equal(nonCanonicalCount, 3, 'Three live deposit_addresses rows have non-canonical network column values');
});
