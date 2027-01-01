import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/locales');
const files = fs.readdirSync(root).filter((name) => name.endsWith('.json'));

function findValues(value, key, result = []) {
  if (Array.isArray(value)) {
    for (const child of value) findValues(child, key, result);
  } else if (value && typeof value === 'object') {
    for (const [name, child] of Object.entries(value)) {
      if (name === key && typeof child === 'string') result.push(child);
      findValues(child, key, result);
    }
  }
  return result;
}

const localeData = files.map((name) => ({
  name,
  data: JSON.parse(fs.readFileSync(path.join(root, name), 'utf8')),
}));

test('AML policy copy does not claim blanket regulatory or sanctions compliance', () => {
  const localesWithAmlCopy = localeData
    .map(({ name, data }) => ({ name, values: findValues(data, 'amlP1') }))
    .filter(({ values }) => values.length > 0);
  assert.ok(localesWithAmlCopy.length >= 10, 'expected the supported AML policy translations to be present');

  const unsupportedClaims = [
    /strictly\s+complies/i,
    /strictly\s+conforms/i,
    /global(?:ly)?\s+compliance\s+regulations/i,
    /international\s+AML\s+regulations/i,
    /OFAC\s+sanctions/i,
    /FATF\s+guidelines/i,
  ];

  for (const { name, values } of localesWithAmlCopy) {
    assert.equal(values.length, 1, name + ' contains duplicate amlP1 entries');
    assert.ok(values[0].trim().length > 80, name + ' AML disclosure is unexpectedly short');
    for (const pattern of unsupportedClaims) {
      assert.doesNotMatch(values[0], pattern, name + ' contains unsupported compliance claim: ' + pattern);
    }
  }

  const en = localeData.find(({ name }) => name === 'en.json');
  assert.equal(
    findValues(en.data, 'amlP1')[0],
    'Wayones applies risk-based identity and transaction controls where available and required by law. Screening coverage varies by service and jurisdiction. A wallet or transaction is not considered screened or cleared unless the platform explicitly confirms the relevant check.'
  );
});

test('identity verification description does not imply international AML certification', () => {
  const localesWithVerifiedCopy = localeData
    .map(({ name, data }) => ({ name, values: findValues(data, 'verifiedDesc') }))
    .filter(({ values }) => values.length > 0);

  assert.ok(localesWithVerifiedCopy.length >= 5);
  for (const { name, values } of localesWithVerifiedCopy) {
    assert.equal(values.length, 1, name + ' contains duplicate verifiedDesc entries');
    assert.doesNotMatch(values[0], /international\s+AML|AML\s+regulations|global\s+compliance/i, name);
    assert.ok(values[0].trim().length > 20, name + ' verification description is unexpectedly short');
  }
});
