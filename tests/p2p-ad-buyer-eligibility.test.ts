import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  evaluateP2PAdBuyerEligibility,
  resolveP2PAdBuyerId,
} from '../src/lib/p2p-ad-buyer-eligibility';

const tier1 = { full_name: 'Tier One', kyc_status: 'pending', is_verified: false, id_verified: false };
const tier2 = { full_name: 'Verified Legal Name', kyc_status: 'approved', is_verified: true, id_verified: true };

test('Tier 1 can buy when the ad has no explicit verified-buyer requirements', () => {
  assert.deepEqual(evaluateP2PAdBuyerEligibility({}, tier1), { allowed: true, buyerId: '' });
});

test('require_verified_users rejects Tier 1 and accepts Tier 2', () => {
  assert.equal(evaluateP2PAdBuyerEligibility({ require_verified_users: true }, tier1).allowed, false);
  assert.equal(evaluateP2PAdBuyerEligibility({ require_verified_users: true }, tier2).allowed, true);
});

test('require_full_name_verified requires both Tier 2 status and a KYC-verified profile full name', () => {
  assert.equal(evaluateP2PAdBuyerEligibility({ require_full_name_verified: true }, tier1).allowed, false);
  assert.equal(
    evaluateP2PAdBuyerEligibility(
      { require_full_name_verified: true },
      { ...tier2, full_name: null },
    ).allowed,
    false,
  );
  assert.equal(evaluateP2PAdBuyerEligibility({ require_full_name_verified: true }, tier2).allowed, true);
});

test('unverified display-only profile name does not satisfy verified legal-name requirements', () => {
  assert.equal(
    evaluateP2PAdBuyerEligibility(
      { require_full_name_verified: true },
      { ...tier1, full_name: null },
    ).allowed,
    false,
  );
});

test('BUY ad buyer is the ad owner, not the authenticated seller', () => {
  assert.equal(resolveP2PAdBuyerId({ type: 'BUY', user_id: 'ad-owner' }, 'caller-seller'), 'ad-owner');
});

test('SELL ad buyer is the authenticated caller', () => {
  assert.equal(resolveP2PAdBuyerId({ type: 'SELL', user_id: 'ad-owner' }, 'caller-buyer'), 'caller-buyer');
});

test('all trade-initiation API routes enforce the shared buyer ad requirement policy', () => {
  const paths = [
    '../src/app/api/trades/initiate/route.ts',
    '../src/app/api/trades/route.ts',
    '../src/app/api/trades/create/route.ts',
    '../src/app/api/p2p/orders/create/route.ts',
  ];
  for (const path of paths) {
    const source = readFileSync(new URL(path, import.meta.url), 'utf8');
    assert.match(source, /checkP2PAdBuyerEligibility/,
      `${path} must use shared buyer verification policy`);
  }
  const helper = readFileSync(
    new URL('../src/lib/p2p-ad-buyer-eligibility.ts', import.meta.url),
    'utf8',
  );
  assert.match(helper, /ad\.require_verified_users/);
  assert.match(helper, /ad\.require_full_name_verified/);
  assert.match(helper, /adType === 'BUY' \? String\(ad\.user_id \|\| ''\)/);
});
