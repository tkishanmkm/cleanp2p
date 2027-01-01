import test from 'node:test';
import assert from 'node:assert/strict';
import { findLowWasteNoChangeSelection } from '../src/lib/blockchain/utxo-coin-selection';

const estimateVbytes = (inputs: number, outputs: number) =>
  10 + inputs * 68 + outputs * 31;

test('selects a low-waste exact-ish no-change set instead of largest-first overpayment', () => {
  const candidates = [
    { txid: 'a'.repeat(64), vout: 0, valueSat: 100_000n },
    { txid: 'b'.repeat(64), vout: 0, valueSat: 50_000n },
    { txid: 'c'.repeat(64), vout: 0, valueSat: 51_400n },
    { txid: 'd'.repeat(64), vout: 0, valueSat: 51_300n },
  ];
  const result = findLowWasteNoChangeSelection({
    candidates, amountSat: 50_000n, feeRateSatPerVbyte: 10,
    maximumFeeSat: 2_000n, maxInputs: 10, dustThresholdSat: 294n,
    estimateVbytes,
  });
  assert.ok(result);
  assert.equal(result.totalInputSat, 51_300n);
  assert.equal(result.feeSat, 1_300n);
  assert.equal(result.inputs.length, 1);
  assert.equal(result.inputs[0].txid, 'd'.repeat(64));
});

test('rejects candidate set if fee would exceed the already reserved maximum', () => {
  const result = findLowWasteNoChangeSelection({
    candidates: [{ txid: 'a'.repeat(64), vout: 0, valueSat: 51_400n }],
    amountSat: 50_000n, feeRateSatPerVbyte: 10,
    maximumFeeSat: 1_000n, maxInputs: 10, dustThresholdSat: 294n,
    estimateVbytes,
  });
  assert.equal(result, null);
});

test('returns null for an oversized candidate set so caller retains existing fallback', () => {
  const candidates = Array.from({ length: 25 }, (_, i) => ({
    txid: String(i).padStart(64, '0'), vout: 0, valueSat: 100_000n,
  }));
  assert.equal(findLowWasteNoChangeSelection({
    candidates, amountSat: 50_000n, feeRateSatPerVbyte: 2,
    maximumFeeSat: 10_000n, maxInputs: 10, dustThresholdSat: 294n,
    estimateVbytes,
  }), null);
});

test('rejects dust and zero-valued candidate inputs', () => {
  for (const valueSat of [0n, 293n]) {
    assert.equal(findLowWasteNoChangeSelection({
      candidates: [{ txid: 'a'.repeat(64), vout: 0, valueSat }],
      amountSat: 50_000n, feeRateSatPerVbyte: 2,
      maximumFeeSat: 10_000n, maxInputs: 10, dustThresholdSat: 294n,
      estimateVbytes,
    }), null);
  }
});

test('respects the maximum input count', () => {
  const candidates = Array.from({ length: 12 }, (_, i) => ({
    txid: String(i).padStart(64, '0'), vout: 0, valueSat: 10_000n,
  }));
  const result = findLowWasteNoChangeSelection({
    candidates, amountSat: 50_000n, feeRateSatPerVbyte: 1,
    maximumFeeSat: 10_000n, maxInputs: 4, dustThresholdSat: 294n,
    estimateVbytes,
  });
  assert.equal(result, null);
});
