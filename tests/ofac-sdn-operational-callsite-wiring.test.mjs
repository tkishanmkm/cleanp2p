import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const cases = [
  ['deposit confirmations', 'src/jobs/confirmationsWorker.ts'],
  ['deposit sweeper', 'src/jobs/sweeperWorker.ts'],
  ['withdrawal pre-reservation', 'src/lib/services/withdrawalService.ts'],
  ['withdrawal final worker re-screen', 'src/jobs/withdrawalWorker.ts'],
];

test('all live deposit, sweep and withdrawal screening entry points run the OFAC SDN pre-screen', () => {
  for (const [label, relativePath] of cases) {
    const source = readFileSync(relativePath, 'utf8');
    assert.match(
      source,
      /import \{ createSupabaseOfacSdnScreener \} from ['"]@\/lib\/compliance\/ofac-sdn-screening['"]/,
      `${label}: OFAC screener import missing`,
    );
    assert.equal(
      (source.match(/createSupabaseOfacSdnScreener\(supabaseAdmin\)/g) ?? []).length,
      1,
      `${label}: expected exactly one service-role OFAC screener binding`,
    );
    assert.match(
      source,
      /screenOnchainOperation\([\s\S]{0,8000}?ofacScreening:\s*createSupabaseOfacSdnScreener\(supabaseAdmin\)/,
      `${label}: screening call does not require the OFAC pre-screen`,
    );
  }
});
