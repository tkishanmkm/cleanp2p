import test from 'node:test';
import assert from 'node:assert/strict';
import { assertUniqueUtxoOutpoints } from '../src/lib/blockchain/utxo-outpoint-validation';

test('accepts distinct valid outpoints', () => {
  assert.doesNotThrow(() => assertUniqueUtxoOutpoints([
    { txid: 'a'.repeat(64), vout: 0 },
    { txid: 'b'.repeat(64), vout: 1 },
  ], 'provider'));
});

test('rejects duplicate outpoints even when txid casing differs', () => {
  assert.throws(() => assertUniqueUtxoOutpoints([
    { txid: 'a'.repeat(64), vout: 2 },
    { txid: 'A'.repeat(64), vout: 2 },
  ], 'provider'), /duplicate UTXO outpoint/);
});

test('rejects output indexes outside the Bitcoin transaction uint32 range', () => {
  for (const vout of [-1, 0x1_0000_0000, Number.MAX_SAFE_INTEGER, 1.5]) {
    assert.throws(() => assertUniqueUtxoOutpoints([
      { txid: 'a'.repeat(64), vout },
    ], 'provider'), /invalid UTXO outpoint/);
  }
});

test('rejects malformed transaction identifiers', () => {
  for (const txid of ['', 'f'.repeat(63), 'g'.repeat(64)]) {
    assert.throws(() => assertUniqueUtxoOutpoints([
      { txid, vout: 0 },
    ], 'provider'), /invalid UTXO outpoint/);
  }
});
