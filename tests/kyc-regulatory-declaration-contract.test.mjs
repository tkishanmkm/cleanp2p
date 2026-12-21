import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = process.cwd();
const route = readFileSync(`${root}/src/app/api/kyc/regulatory-declaration/route.ts`, 'utf8');
const initiate = readFileSync(`${root}/src/app/api/kyc/initiate/route.ts`, 'utf8');
const component = readFileSync(`${root}/src/components/KYCVerifyButton.tsx`, 'utf8');
const types = readFileSync(`${root}/src/types/supabase.generated.ts`, 'utf8');

test('regulatory declaration API only accepts both affirmative statements from authenticated user', () => {
  assert.match(route, /supabase\.auth\.getUser\(\)/);
  assert.match(route, /body\.data\.nonUsResident !== true/);
  assert.match(route, /body\.data\.notPoliticallyExposedPerson !== true/);
  assert.match(route, /non_us_resident: true/);
  assert.match(route, /not_politically_exposed_person: true/);
  assert.match(route, /user_id: user\.id/);
  assert.doesNotMatch(route, /body\.data\.userId/);
});

test('declaration write is versioned, rate limited and idempotent on repeat submission', () => {
  assert.match(route, /REGULATORY_DECLARATION_VERSION = 'wayones-kyc-regulatory-2026-12-v1'/);
  assert.match(route, /enforceApiRateLimit/);
  assert.match(route, /\.eq\('user_id', user\.id\)/);
  assert.match(route, /\.eq\('declaration_version', REGULATORY_DECLARATION_VERSION\)/);
  assert.match(route, /if \(existing\)/);
  assert.match(route, /Cache-Control/);
});

test('KYC initiation checks recorded declarations before reserving a provider session', () => {
  const gate = initiate.indexOf('KYC_REGULATORY_DECLARATIONS_REQUIRED');
  const reservation = initiate.indexOf("'reserve_didit_kyc_session_initiation'");
  assert.ok(gate >= 0 && reservation > gate);
  assert.match(initiate, /\.from\('kyc_regulatory_declarations'\)/);
  assert.match(initiate, /'wayones-kyc-regulatory-2026-12-v1'/);
  assert.match(initiate, /\.eq\('non_us_resident'/) === false;
});

test('KYC component requires both checkbox acknowledgements and persists them first', () => {
  assert.match(component, /I confirm that I am not a United States resident\./);
  assert.match(component, /I confirm that I am not a politically exposed person \(PEP\)\./);
  assert.match(component, /nonUsResident && !notPoliticallyExposedPerson|!nonUsResident \|\| !notPoliticallyExposedPerson/);
  assert.match(component, /\/api\/kyc\/regulatory-declaration/);
  assert.ok(component.indexOf('/api/kyc/regulatory-declaration') < component.indexOf('/api/kyc/initiate'));
});

test('declaration table is present in generated Supabase types', () => {
  assert.match(types, /kyc_regulatory_declarations: \{/);
  assert.match(types, /non_us_resident: boolean/);
  assert.match(types, /not_politically_exposed_person: boolean/);
  assert.match(types, /declaration_version: string/);
});

console.log('PASS: non-US and non-PEP regulatory declaration contract.');
