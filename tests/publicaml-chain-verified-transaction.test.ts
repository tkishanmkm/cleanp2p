import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import {
  resetPublicAmlAggregatorRuntimeForTests,
  screenTransactionWithEvidenceAggregator,
} from '../src/lib/compliance/publicaml-evidence-aggregator';

const focus = '0x1111111111111111111111111111111111111111';
const sender = '0x2222222222222222222222222222222222222222';
const token = '0xdac17f958d2ee523a2206206994597c13d831ec7';
const txHash = '0x' + 'a'.repeat(64);
const blockHash = '0x' + 'b'.repeat(64);
const blockNumber = 21_234_567;

function evidence(overrides: Record<string, unknown> = {}) {
  return {
    verificationMethod: 'EVM_CANONICAL_RECEIPT_AND_TRANSFER',
    txHash,
    blockNumber,
    blockHash,
    focusAddress: focus,
    participantAddresses: [sender, focus],
    tokenContract: token,
    ...overrides,
  };
}

function request(overrides: Record<string, unknown> = {}) {
  return {
    direction: 'deposit' as const,
    asset: 'USDT' as const,
    networkCode: 'ERC20' as const,
    addresses: [sender, focus],
    txHash,
    blockNumber,
    blockHash,
    tokenContract: token,
    focusAddress: focus,
    counterpartyAddresses: [sender, focus],
    verifiedTransactionEvidence: evidence(),
    ...overrides,
  };
}

function entity(
  walletAddress: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    wallet_address: walletAddress,
    chain: 'ETH',
    risk: {
      score: 4,
      level: 'LOW',
      scored: true,
      breakdown: { propagated_sources: [] },
    },
    axes: { legal_status: null, asset_control: null },
    ...overrides,
  };
}

function enrichResponse(
  sourceOverrides: Record<string, unknown> = {},
  focusOverrides: Record<string, unknown> = {},
  extra: Record<string, unknown> = {},
) {
  return {
    request_id: 'v2-enrich-chain-verified',
    entities: [
      entity(sender, sourceOverrides),
      entity(focus, focusOverrides),
    ],
    not_found: [],
    ...extra,
  };
}

function mockFetch(
  body: unknown,
  seen: Array<{ url: string; body: Record<string, unknown> }> = [],
) {
  return async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({
      url: String(url),
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
    });
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
}

test('chain-verified deposit uses only v2 participant enrichment and returns a transaction-bound approval', async () => {
  resetPublicAmlAggregatorRuntimeForTests();
  const seen: Array<{ url: string; body: Record<string, unknown> }> = [];
  const result = await screenTransactionWithEvidenceAggregator(
    request(),
    { NODE_ENV: 'test' },
    mockFetch(enrichResponse(), seen) as typeof fetch,
    { maxRetries: 0, bypassCircuitBreaker: true },
  );

  assert.equal(result.outcome, 'APPROVED');
  assert.equal(result.legacyDecision, 'APPROVED');
  assert.equal(result.transactionDecision, 'allow');
  assert.equal(result.sanitizedEvidence.blockNumber, blockNumber);
  assert.equal(result.transactionRiskScore, 4);
  assert.equal(result.sanitizedEvidence.transactionFocusAddress, focus);
  assert.equal(result.transactionScreeningReference, 'v2-enrich-chain-verified');
  assert.equal(result.deprecatedEndpointDetected, false);
  assert.ok(result.reasonCodes.includes('KYT_TRANSACTION_CHAIN_EVIDENCE_VERIFIED'));
  assert.ok(result.reasonCodes.includes('KYT_TRANSACTION_PARTICIPANTS_SCORED'));
  assert.equal(result.sanitizedEvidence.transactionEvidenceMode, 'CHAIN_VERIFIED_PARTICIPANT_V2_ENRICH');
  assert.equal(result.sanitizedEvidence.transactionEvidenceParticipantsComplete, true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, 'https://intelapi.publicaml.org/v2/enrich');
  assert.deepEqual(
    (seen[0].body.addresses as Array<Record<string, unknown>>).map((x) => x.wallet_address).sort(),
    [focus, sender].sort(),
  );
});

test('partial or degraded PublicAML graph evidence never approves a verified transaction', async () => {
  const cases: Array<{ name: string; sourceOverrides: Record<string, unknown>; reason: string }> = [
    {
      name: 'numeric direct-only score',
      sourceOverrides: {
        risk: { score: 2, level: 'LOW', scored: true, scope: 'direct_only', breakdown: { indirect_exposure: null } },
      },
      reason: 'KYT_RISK_GRAPH_ASSESSMENT_INCOMPLETE',
    },
    {
      name: 'numeric graph-partial score',
      sourceOverrides: {
        risk: { score: 2, level: 'LOW', scored: true, scope: 'graph_partial', breakdown: { indirect_exposure: 0 } },
      },
      reason: 'KYT_RISK_GRAPH_ASSESSMENT_INCOMPLETE',
    },
    {
      name: 'address outside the indexed graph',
      sourceOverrides: { in_graph: false },
      reason: 'KYT_ADDRESS_NOT_IN_PROVIDER_GRAPH',
    },
    {
      name: 'per-entity score-affecting backing-store degradation',
      sourceOverrides: { degraded: { reason: 'label_store_unavailable', calls: ['pg:axes'] }, risk: { score: null, level: null, scored: false, unscorable_reason: 'label_store_unavailable', breakdown: null } },
      reason: 'KYT_ENTITY_EVIDENCE_DEGRADED',
    },
    {
      name: 'missing required sanctions and issuer-control axes',
      sourceOverrides: { axes: { legal_status: null } },
      reason: 'KYT_ADDRESS_ATTRIBUTION_AXES_INCOMPLETE',
    },
  ];

  for (const item of cases) {
    resetPublicAmlAggregatorRuntimeForTests();
    const result = await screenTransactionWithEvidenceAggregator(
      request(),
      { NODE_ENV: 'test' },
      mockFetch(enrichResponse(item.sourceOverrides)) as typeof fetch,
      { maxRetries: 0, bypassCircuitBreaker: true },
    );
    assert.equal(result.outcome, 'UNAVAILABLE', item.name);
    assert.equal(result.transactionDecision, null, item.name);
    assert.ok(result.reasonCodes.includes(item.reason), JSON.stringify({ item, result }));
  }

  // Preserve a definitive sanctions block even when the propagation scope is partial.
  resetPublicAmlAggregatorRuntimeForTests();
  const sanctionedDirectOnly = await screenTransactionWithEvidenceAggregator(
    request(),
    { NODE_ENV: 'test' },
    mockFetch(enrichResponse({
      risk: { score: 5, level: 'LOW', scored: true, scope: 'direct_only', breakdown: { indirect_exposure: null } },
      axes: { legal_status: { category: 'sanction', source: 'ofac:test' }, asset_control: null },
    })) as typeof fetch,
    { maxRetries: 0, bypassCircuitBreaker: true },
  );
  assert.equal(sanctionedDirectOnly.outcome, 'BLOCKED');
  assert.equal(sanctionedDirectOnly.transactionDecision, 'block');

  // Known sanctions remain BLOCKED when graph coverage or a backing store is incomplete.
  for (const sourceOverrides of [
    { in_graph: false, risk: { score: null, level: null, scored: false, unscorable_reason: 'not_in_graph', scope: 'direct_only', indirect_assessed: 'not_in_graph' }, axes: { legal_status: { category: 'sanction', source: 'ofac:test' }, asset_control: null } },
    { degraded: { reason: 'label_store_unavailable', calls: ['pg:legal_status'] }, risk: { score: null, level: null, scored: false, unscorable_reason: 'label_store_unavailable', breakdown: null }, axes: { legal_status: { category: 'sanction', source: 'ofac:test' }, asset_control: null } },
  ]) {
    resetPublicAmlAggregatorRuntimeForTests();
    const blocked = await screenTransactionWithEvidenceAggregator(request(), { NODE_ENV: 'test' }, mockFetch(enrichResponse(sourceOverrides)) as typeof fetch, { maxRetries: 0, bypassCircuitBreaker: true });
    assert.equal(blocked.outcome, 'BLOCKED');
    assert.equal(blocked.transactionDecision, 'block');
  }

  // label_store_partial affects display fields only; risk and axes remain usable.
  resetPublicAmlAggregatorRuntimeForTests();
  const displayOnlyDegraded = await screenTransactionWithEvidenceAggregator(request(), { NODE_ENV: 'test' }, mockFetch(enrichResponse({ degraded: { reason: 'label_store_partial', calls: ['pg:display_label'] } })) as typeof fetch, { maxRetries: 0, bypassCircuitBreaker: true });
  assert.equal(displayOnlyDegraded.outcome, 'APPROVED');
  assert.equal(displayOnlyDegraded.partialEvidence, false);
  assert.ok(displayOnlyDegraded.warnings.includes('KYT_PROVIDER_DISPLAY_DATA_DEGRADED'));

  // Unconfirmed community claims require review, not a verified sanctions/freeze block.
  for (const sourceOverrides of [
    { axes: { legal_status: { category: 'sanction', basis: 'community_claim', confirmed: false, affects_score: false }, asset_control: null } },
    { axes: { legal_status: null, asset_control: { category: 'issuer-freeze', basis: 'community_claim', confirmed: false, affects_score: false, issuers: ['tether'], assets: [{ token: 'USDT', issuer: 'tether', state: 'frozen' }] } } },
  ]) {
    resetPublicAmlAggregatorRuntimeForTests();
    const communityClaim = await screenTransactionWithEvidenceAggregator(request(), { NODE_ENV: 'test' }, mockFetch(enrichResponse(sourceOverrides)) as typeof fetch, { maxRetries: 0, bypassCircuitBreaker: true });
    assert.equal(communityClaim.outcome, 'REVIEW');
    assert.equal(communityClaim.transactionDecision, 'review');
    assert.ok(communityClaim.reasonCodes.includes('KYT_UNCONFIRMED_COMMUNITY_CLAIM_REQUIRES_REVIEW'));
    assert.ok(!communityClaim.reasonCodes.includes('SANCTIONS_MATCH'));
    assert.ok(!communityClaim.reasonCodes.includes('TOKEN_ISSUER_FREEZE_MATCH'));
  }
});

test('sanctions and issuer-freeze checks apply to every verified transaction participant', async () => {
  resetPublicAmlAggregatorRuntimeForTests();
  const sanctioned = await screenTransactionWithEvidenceAggregator(
    request(),
    { NODE_ENV: 'test' },
    mockFetch(enrichResponse({
      risk: {
        score: 5,
        level: 'LOW',
        scored: true,
        breakdown: { propagated_sources: [] },
      },
      axes: { legal_status: { category: 'sanction', source: 'ofac:test' }, asset_control: null },
    })) as typeof fetch,
    { maxRetries: 0, bypassCircuitBreaker: true },
  );
  assert.equal(sanctioned.outcome, 'BLOCKED');
  assert.equal(sanctioned.transactionDecision, 'block');

  resetPublicAmlAggregatorRuntimeForTests();
  const frozen = await screenTransactionWithEvidenceAggregator(
    request(),
    { NODE_ENV: 'test' },
    mockFetch(enrichResponse({
      risk: {
        score: 3,
        level: 'LOW',
        scored: true,
        breakdown: { frozen_direct: { issuers: ['tether'], tokens: ['USDT'] }, propagated_sources: [] },
      },
      axes: { legal_status: null, asset_control: { category: 'issuer-freeze', issuers: ['tether'], assets: ['USDT'] } },
    })) as typeof fetch,
    { maxRetries: 0, bypassCircuitBreaker: true },
  );
  assert.equal(frozen.outcome, 'BLOCKED');
  assert.ok(frozen.reasonCodes.includes('TOKEN_ISSUER_FREEZE_MATCH'));
});

test('elevated and partial provider participant evidence cannot become an automatic transaction approval', async () => {
  resetPublicAmlAggregatorRuntimeForTests();
  const elevated = await screenTransactionWithEvidenceAggregator(
    request(),
    { NODE_ENV: 'test' },
    mockFetch(enrichResponse({
      risk: {
        score: 65,
        level: 'HIGH',
        scored: true,
        breakdown: { propagated_sources: [] },
      },
    })) as typeof fetch,
    { maxRetries: 0, bypassCircuitBreaker: true },
  );
  assert.equal(elevated.outcome, 'REVIEW');
  assert.equal(elevated.transactionDecision, 'review');

  resetPublicAmlAggregatorRuntimeForTests();
  const partial = await screenTransactionWithEvidenceAggregator(
    request(),
    { NODE_ENV: 'test' },
    mockFetch(enrichResponse({}, {}, { warnings: ['graph_partial'] })) as typeof fetch,
    { maxRetries: 0, bypassCircuitBreaker: true },
  );
  assert.equal(partial.outcome, 'REVIEW');
  assert.equal(partial.transactionDecision, 'review');
  assert.equal(partial.partialEvidence, true);
});

test('wrong chain hash, block, block hash, method, focus or omitted participants fail closed', async () => {
  const badCases = [
    evidence({ txHash: '0x' + 'c'.repeat(64) }),
    evidence({ blockNumber: blockNumber + 1 }),
    evidence({ blockHash: '0x' + 'd'.repeat(64) }),
    evidence({ verificationMethod: 'TRON_SOLIDITY_RECEIPT_AND_TRANSFER' }),
    evidence({ focusAddress: sender }),
    evidence({ participantAddresses: [sender] }),
  ];

  for (const item of badCases) {
    resetPublicAmlAggregatorRuntimeForTests();
    const allAddresses = Array.from(new Set([sender, focus, ...(item.participantAddresses ?? [])]));
    const completeResponse = {
      request_id: 'complete-mismatch-fixture',
      entities: allAddresses.map((address) => entity(address)),
      not_found: [],
    };
    const result = await screenTransactionWithEvidenceAggregator(
      request({ verifiedTransactionEvidence: item }),
      { NODE_ENV: 'test' },
      mockFetch(completeResponse) as typeof fetch,
      { maxRetries: 0, bypassCircuitBreaker: true },
    );
    assert.equal(result.outcome, 'UNAVAILABLE');
    assert.ok(result.reasonCodes.includes('KYT_TRANSACTION_CHAIN_EVIDENCE_MISMATCH'), JSON.stringify({ item, result }));
    assert.equal(result.transactionDecision, null);
  }
});

test('missing, unscored, not-found and oversized verified participants fail closed', async () => {
  resetPublicAmlAggregatorRuntimeForTests();
  const missing = await screenTransactionWithEvidenceAggregator(
    request(),
    { NODE_ENV: 'test' },
    mockFetch({
      request_id: 'partial-v2',
      entities: [entity(sender)],
      not_found: [{ wallet_address: focus, chain: 'ETH' }],
    }) as typeof fetch,
    { maxRetries: 0, bypassCircuitBreaker: true },
  );
  assert.equal(missing.outcome, 'UNAVAILABLE');

  resetPublicAmlAggregatorRuntimeForTests();
  const unscored = await screenTransactionWithEvidenceAggregator(
    request(),
    { NODE_ENV: 'test' },
    mockFetch(enrichResponse({
      risk: { score: null, level: 'LOW', scored: false, breakdown: {} },
    })) as typeof fetch,
    { maxRetries: 0, bypassCircuitBreaker: true },
  );
  assert.equal(unscored.outcome, 'UNAVAILABLE');

  resetPublicAmlAggregatorRuntimeForTests();
  const tooMany = Array.from({ length: 100 }, (_, i) => `0x${(i + 1).toString(16).padStart(40, '0')}`);
  const overflow = await screenTransactionWithEvidenceAggregator(
    request({
      addresses: tooMany,
      counterpartyAddresses: tooMany,
      verifiedTransactionEvidence: evidence({ participantAddresses: tooMany }),
    }),
    { NODE_ENV: 'test' },
    async () => { throw new Error('Provider must not be called for an oversized participant set'); },
    { maxRetries: 0, bypassCircuitBreaker: true },
  );
  assert.equal(overflow.outcome, 'UNAVAILABLE');
  assert.ok(overflow.reasonCodes.includes('KYT_INVALID_ADDRESS_BATCH'));
});

test('confirmed-deposit worker binds the same exact hash/block/focus and every verified input to KYT', () => {
  const source = readFileSync(join(process.cwd(), 'src/jobs/confirmationsWorker.ts'), 'utf8');
  assert.match(source, /verifiedTransactionEvidence:\s*\{/);
  assert.match(source, /txHash:\s*deposit\.tx_hash/);
  assert.match(source, /blockNumber:\s*typeof blockNumber === 'number' \? blockNumber : Number\.NaN/);
  assert.match(source, /blockHash:\s*blockHash \?\? ''/);
  assert.match(source, /focusAddress:\s*destinationAddress/);
  assert.match(source, /participantAddresses:\s*transactionParticipants/);
  assert.match(source, /transactionParticipants\s*=\s*Array\.from\(new Set\(\[/);
});
