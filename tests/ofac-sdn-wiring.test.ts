import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  createSupabaseOfacSdnScreener,
  screenOfacSdnAddresses,
} from '../src/lib/compliance/ofac-sdn-screening';
import { screenOnchainOperation } from '../src/lib/compliance/onchain-kyt-screening';

const ALL_SIX_NETWORKS = [
  { asset: 'BTC', networkCode: 'BTC', addr: 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh' },
  { asset: 'LTC', networkCode: 'LTC', addr: 'ltc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh' },
  { asset: 'ETH', networkCode: 'ERC20', addr: '0x1111111111111111111111111111111111111111' },
  { asset: 'USDT', networkCode: 'ERC20', addr: '0x2222222222222222222222222222222222222222' },
  { asset: 'USDT', networkCode: 'BEP20', addr: '0x3333333333333333333333333333333333333333' },
  { asset: 'USDT', networkCode: 'TRC20', addr: 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE' },
] as const;

test('screenOfacSdnAddresses covers all 6 mainnet networks and blocks OFAC SDN matches', async () => {
  for (const item of ALL_SIX_NETWORKS) {
    let capturedArgs: any = null;
    const matchRes = await screenOfacSdnAddresses(
      { networkCode: item.networkCode, addresses: [item.addr] },
      async (fn, args) => {
        assert.equal(fn, 'screen_ofac_sdn_crypto_addresses');
        capturedArgs = args;
        return {
          data: {
            available: true,
            matched: true,
            feed_version_id: '772b9b09-0fe5-4cb0-ba10-542ffbd2845a',
            feed_age_seconds: 120,
            network_code: item.networkCode,
          },
          error: null,
        };
      },
    );
    assert.deepEqual(capturedArgs, { p_network_code: item.networkCode, p_addresses: [item.addr] });
    assert.equal(matchRes.decision, 'REJECTED');
    assert.equal(matchRes.outcome, 'BLOCKED');
    assert.deepEqual(matchRes.reasonCodes, ['OFAC_SDN_SANCTIONS_MATCH']);

    const clearRes = await screenOfacSdnAddresses(
      { networkCode: item.networkCode, addresses: [item.addr] },
      async () => ({
        data: {
          available: true,
          matched: false,
          feed_version_id: '772b9b09-0fe5-4cb0-ba10-542ffbd2845a',
          feed_age_seconds: 120,
          network_code: item.networkCode,
        },
        error: null,
      }),
    );
    assert.equal(clearRes.decision, 'APPROVED');
    assert.equal(clearRes.outcome, 'APPROVED');
    assert.deepEqual(clearRes.reasonCodes, ['OFAC_SDN_CLEAR']);
  }
});

test('screenOfacSdnAddresses fails closed on stale feed, RPC error, malformed response, or invalid inputs', async () => {
  const stale = await screenOfacSdnAddresses(
    { networkCode: 'BTC', addresses: ['bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh'] },
    async () => ({ data: { available: false, reason: 'ACTIVE_CRYPTO_FEED_MISSING_OR_STALE' }, error: null }),
  );
  assert.equal(stale.decision, 'SCREENING_UNAVAILABLE');
  assert.equal(stale.outcome, 'UNAVAILABLE');
  assert.deepEqual(stale.reasonCodes, ['OFAC_SDN_ACTIVE_CRYPTO_FEED_MISSING_OR_STALE']);

  const rpcErr = await screenOfacSdnAddresses(
    { networkCode: 'TRC20', addresses: ['TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE'] },
    async () => ({ data: null, error: { code: '42501', message: 'denied' } }),
  );
  assert.equal(rpcErr.decision, 'SCREENING_UNAVAILABLE');

  const malformed = await screenOfacSdnAddresses(
    { networkCode: 'ERC20', addresses: ['0x1111111111111111111111111111111111111111'] },
    async () => ({ data: { available: true }, error: null }),
  );
  assert.equal(malformed.decision, 'SCREENING_UNAVAILABLE');

  const unsupported = await screenOfacSdnAddresses(
    { networkCode: 'SOL', addresses: ['So11111111111111111111111111111111111111112'] },
    async () => { throw new Error('must not call'); },
  );
  assert.equal(unsupported.decision, 'SCREENING_UNAVAILABLE');
  assert.deepEqual(unsupported.reasonCodes, ['OFAC_SDN_UNSUPPORTED_NETWORK']);
});

test('screenOnchainOperation short-circuits before external provider fetch when mandatory OFAC pre-screen blocks or is unavailable', async () => {
  const addr = 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE';
  let externalCalls = 0;

  const blocked = await screenOnchainOperation(
    { direction: 'withdrawal', asset: 'USDT', networkCode: 'TRC20', address: addr, amountUsd: 100, userId: 'u1' },
    { NODE_ENV: 'test', KYT_PROVIDER_NAME: 'publicaml' },
    async () => { externalCalls += 1; return new Response('{}'); },
    {
      useCache: false,
      ofacScreening: createSupabaseOfacSdnScreener({
        async rpc() {
          return {
            data: { available: true, matched: true, feed_version_id: 'feed-1', feed_age_seconds: 10, network_code: 'TRON' },
            error: null,
          };
        },
      }),
    },
  );
  assert.equal(externalCalls, 0);
  assert.equal(blocked.decision, 'REJECTED');
  assert.equal(blocked.outcome, 'BLOCKED');
  assert.equal(blocked.providerName, 'ofac_sdn');
  assert.deepEqual(blocked.reasonCodes, ['OFAC_SDN_SANCTIONS_MATCH']);

  const passedOfac = await screenOnchainOperation(
    { direction: 'withdrawal', asset: 'USDT', networkCode: 'TRC20', address: addr, amountUsd: 100, userId: 'u1' },
    { NODE_ENV: 'test', KYT_PROVIDER_NAME: 'publicaml' },
    async () => {
      externalCalls += 1;
      return new Response(JSON.stringify({
        request_id: 'req-after-ofac',
        entities: [{
          wallet_address: addr,
          chain: 'TRON',
          risk: { score: 5, level: 'LOW', scored: true, breakdown: {} },
          axes: { legal_status: null, asset_control: null },
        }],
        not_found: [],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
    {
      useCache: false,
      ofacScreening: createSupabaseOfacSdnScreener({
        async rpc() {
          return {
            data: { available: true, matched: false, feed_version_id: 'feed-1', feed_age_seconds: 10, network_code: 'TRON' },
            error: null,
          };
        },
      }),
    },
  );
  assert.equal(externalCalls, 1);
  assert.equal(passedOfac.decision, 'APPROVED');
  assert.equal(passedOfac.providerName, 'publicaml');
});

test('SQL contract: screen_ofac_sdn_crypto_addresses migration supports all 6 mainnet networks and UNSPECIFIED_TOKEN_CHAIN', () => {
  const sql = readFileSync('supabase/migrations/20261222201705_ofac_sdn_all_crypto_identifiers.sql', 'utf8');
  assert.match(sql, /'BTC'[\s\S]*'LTC'[\s\S]*'ETH','ERC20','BEP20'[\s\S]*'TRC20'/);
  assert.match(sql, /'UNSPECIFIED_TOKEN_CHAIN'/);
  assert.match(sql, /grant execute on function public\.screen_ofac_sdn_crypto_addresses\(text,text\[\]\) to service_role/);
});

test('screenOnchainOperation fails closed before external KYT when mandatory OFAC pre-screen is absent or errors', async () => {
  const request = {
    direction: 'withdrawal' as const,
    asset: 'USDT' as const,
    networkCode: 'TRC20' as const,
    address: 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE',
    amountUsd: 100,
    userId: 'u1',
  };
  let externalCalls = 0;

  const missing = await screenOnchainOperation(
    request,
    { NODE_ENV: 'test', KYT_PROVIDER_NAME: 'publicaml' },
    async () => { externalCalls += 1; return new Response('{}'); },
    { useCache: false } as any,
  );
  assert.equal(missing.decision, 'SCREENING_UNAVAILABLE');
  assert.equal(missing.outcome, 'UNAVAILABLE');
  assert.deepEqual(missing.reasonCodes, ['OFAC_SDN_SCREENING_UNAVAILABLE']);
  assert.equal(externalCalls, 0);

  const throwing = await screenOnchainOperation(
    request,
    { NODE_ENV: 'test', KYT_PROVIDER_NAME: 'publicaml' },
    async () => { externalCalls += 1; return new Response('{}'); },
    { useCache: false, ofacScreening: async () => { throw new Error('OFAC unavailable'); } },
  );
  assert.equal(throwing.decision, 'SCREENING_UNAVAILABLE');
  assert.equal(throwing.outcome, 'UNAVAILABLE');
  assert.deepEqual(throwing.reasonCodes, ['OFAC_SDN_SCREENING_UNAVAILABLE']);
  assert.equal(externalCalls, 0);
});
