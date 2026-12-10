import test from 'node:test';
import assert from 'node:assert/strict';
import { probeUtxoProviderQuorum } from '../supabase/functions/_shared/utxo-provider-quorum.mjs';

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

function source(name, tip, hash, options = {}) {
  return {
    source: name,
    async getTip() {
      if (options.tipError) throw new Error('provider offline');
      return tip;
    },
    async getBlockHashAtHeight(height) {
      options.requestedHeights?.push(height);
      if (options.blockError) throw new Error('block lookup offline');
      return typeof hash === 'function' ? hash(height) : hash;
    },
  };
}

test('UTXO quorum compares both providers at one common buried height when tips advance between reads', async () => {
  const requestedHeights = [];
  const result = await probeUtxoProviderQuorum([
    source('primary', 3_227_747, HASH_A, { requestedHeights }),
    source('secondary', 3_227_748, HASH_A, { requestedHeights }),
  ], { finalityDepth: 10, maxTipHeightDelta: 3 });

  assert.equal(result.state, 'provider_quorum');
  assert.equal(result.tip_height_delta, 1);
  assert.equal(result.common_height, 3_227_737);
  assert.equal(result.common_height_hashes_match, true);
  assert.deepEqual(requestedHeights, [3_227_737, 3_227_737]);
  assert.equal('block_hash' in result, false);
});

test('UTXO quorum rejects genuine disagreement at the same common height', async () => {
  const result = await probeUtxoProviderQuorum([
    source('primary', 1_000, HASH_A),
    source('secondary', 1_001, HASH_B),
  ]);

  assert.equal(result.state, 'common_height_hash_mismatch');
  assert.equal(result.common_height, 990);
  assert.equal(result.common_height_hashes_match, false);
});

test('UTXO quorum fails closed when one provider cannot prove the common block hash', async () => {
  const result = await probeUtxoProviderQuorum([
    source('primary', 1_000, HASH_A),
    source('secondary', 1_000, HASH_B, { blockError: true }),
  ]);

  assert.equal(result.state, 'block_lookup_degraded');
  assert.equal(result.block_hash_responses, 1);
  assert.equal(result.block_hash_failures, 1);
});

test('UTXO quorum keeps a stale tip outside the three-block tolerance degraded', async () => {
  const result = await probeUtxoProviderQuorum([
    source('primary', 1_000, HASH_A),
    source('secondary', 1_004, HASH_A),
  ]);

  assert.equal(result.state, 'height_mismatch');
  assert.equal(result.tip_height_delta, 4);
  assert.equal(result.common_height_hashes_match, true);
});

test('UTXO quorum reports single-source and unavailable states without inventing quorum', async () => {
  const single = await probeUtxoProviderQuorum([source('primary', 100, HASH_A)]);
  const unavailable = await probeUtxoProviderQuorum([
    source('primary', 100, HASH_A, { tipError: true }),
    source('secondary', 101, HASH_B, { tipError: true }),
  ]);

  assert.equal(single.state, 'single_source');
  assert.equal(unavailable.state, 'unavailable');
});

test('UTXO quorum requires a safely buried common height', async () => {
  const result = await probeUtxoProviderQuorum([
    source('primary', 10, HASH_A),
    source('secondary', 11, HASH_A),
  ], { finalityDepth: 10 });

  assert.equal(result.state, 'insufficient_chain_depth');
});

test('UTXO quorum rejects malformed common-height hashes', async () => {
  const result = await probeUtxoProviderQuorum([
    source('primary', 100, 'not-a-block-hash'),
    source('secondary', 101, HASH_A),
  ]);

  assert.equal(result.state, 'block_lookup_degraded');
  assert.equal(result.block_hash_responses, 1);
});
