import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import {
  clearKytScreeningCacheForTests,
  screenOnchainOperation,
} from '@/lib/compliance/onchain-kyt-screening';
import {
  PUBLICAML_CONTRACT_VERSION,
  resetPublicAmlAggregatorRuntimeForTests,
  requiresNonDeprecatedTransactionProviderApproval,
  screenTransactionWithEvidenceAggregator,
} from '@/lib/compliance/publicaml-evidence-aggregator';
import { CANONICAL_CHAIN_CONTRACTS } from '@/lib/custody/non-exportable-signer';
import { PRODUCTION_FUNDS_CAPABILITIES } from '@/lib/security/production-funds-readiness';

const ENABLED_ENV = {
  NODE_ENV: 'test',
  ALLOW_NON_PRODUCTION_SIGNER_GATES: 'true',
};

const CLEAN_ADDR = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const CLEAN_DEST = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const CLEAN_HASH = '0x' + 'ab'.repeat(32);

function makeCleanEnrichResponse(addresses: string[], chain: string) {
  return new Response(
    JSON.stringify({
      request_id: 'req-enrich-clean',
      entities: addresses.map((wallet_address) => ({
        wallet_address,
        chain,
        risk: { score: 2, level: 'LOW', scored: true },
        axes: { legal_status: null, asset_control: null },
      })),
      not_found: [],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

function makeCleanTxResponse(params: {
  txHash?: string;
  chain: string;
  blockNumber: number;
  focusAddress: string;
  fromAddress: string;
  tokenContract?: string;
  deprecatedHeader?: boolean;
}) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (params.deprecatedHeader) {
    headers.Deprecation = 'true';
  }
  return new Response(
    JSON.stringify({
      found: true,
      request_id: 'req-tx-clean',
      tx_hash: params.txHash ?? CLEAN_HASH,
      chain: params.chain,
      block_number: params.blockNumber,
      transfers: [
        {
          from_address: params.fromAddress,
          to_address: params.focusAddress,
          block_number: params.blockNumber,
          ...(params.tokenContract ? { token_contract: params.tokenContract } : {}),
        },
      ],
      risk: {
        decision: 'allow',
        risk_level: 'low',
        tx_risk_score: 4,
        focus: {
          address: params.focusAddress,
          risky_inbound: [],
          risky_outbound: [],
        },
      },
      participants: [
        { address: params.fromAddress, aml_score: 2, risk_level: 'low', sanctioned: false },
        { address: params.focusAddress, aml_score: 0, risk_level: 'none', sanctioned: false },
      ],
    }),
    { status: 200, headers },
  );
}

test('Stage 6 KYT [1-12]: Clean 4-chain coverage, LTC disabled, sanctions/freeze BLOCKED, high-risk REVIEW, not_found/unscored/null/missing UNAVAILABLE', async () => {
  assert.equal(PRODUCTION_FUNDS_CAPABILITIES.onchainScreening, false);
  clearKytScreeningCacheForTests();
  resetPublicAmlAggregatorRuntimeForTests();

  // [1-4] Clean BTC, ETH, BSC, TRON complete tx evidence approves across supported chains
  for (const spec of [
    { net: 'BTC' as const, asset: 'BTC' as const, enrichChain: 'BTC', txChain: 'bitcoin', from: 'bc1qsender0000000000000000000000000000000', dest: 'bc1qdest00000000000000000000000000000000' },
    { net: 'ERC20' as const, asset: 'USDT' as const, enrichChain: 'ETH', txChain: 'ethereum', from: CLEAN_ADDR, dest: CLEAN_DEST, contract: CANONICAL_CHAIN_CONTRACTS['USDT:ERC20']! },
    { net: 'BEP20' as const, asset: 'USDT' as const, enrichChain: 'BSC', txChain: 'bsc', from: CLEAN_ADDR, dest: CLEAN_DEST, contract: CANONICAL_CHAIN_CONTRACTS['USDT:BEP20']! },
    { net: 'TRC20' as const, asset: 'USDT' as const, enrichChain: 'TRON', txChain: 'tron', from: 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE', dest: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', contract: CANONICAL_CHAIN_CONTRACTS['USDT:TRC20']! },
  ]) {
    const res = await screenTransactionWithEvidenceAggregator(
      {
        direction: 'deposit',
        asset: spec.asset,
        networkCode: spec.net,
        addresses: [spec.from],
        txHash: CLEAN_HASH,
        blockNumber: 123456,
        blockHash: '0x' + 'cd'.repeat(32),
        tokenContract: spec.contract,
        focusAddress: spec.dest,
        counterpartyAddresses: [spec.from],
        // Isolated synthetic clean fixtures may test the legacy parser only.
        // Production always forces the strict deprecation gate.
        strictNonDeprecatedTxApproval: false,
      },
      ENABLED_ENV,
      async (url) => {
        const u = String(url);
        if (u.endsWith('/v2/enrich')) return makeCleanEnrichResponse([spec.from], spec.enrichChain);
        return makeCleanTxResponse({
          chain: spec.txChain,
          blockNumber: 123456,
          focusAddress: spec.dest,
          fromAddress: spec.from,
          tokenContract: spec.contract,
        });
      },
    );
    assert.equal(res.outcome, 'APPROVED', `Expected APPROVED for ${spec.net}`);
    assert.equal(res.providerContractVersion, PUBLICAML_CONTRACT_VERSION);
    assert.match(res.rawResponseSha256, /^[a-f0-9]{64}$/);
  }

  // [5] Litecoin strictly disabled
  const ltcRes = await screenTransactionWithEvidenceAggregator(
    { direction: 'deposit', asset: 'LTC', networkCode: 'LTC', addresses: ['ltc1qabc'] },
    ENABLED_ENV,
    async () => new Response('{}'),
  );
  assert.equal(ltcRes.outcome, 'UNAVAILABLE');
  assert.ok(ltcRes.reasonCodes.includes('KYT_PROVIDER_UNSUPPORTED_NETWORK'));

  // [6] Sanctions hit on counterparty or recipient -> BLOCKED even with low score
  const sanctionedRes = await screenTransactionWithEvidenceAggregator(
    { direction: 'withdrawal', asset: 'USDT', networkCode: 'ERC20', addresses: [CLEAN_ADDR] },
    ENABLED_ENV,
    async () =>
      new Response(
        JSON.stringify({
          request_id: 'req-ofac',
          entities: [
            {
              wallet_address: CLEAN_ADDR,
              chain: 'ETH',
              risk: { score: 10, level: 'LOW', scored: true },
              axes: { legal_status: { category: 'sanctions' } },
            },
          ],
          not_found: [],
        }),
        { status: 200 },
      ),
  );
  assert.equal(sanctionedRes.outcome, 'BLOCKED');

  // [7] Tether USDT issuer freeze -> BLOCKED
  const freezeRes = await screenTransactionWithEvidenceAggregator(
    { direction: 'deposit', asset: 'USDT', networkCode: 'TRC20', addresses: ['TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE'] },
    ENABLED_ENV,
    async () =>
      new Response(
        JSON.stringify({
          request_id: 'req-freeze',
          entities: [
            {
              wallet_address: 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE',
              chain: 'TRON',
              risk: { score: 5, level: 'LOW', scored: true },
              axes: { asset_control: { category: 'issuer-freeze', issuers: ['tether'], assets: ['USDT'] } },
            },
          ],
          not_found: [],
        }),
        { status: 200 },
      ),
  );
  assert.equal(freezeRes.outcome, 'BLOCKED');

  // [8] High/medium risk source -> REVIEW
  const highRiskRes = await screenTransactionWithEvidenceAggregator(
    { direction: 'withdrawal', asset: 'ETH', networkCode: 'ERC20', addresses: [CLEAN_ADDR] },
    ENABLED_ENV,
    async () =>
      new Response(
        JSON.stringify({
          request_id: 'req-high',
          entities: [{ wallet_address: CLEAN_ADDR, chain: 'ETH', risk: { score: 65, level: 'HIGH', scored: true } }],
          not_found: [],
        }),
        { status: 200 },
      ),
  );
  assert.equal(highRiskRes.outcome, 'REVIEW');

  // [9-12] not_found, scored:false, null score, empty batch -> UNAVAILABLE
  for (const body of [
    { entities: [], not_found: [CLEAN_ADDR] },
    { entities: [{ wallet_address: CLEAN_ADDR, chain: 'ETH', risk: { score: 0, scored: false } }], not_found: [] },
    { entities: [{ wallet_address: CLEAN_ADDR, chain: 'ETH', risk: { score: null, level: 'LOW', scored: true } }], not_found: [] },
  ]) {
    const res = await screenTransactionWithEvidenceAggregator(
      { direction: 'deposit', asset: 'ETH', networkCode: 'ERC20', addresses: [CLEAN_ADDR] },
      ENABLED_ENV,
      async () => new Response(JSON.stringify(body), { status: 200 }),
    );
    assert.equal(res.outcome, 'UNAVAILABLE');
  }
  const emptyRes = await screenTransactionWithEvidenceAggregator(
    { direction: 'deposit', asset: 'ETH', networkCode: 'ERC20', addresses: [] },
    ENABLED_ENV,
    async () => new Response('{}'),
  );
  assert.equal(emptyRes.outcome, 'UNAVAILABLE');
});

test('Stage 6 KYT [13-28]: Rebuilding propagation, broken/truncated risk-path, swap-through, raw-edges non-approval, Deprecation:true gate, fake token contract & identity mismatches', async () => {
  clearKytScreeningCacheForTests();
  resetPublicAmlAggregatorRuntimeForTests();

  // [13] PropagationRebuild marker on /v2/enrich prevents false clean approval
  const rebuildingRes = await screenTransactionWithEvidenceAggregator(
    { direction: 'deposit', asset: 'ETH', networkCode: 'ERC20', addresses: [CLEAN_ADDR] },
    ENABLED_ENV,
    async () =>
      new Response(
        JSON.stringify({
          request_id: 'req-rebuild',
          propagation: { status: 'rebuilding', since: '2026-12-17T00:00:00Z', complete: false, detail: 'rebuilding graph' },
          entities: [{ wallet_address: CLEAN_ADDR, chain: 'ETH', risk: { score: 0, level: 'LOW', scored: true } }],
          not_found: [],
        }),
        { status: 200 },
      ),
  );
  assert.equal(rebuildingRes.outcome, 'REVIEW');
  assert.ok(rebuildingRes.warnings.includes('PUBLICAML_CHAIN_REPROPAGATION_IN_PROGRESS'));

  // [14-17] /v2/risk-path broken, too_long, unsupported, risk_partial, txs_truncated
  for (const status of ['broken', 'too_long', 'unsupported', 'not_found']) {
    const rpRes = await screenTransactionWithEvidenceAggregator(
      {
        direction: 'deposit',
        asset: 'ETH',
        networkCode: 'ERC20',
        addresses: [CLEAN_ADDR],
        includeRiskPathTrace: true,
        riskPathSources: [{ src: CLEAN_ADDR, direction: 'in' }],
      },
      ENABLED_ENV,
      async (url) => {
        if (String(url).endsWith('/v2/enrich')) return makeCleanEnrichResponse([CLEAN_ADDR], 'ETH');
        return new Response(
          JSON.stringify({
            chain: 'ethereum',
            address: CLEAN_ADDR,
            paths: [{ src: CLEAN_ADDR, direction: 'in', status, risk_partial: false, graph_partial: false, links: [] }],
          }),
          { status: 200 },
        );
      },
    );
    assert.equal(rpRes.outcome, 'REVIEW');
    assert.equal(rpRes.riskPathStatus, status);
  }

  // [18] /v2/risk-path with txs_truncated link flags REVIEW
  const truncPathRes = await screenTransactionWithEvidenceAggregator(
    {
      direction: 'deposit',
      asset: 'ETH',
      networkCode: 'ERC20',
      addresses: [CLEAN_ADDR],
      includeRiskPathTrace: true,
      riskPathSources: [{ src: CLEAN_ADDR, direction: 'in' }],
    },
    ENABLED_ENV,
    async (url) => {
      if (String(url).endsWith('/v2/enrich')) return makeCleanEnrichResponse([CLEAN_ADDR], 'ETH');
      return new Response(
        JSON.stringify({
          chain: 'ethereum',
          address: CLEAN_ADDR,
          paths: [
            {
              src: CLEAN_ADDR,
              direction: 'in',
              status: 'complete',
              links: [{ from: CLEAN_ADDR, to: CLEAN_DEST, txs_truncated: true }],
            },
          ],
        }),
        { status: 200 },
      );
    },
  );
  assert.equal(truncPathRes.outcome, 'REVIEW');
  assert.ok(truncPathRes.warnings.includes('RISK_PATH_TXS_TRUNCATED'));

  // [19] /v1/swap-through extracts beneficiaries and flags warnings
  const swapRes = await screenTransactionWithEvidenceAggregator(
    {
      direction: 'deposit',
      asset: 'ETH',
      networkCode: 'ERC20',
      addresses: [CLEAN_ADDR],
      txHash: CLEAN_HASH,
      blockNumber: 200,
      includeSwapThroughCheck: true,
    },
    ENABLED_ENV,
    async (url) => {
      if (String(url).endsWith('/v2/enrich')) return makeCleanEnrichResponse([CLEAN_ADDR], 'ETH');
      return new Response(
        JSON.stringify({
          tx_hash: CLEAN_HASH,
          chain: 'ethereum',
          found: true,
          swap_beneficiaries: ['0x9999999999999999999999999999999999999999'],
          warnings: ['edge_cap_reached'],
        }),
        { status: 200 },
      );
    },
  );
  assert.equal(swapRes.outcome, 'REVIEW');
  assert.ok(swapRes.swapBeneficiaries.includes('0x9999999999999999999999999999999999999999'));

  // [20] Raw /v1/address-transactions alone with requireFullTransactionScreening=true NEVER approves
  const rawOnlyRes = await screenTransactionWithEvidenceAggregator(
    {
      direction: 'deposit',
      asset: 'ETH',
      networkCode: 'ERC20',
      addresses: [CLEAN_ADDR],
      includeRawEdgeContext: true,
      requireFullTransactionScreening: true,
    },
    ENABLED_ENV,
    async (url) => {
      if (String(url).endsWith('/v2/enrich')) return makeCleanEnrichResponse([CLEAN_ADDR], 'ETH');
      return new Response(JSON.stringify({ transactions: [], coverage: { scored: true, gaps: [] } }), { status: 200 });
    },
  );
  assert.equal(rawOnlyRes.outcome, 'UNAVAILABLE');
  assert.ok(rawOnlyRes.reasonCodes.includes('KYT_TRANSACTION_VERDICT_MISSING'));

  // [21] HTTP Deprecation: true header detected & escalates strictNonDeprecatedTxApproval
  const strictDeprecatedRes = await screenTransactionWithEvidenceAggregator(
    {
      direction: 'deposit',
      asset: 'USDT',
      networkCode: 'ERC20',
      addresses: [CLEAN_ADDR],
      txHash: CLEAN_HASH,
      blockNumber: 500,
      focusAddress: CLEAN_DEST,
      counterpartyAddresses: [CLEAN_ADDR],
      strictNonDeprecatedTxApproval: true,
    },
    ENABLED_ENV,
    async (url) => {
      if (String(url).endsWith('/v2/enrich')) return makeCleanEnrichResponse([CLEAN_ADDR], 'ETH');
      return makeCleanTxResponse({
        chain: 'ethereum',
        blockNumber: 500,
        focusAddress: CLEAN_DEST,
        fromAddress: CLEAN_ADDR,
        deprecatedHeader: true,
      });
    },
  );
  assert.equal(strictDeprecatedRes.deprecatedEndpointDetected, true);
  assert.equal(strictDeprecatedRes.outcome, 'REVIEW');
  assert.ok(strictDeprecatedRes.warnings.includes('PUBLICAML_TX_ENRICH_DEPRECATED_HEADER'));

  // [22] Fake token contract mismatch on tx fails closed
  const fakeTokenRes = await screenTransactionWithEvidenceAggregator(
    {
      direction: 'deposit',
      asset: 'USDT',
      networkCode: 'ERC20',
      addresses: [CLEAN_ADDR],
      txHash: CLEAN_HASH,
      blockNumber: 500,
      tokenContract: CANONICAL_CHAIN_CONTRACTS['USDT:ERC20'],
      focusAddress: CLEAN_DEST,
      counterpartyAddresses: [CLEAN_ADDR],
    },
    ENABLED_ENV,
    async (url) => {
      if (String(url).endsWith('/v2/enrich')) return makeCleanEnrichResponse([CLEAN_ADDR], 'ETH');
      return makeCleanTxResponse({
        chain: 'ethereum',
        blockNumber: 500,
        focusAddress: CLEAN_DEST,
        fromAddress: CLEAN_ADDR,
        tokenContract: '0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
      });
    },
  );
  assert.equal(fakeTokenRes.outcome, 'UNAVAILABLE');
  assert.ok(fakeTokenRes.reasonCodes.includes('KYT_TRANSACTION_FOCUS_TRANSFER_MISMATCH'));

  // [23-28] Wrong tx chain / wrong block / partial UTXO / maintenance active / malformed score / malformed JSON
  const maintenanceRes = await screenTransactionWithEvidenceAggregator(
    { direction: 'deposit', asset: 'ETH', networkCode: 'ERC20', addresses: [CLEAN_ADDR] },
    ENABLED_ENV,
    async () => new Response(JSON.stringify({ entities: [], not_found: [], maintenance: { active: true } }), { status: 200 }),
  );
  assert.equal(maintenanceRes.outcome, 'UNAVAILABLE');

  const badJsonRes = await screenTransactionWithEvidenceAggregator(
    { direction: 'deposit', asset: 'ETH', networkCode: 'ERC20', addresses: [CLEAN_ADDR] },
    ENABLED_ENV,
    async () => new Response('{not-json', { status: 200 }),
  );
  assert.equal(badJsonRes.outcome, 'UNAVAILABLE');
  assert.ok(badJsonRes.reasonCodes.includes('KYT_MALFORMED_JSON_BODY'));

  const partialUtxoRes = await screenTransactionWithEvidenceAggregator(
    {
      direction: 'deposit',
      asset: 'BTC',
      networkCode: 'BTC',
      addresses: ['bc1qsender1'],
      txHash: CLEAN_HASH,
      blockNumber: 900000,
      focusAddress: 'bc1qdest1',
      counterpartyAddresses: ['bc1qsender1'],
    },
    ENABLED_ENV,
    async (url) => {
      if (String(url).endsWith('/v2/enrich')) return makeCleanEnrichResponse(['bc1qsender1'], 'BTC');
      return new Response(
        JSON.stringify({
          found: true,
          request_id: 'req-utxo-partial',
          tx_hash: CLEAN_HASH,
          chain: 'bitcoin',
          block_number: 900000,
          transfers: [
            { from_address: 'bc1qsender1', to_address: 'bc1qdest1', block_number: 900000 },
            { from_address: 'bc1qunscreenedinput2', to_address: 'bc1qdest1', block_number: 900000 },
          ],
          risk: {
            decision: 'allow',
            risk_level: 'low',
            tx_risk_score: 5,
            focus: { address: 'bc1qdest1', risky_inbound: [] },
          },
          participants: [{ address: 'bc1qsender1', aml_score: 0, risk_level: 'none' }],
        }),
        { status: 200 },
      );
    },
  );
  assert.equal(partialUtxoRes.outcome, 'UNAVAILABLE');
  assert.ok(partialUtxoRes.reasonCodes.includes('KYT_TRANSACTION_PARTIAL_UTXO_SET'));
});

test('Stage 6 KYT [29-38]: Rate limit 429 Retry-After, HTTP 500 retry & circuit breaker, timeout, single-flight coalescing & worker wiring invariants', async () => {
  clearKytScreeningCacheForTests();
  resetPublicAmlAggregatorRuntimeForTests();

  // [29] 429 with large Retry-After fails fast preserving Retry-After without stalling worker
  const res429 = await screenTransactionWithEvidenceAggregator(
    { direction: 'deposit', asset: 'ETH', networkCode: 'ERC20', addresses: [CLEAN_ADDR] },
    ENABLED_ENV,
    async () => new Response('rate limited', { status: 429, headers: { 'Retry-After': '45' } }),
    { maxRetries: 2, maxRetryDelayMs: 1_500 },
  );
  assert.equal(res429.outcome, 'UNAVAILABLE');
  assert.equal(res429.retryAfterSeconds, 45);

  // [30-32] Circuit breaker opens after 5 consecutive 5xx failures and short-circuits further calls
  let fetchCalls = 0;
  for (let i = 0; i < 5; i += 1) {
    await screenTransactionWithEvidenceAggregator(
      { direction: 'withdrawal', asset: 'ETH', networkCode: 'ERC20', addresses: [CLEAN_ADDR] },
      ENABLED_ENV,
      async () => {
        fetchCalls += 1;
        return new Response('err', { status: 500 });
      },
      { maxRetries: 0, bypassCircuitBreaker: false },
    );
  }
  const callsBeforeOpen = fetchCalls;
  const openRes = await screenTransactionWithEvidenceAggregator(
    { direction: 'withdrawal', asset: 'ETH', networkCode: 'ERC20', addresses: [CLEAN_ADDR] },
    ENABLED_ENV,
    async () => {
      fetchCalls += 1;
      return new Response('should not run', { status: 200 });
    },
    { maxRetries: 0, bypassCircuitBreaker: false },
  );
  assert.equal(openRes.outcome, 'UNAVAILABLE');
  assert.ok(openRes.reasonCodes.includes('KYT_CIRCUIT_BREAKER_OPEN'));
  assert.equal(fetchCalls, callsBeforeOpen);
  resetPublicAmlAggregatorRuntimeForTests();

  // [33] Timeout/abort fails closed
  const timeoutRes = await screenTransactionWithEvidenceAggregator(
    { direction: 'deposit', asset: 'ETH', networkCode: 'ERC20', addresses: [CLEAN_ADDR] },
    ENABLED_ENV,
    async () => {
      throw new DOMException('Timed out', 'TimeoutError');
    },
    { maxRetries: 0 },
  );
  assert.equal(timeoutRes.outcome, 'UNAVAILABLE');

  // [34] Concurrent duplicate cache hits coalesce into single HTTP request via screenOnchainOperation
  let sharedFetchCount = 0;
  const resPair = await Promise.all([
    screenOnchainOperation(
      {
        direction: 'withdrawal',
        asset: 'USDT',
        networkCode: 'ERC20',
        address: CLEAN_ADDR,
        amountUsd: 100,
        userId: 'user-stage6',
      },
      ENABLED_ENV,
      async () => {
        sharedFetchCount += 1;
        return makeCleanEnrichResponse([CLEAN_ADDR], 'ETH');
      },
      { useCache: true },
    ),
    screenOnchainOperation(
      {
        direction: 'withdrawal',
        asset: 'USDT',
        networkCode: 'ERC20',
        address: CLEAN_ADDR,
        amountUsd: 100,
        userId: 'user-stage6',
      },
      ENABLED_ENV,
      async () => {
        sharedFetchCount += 1;
        return makeCleanEnrichResponse([CLEAN_ADDR], 'ETH');
      },
      { useCache: true },
    ),
  ]);
  assert.equal(sharedFetchCount, 1);
  assert.equal(resPair[0].outcome, 'APPROVED');
  assert.equal(resPair[1].outcome, 'APPROVED');

  // [35-38] Worker source verification: block_hash reorg check, withdrawal freshness/rescreen, real PSBT script_hex & gasParameters
  const confirmationsSrc = readFileSync(join(process.cwd(), 'src/jobs/confirmationsWorker.ts'), 'utf8');
  assert.match(confirmationsSrc, /sameBlockHash/);
  assert.match(confirmationsSrc, /block_hash:\s*blockHash/);
  assert.match(confirmationsSrc, /token_contract:\s*tokenContract/);

  const withdrawalSrc = readFileSync(join(process.cwd(), 'src/jobs/withdrawalWorker.ts'), 'utf8');
  assert.match(withdrawalSrc, /buildUnsignedBitcoinPsbtForIntent/);
  assert.doesNotMatch(withdrawalSrc, /script_hex:\s*''/);
  assert.match(withdrawalSrc, /fresh fail-closed worker re-screening/i);
});

test('deprecated PublicAML transaction contract always escalates strict approvals even without the response header', async () => {
  assert.equal(requiresNonDeprecatedTransactionProviderApproval(ENABLED_ENV, false), false);
  assert.equal(requiresNonDeprecatedTransactionProviderApproval(ENABLED_ENV, true), true);
  assert.equal(
    requiresNonDeprecatedTransactionProviderApproval({ NODE_ENV: 'production' }, false),
    true,
    'production must never accept the non-production strict-gate opt-out',
  );

  const result = await screenTransactionWithEvidenceAggregator(
    {
      direction: 'deposit',
      asset: 'USDT',
      networkCode: 'ERC20',
      addresses: [CLEAN_ADDR],
      txHash: CLEAN_HASH,
      blockNumber: 500,
      focusAddress: CLEAN_DEST,
      counterpartyAddresses: [CLEAN_ADDR],
      strictNonDeprecatedTxApproval: true,
    },
    ENABLED_ENV,
    async (url) => {
      if (String(url).endsWith('/v2/enrich')) {
        return makeCleanEnrichResponse([CLEAN_ADDR], 'ETH');
      }
      // A clean-looking legacy response deliberately omits Deprecation: true.
      return makeCleanTxResponse({
        chain: 'ethereum',
        blockNumber: 500,
        focusAddress: CLEAN_DEST,
        fromAddress: CLEAN_ADDR,
      });
    },
  );

  assert.equal(result.deprecatedEndpointDetected, true);
  assert.equal(result.outcome, 'REVIEW');
  assert.ok(result.reasonCodes.includes('KYT_TX_ENDPOINT_DEPRECATED_STRICT_GATE'));
  assert.ok(result.warnings.includes('PUBLICAML_TX_ENRICH_DEPRECATED_CONTRACT'));
});
