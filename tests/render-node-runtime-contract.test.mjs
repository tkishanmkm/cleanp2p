import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

test('Render Next.js build and server scripts execute under the pinned Node runtime', () => {
  assert.equal(packageJson.engines?.node, '24.20.0');
  assert.equal(readFileSync(new URL('../.node-version', import.meta.url), 'utf8').trim(), '24.20.0');
  assert.equal(
    packageJson.scripts.build,
    'node ./node_modules/next/dist/bin/next build',
  );
  assert.equal(
    packageJson.scripts.start,
    'node ./node_modules/next/dist/bin/next start -H 0.0.0.0',
  );
});
