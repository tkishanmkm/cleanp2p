import assert from 'node:assert/strict';
import test from 'node:test';
import { getRpcUrlForNetwork } from '../src/lib/blockchain/rpc-url';
import { isValidHexBytes, readBoundedResponseText } from '../src/lib/security/bounded-hex';
import { isPositiveDecimalAmount } from '../src/lib/security/bounded-amount';

test('RPC routing uses the configured URL for each approved mainnet network', () => {
  assert.equal(getRpcUrlForNetwork('ETH', { ETH_RPC_URL: 'https://eth.example' }), 'https://eth.example');
  assert.equal(getRpcUrlForNetwork('ERC20', { EVM_RPC_URL: 'https://evm.example' }), 'https://evm.example');
  assert.equal(getRpcUrlForNetwork('BSC', { BSC_RPC_URL: 'https://bsc.example' }), 'https://bsc.example');
  assert.equal(getRpcUrlForNetwork('TRON', { TRON_RPC_URL: 'https://tron.example' }), 'https://tron.example');
});

test('RPC routing refuses unknown and non-EVM network names rather than falling back to Ethereum', () => {
  for (const network of ['BTC', 'LTC', 'BASE', 'POLYGON', 'constructor', '__proto__', '']) {
    assert.throws(() => getRpcUrlForNetwork(network, {}), /Unsupported network/);
  }
});

test('hex validation is byte-aligned, bounded, and rejects invalid characters', () => {
  assert.equal(isValidHexBytes('deadBEEF', 8), true);
  assert.equal(isValidHexBytes('00', 2), true);
  assert.equal(isValidHexBytes('', 8), false);
  assert.equal(isValidHexBytes('abc', 8), false);
  assert.equal(isValidHexBytes('0g', 2), false);
  assert.equal(isValidHexBytes('0000', 2), false);
  assert.equal(isValidHexBytes('00', 0), false);
});

test('bounded HTTP reader accepts a response within its byte budget', async () => {
  const response = new Response('deadbeef');
  assert.equal(await readBoundedResponseText(response, 8), 'deadbeef');
});

test('bounded HTTP reader rejects a response whose declared length exceeds its budget', async () => {
  const response = new Response('deadbeef', { headers: { 'content-length': '8' } });
  await assert.rejects(() => readBoundedResponseText(response, 4), /exceeds the configured size limit/);
});

test('bounded HTTP reader cancels a streamed body that exceeds its byte budget', async () => {
  const response = new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('1234'));
      controller.enqueue(new TextEncoder().encode('5678'));
      controller.close();
    },
  }));
  await assert.rejects(() => readBoundedResponseText(response, 6), /exceeds the configured size limit/);
});

test('positive decimal validation accepts plain positive amounts and rejects malformed or oversized input', () => {
  for (const value of ['1', '1.25', '0.0001', 12, 0.5]) assert.equal(isPositiveDecimalAmount(value), true);
  for (const value of ['0', '0.0', '00', '01.2', '.1', '1.', '1.2.3', '-1', '1e6', 'Infinity', '9'.repeat(129), null, {}, NaN]) {
    assert.equal(isPositiveDecimalAmount(value), false);
  }
});
