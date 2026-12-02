import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isLikelyCorruptedTranslation } from '../src/lib/i18n-text-quality';

const localeDirectory = join(process.cwd(), 'src', 'locales');
const localeFiles = readdirSync(localeDirectory).filter((file) => file.endsWith('.json'));

function visitStrings(value: unknown, visit: (text: string, key: string) => void, prefix = ''): void {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => visitStrings(entry, visit, `${prefix}[${index}]`));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      visitStrings(child, visit, prefix ? `${prefix}.${key}` : key);
    }
    return;
  }
  if (typeof value === 'string') visit(value, prefix);
}

test('translation quality guard catches damaged question marks and UTF-8 replacement characters', () => {
  assert.equal(isLikelyCorruptedTranslation('Contrase?a'), true);
  assert.equal(isLikelyCorruptedTranslation('????????'), true);
  assert.equal(isLikelyCorruptedTranslation('Bad character �'), true);
  assert.equal(isLikelyCorruptedTranslation('Don?t have an account?'), true);
  assert.equal(isLikelyCorruptedTranslation('Are you sure?'), false);
  assert.equal(isLikelyCorruptedTranslation('¿Está seguro?'), false);
});

test('every locale dictionary is free of known encoding-corruption patterns', () => {
  for (const file of localeFiles) {
    const json = JSON.parse(readFileSync(join(localeDirectory, file), 'utf8').replace(/^\uFEFF/, ''));
    const damaged: string[] = [];
    visitStrings(json, (text, key) => {
      if (isLikelyCorruptedTranslation(text)) damaged.push(key);
    });
    assert.deepEqual(damaged, [], `${file} has corrupted translation values: ${damaged.join(', ')}`);
  }
});
