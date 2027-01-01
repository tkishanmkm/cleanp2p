import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('production release capability constants keep KYT and signer blocked until independently verified', () => {
  const source = fs.readFileSync(path.join(root, 'src/lib/security/production-funds-readiness.ts'), 'utf8');
  assert.match(source, /nonExportableSigner:\s*false/);
  assert.match(source, /singleServerSigner:\s*false/);
  assert.match(source, /onchainScreening:\s*false/);
  assert.match(source, /ltcOnchainScreening:\s*false/);
  assert.match(source, /env\.NODE_ENV !== 'production'/);
  assert.match(source, /getOwnRecordValue\(PRODUCTION_FUNDS_CAPABILITIES, capability\)/);
  assert.match(source, /PRODUCTION_FUNDS_CAPABILITIES\.ltcOnchainScreening/);
});

test('withdrawal API service blocks before privileged database access and any reservation', () => {
  const source = fs.readFileSync(path.join(root, 'src/lib/services/withdrawalService.ts'), 'utf8');
  const gate = source.indexOf('if (!isProductionFundsMovementReleased(process.env))');
  const dbClient = source.indexOf('const supabaseAdmin = getSupabaseAdminClient();');
  const reserve = source.indexOf(".rpc('reserve_withdrawal");
  assert.ok(gate >= 0, 'source-controlled release interlock is required');
  assert.ok(dbClient > gate, 'release interlock must run before privileged DB access');
  assert.ok(reserve < 0 || reserve > gate, 'no withdrawal reservation may precede release interlock');
});

test('production withdrawal, sweep, and deposit-credit workers share the release capabilities', () => {
  const worker = fs.readFileSync(path.join(root, 'src/jobs/worker-config.ts'), 'utf8');
  assert.match(worker, /isProductionCapabilityReleased\('onchainScreening', env\)/);
  assert.match(worker, /isProductionFundsMovementReleased\(env\)/);
  assert.match(worker, /WAYONES_WORKER_WITHDRAWAL_BROADCAST_APPROVED/);
  assert.match(worker, /WAYONES_WORKER_SWEEP_BROADCAST_APPROVED/);
});
