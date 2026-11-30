import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const route = readFileSync(new URL('../src/app/api/p2p/market-prices/route.ts', import.meta.url), 'utf8');

test('public market-price read does not require the Supabase service-role key', () => {
  assert.match(route, /import \{ createClient \} from '@\/lib\/supabase\/server'/);
  assert.match(route, /const supabase = await createClient\(\)/);
  assert.doesNotMatch(route, /getSupabaseAdminClient|SUPABASE_SERVICE_ROLE_KEY/);
});

test('public market-price read remains read-only and does not invent fallback prices', () => {
  assert.match(route, /\.from\('crypto_market_prices'\)[\s\S]*?\.select\(/);
  assert.doesNotMatch(route, /\.insert\(|\.upsert\(|\.update\(|\.delete\(/);
  assert.match(route, /Do NOT invent fake fallback prices/);
});

test('public market-price response preserves freshness metadata and avoids private caching', () => {
  assert.match(route, /is_stale: isStale/);
  assert.match(route, /age_seconds:/);
  assert.match(route, /Cache-Control': 'public, max-age=30, stale-while-revalidate=60'/);
});
