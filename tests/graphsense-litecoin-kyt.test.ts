import assert from 'node:assert/strict';
import test from 'node:test';
import { screenOnchainOperation } from '@/lib/compliance/onchain-kyt-screening';
import { screenLitecoinWithGraphSense } from '@/lib/compliance/graphsense-litecoin-kyt';
import { approvedOfacSdnTestScreening } from './helpers/ofac-sdn-approved';

const TX_HASH = 'ab'.repeat(32);
const SENDER = 'ltc1qsender000000000000000000000000000000000';
const RECEIVER = 'ltc1qreceiver00000000000000000000000000000000';
const CHANGE = 'ltc1qchange000000000000000000000000000000000';

const BASE_REQUEST = {
  direction: 'deposit' as const,
  asset: 'LTC' as const,
  networkCode: 'LTC' as const,
  address: RECEIVER,
  addresses: [SENDER, RECEIVER],
  txHash: TX_HASH,
  amountUsd: 42,
  userId: 'test-user',
  transactionFocusAddress: RECEIVER,
  blockNumber: 123_456,
};

const BASE_ENV = {
  NODE_ENV: 'test',
  KYT_GRAPHSENSE_API_URL: 'https://graphsense.test/api',
  KYT_GRAPHSENSE_API_KEY: 'graphsense-test-key',
};

function transaction(overrides: Record<string, unknown> = {}) {
  return {
    tx_hash: TX_HASH,
    height: 123_456,
    coinbase: false,
    no_inputs: 1,
    no_outputs: 2,
    inputs: [{ address: [SENDER], value: { value: '1000000', currency: 'LTC' }, index: 0 }],
    outputs: [
      { address: [RECEIVER], value: { value: '600000', currency: 'LTC' }, index: 0 },
      { address: [CHANGE], value: { value: '390000', currency: 'LTC' }, index: 1 },
    ],
    ...overrides,
  };
}

function tagged(concepts: string[], confidence = 95, tagType = 'actor') {
  return {
    label: concepts.join(' '),
    tag_type: tagType,
    currency: 'LTC',
    category: 'organization',
    concepts,
    source: 'https://public-source.example/evidence',
    lastmod: 1_765_000_000,
    confidence_level: confidence,
    inherited_from: null,
  };
}

function graphSenseFetch(options?: {
  tx?: Record<string, unknown>;
  tagsByAddress?: Record<string, unknown[]>;
  failTagStatus?: number;
  retryAfter?: string;
  cursors?: Record<string, string>;
}) {
  const calls: Array<{ url: string; authorization: string | null }> = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url: url.toString(), authorization: new Headers(init?.headers).get('authorization') });
    if (url.pathname.endsWith('/ltc/txs/' + TX_HASH)) {
      return new Response(JSON.stringify(options?.tx ?? transaction()), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.pathname.includes('/ltc/addresses/')) {
      if (options?.failTagStatus) {
        return new Response('{}', {
          status: options.failTagStatus,
          headers: options.retryAfter ? { 'retry-after': options.retryAfter } : {},
        });
      }
      const address = decodeURIComponent(url.pathname.split('/').at(-2) ?? '');
      const next = options?.cursors?.[address];
      const items = options?.tagsByAddress?.[address] ?? [];
      const cursor = url.searchParams.get('page');
      if (next && !cursor) {
        return new Response(JSON.stringify({ address_tags: items, next_page: next }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ address_tags: cursor ? [] : items, next_page: null }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('{}', { status: 404 });
  };
  return { fetcher, calls };
}

async function run(
  fetcher: typeof fetch,
  request: typeof BASE_REQUEST = BASE_REQUEST,
  env: Record<string, string | undefined> = BASE_ENV,
) {
  return screenOnchainOperation(request, env, fetcher, { useCache: false , ofacScreening: approvedOfacSdnTestScreening });
}

test('GraphSense Litecoin: scans transaction participants and keeps untagged results in manual review', async () => {
  const { fetcher, calls } = graphSenseFetch();
  const result = await run(fetcher);

  assert.equal(result.providerName, 'graphsense_litecoin_open_source');
  assert.equal(result.decision, 'MANUAL_REVIEW');
  assert.equal(result.outcome, 'REVIEW');
  assert.equal(result.reasonCodes[0], 'GRAPHSENSE_LTC_NO_RISK_TAG_IS_NOT_A_CLEAN_KYT_VERDICT');
  assert.equal(result.transactionScreeningReference, TX_HASH);
  assert.equal(result.transactionBlockNumber, 123_456);
  assert.equal(result.participantAddresses?.length, 3);
  assert.equal(calls.length, 4);
  assert.ok(calls.every((call) => call.authorization === 'graphsense-test-key'));
  assert.ok(calls.some((call) => call.url.includes('/ltc/txs/')));
  assert.ok(calls.some((call) => call.url.includes('/ltc/addresses/')));
});

test('GraphSense Litecoin: high-confidence sanctions concept is blocked', async () => {
  const { fetcher } = graphSenseFetch({
    tagsByAddress: { [SENDER]: [tagged(['sanction'], 95)] },
  });
  const result = await run(fetcher);

  assert.equal(result.decision, 'REJECTED');
  assert.equal(result.outcome, 'BLOCKED');
  assert.equal(result.reasonCodes[0], 'GRAPHSENSE_LTC_HIGH_CONFIDENCE_SANCTIONS_OR_SEVERE_RISK_TAG');
});

test('GraphSense Litecoin: low-confidence sanctions remain review, not auto-blocked or approved', async () => {
  const { fetcher } = graphSenseFetch({
    tagsByAddress: { [SENDER]: [tagged(['sanction'], 79)] },
  });
  const result = await run(fetcher);

  assert.equal(result.decision, 'MANUAL_REVIEW');
  assert.equal(result.outcome, 'REVIEW');
});

test('GraphSense Litecoin: mention-only risk tags do not trigger severe-risk block', async () => {
  const { fetcher } = graphSenseFetch({
    tagsByAddress: { [SENDER]: [tagged(['sanction'], 99, 'mention')] },
  });
  const result = await run(fetcher);

  assert.equal(result.decision, 'MANUAL_REVIEW');
  assert.equal(result.outcome, 'REVIEW');
});

test('GraphSense Litecoin: incomplete provenance cannot produce a severe-risk block', async () => {
  const untrustedTag = tagged(['sanction'], 99);
  delete (untrustedTag as Record<string, unknown>).source;
  const { fetcher } = graphSenseFetch({
    tagsByAddress: { [SENDER]: [untrustedTag] },
  });
  const result = await run(fetcher);

  assert.equal(result.decision, 'MANUAL_REVIEW');
  assert.equal(result.outcome, 'REVIEW');
  assert.equal(result.partialEvidence, true);
});

test('GraphSense Litecoin: plain-HTTP attribution source cannot trigger a severe-risk block', async () => {
  const insecureSourceTag = { ...tagged(['sanction'], 99), source: 'http://untrusted.example/evidence' };
  const { fetcher } = graphSenseFetch({
    tagsByAddress: { [SENDER]: [insecureSourceTag] },
  });
  const result = await run(fetcher);

  assert.equal(result.decision, 'MANUAL_REVIEW');
  assert.equal(result.outcome, 'REVIEW');
  assert.equal(result.partialEvidence, true);
});

test('GraphSense Litecoin: non-LTC attribution records are not used as LTC risk verdicts', async () => {
  const unrelatedTag = { ...tagged(['sanction'], 99), currency: 'BTC' };
  const { fetcher } = graphSenseFetch({
    tagsByAddress: { [SENDER]: [unrelatedTag] },
  });
  const result = await run(fetcher);

  assert.equal(result.decision, 'MANUAL_REVIEW');
  assert.equal(result.outcome, 'REVIEW');
  assert.equal(result.partialEvidence, true);
});

test('GraphSense Litecoin: transaction hash or block mismatch fails closed', async () => {
  const { fetcher } = graphSenseFetch({ tx: transaction({ height: 123_457 }) });
  const result = await run(fetcher);

  assert.equal(result.decision, 'SCREENING_UNAVAILABLE');
  assert.equal(result.reasonCodes[0], 'GRAPHSENSE_LTC_TRANSACTION_IDENTITY_MISMATCH');
});

test('GraphSense Litecoin: every requested UTXO address must be a verified transaction participant', async () => {
  const { fetcher } = graphSenseFetch();
  const result = await run(fetcher, {
    ...BASE_REQUEST,
    addresses: [SENDER, RECEIVER, 'ltc1qnotintransaction0000000000000000000000'],
  });

  assert.equal(result.decision, 'SCREENING_UNAVAILABLE');
  assert.equal(result.reasonCodes[0], 'GRAPHSENSE_LTC_REQUEST_ADDRESS_NOT_IN_TRANSACTION');
});

test('GraphSense Litecoin: missing credentials and insecure production endpoint fail closed', async () => {
  const noConfig = await screenLitecoinWithGraphSense(
    BASE_REQUEST,
    { NODE_ENV: 'test' },
    async () => new Response('{}'),
  );
  assert.equal(noConfig.decision, 'SCREENING_UNAVAILABLE');
  assert.equal(noConfig.reasonCodes[0], 'GRAPHSENSE_LTC_PROVIDER_NOT_CONFIGURED');

  const insecure = await screenLitecoinWithGraphSense(
    BASE_REQUEST,
    {
      ...BASE_ENV,
      NODE_ENV: 'production',
      KYT_GRAPHSENSE_API_URL: 'http://graphsense.test',
    },
    async () => new Response('{}'),
  );
  assert.equal(insecure.decision, 'SCREENING_UNAVAILABLE');
  assert.equal(insecure.reasonCodes[0], 'GRAPHSENSE_LTC_ENDPOINT_MUST_BE_SECURE');
});

test('GraphSense Litecoin: provider rate limits preserve Retry-After for bounded retry scheduling', async () => {
  const { fetcher } = graphSenseFetch({ failTagStatus: 429, retryAfter: '42' });
  const result = await run(fetcher);

  assert.equal(result.decision, 'SCREENING_UNAVAILABLE');
  assert.equal(result.reasonCodes[0], 'GRAPHSENSE_RATE_LIMITED');
  assert.equal(result.retryAfterSeconds, 42);
});

test('GraphSense Litecoin: incomplete input/output data never becomes a clean screening result', async () => {
  const { fetcher } = graphSenseFetch({
    tx: transaction({ inputs: null }),
  });
  const result = await run(fetcher);

  assert.equal(result.decision, 'SCREENING_UNAVAILABLE');
  assert.equal(result.reasonCodes[0], 'GRAPHSENSE_TRANSACTION_IO_INCOMPLETE');
});
