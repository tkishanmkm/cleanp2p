import { PG17_BIN_DIR, pg17Binary } from "./pg17-runtime.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

const PG_BIN = PG17_BIN_DIR;
const HAS_PG17 = existsSync(pg17Binary("initdb")) && existsSync(pg17Binary("pg_isready"));
const IS_ADMINISTRATOR = process.platform === 'win32' && (() => {
  try {
    const groups = execFileSync('whoami.exe', ['/groups', '/fo', 'csv'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    return groups.split(/\r?\n/).some((line) => /S-1-5-32-544/i.test(line) && !/deny only/i.test(line) && /Enabled group/i.test(line));
  } catch { return false; }
})();
const SKIP_REASON = !HAS_PG17
  ? 'PostgreSQL 17 local binaries are unavailable.'
  : IS_ADMINISTRATOR
    ? 'Run under a standard non-admin Windows identity.'
    : false;

const MIGRATION = 'supabase/migrations/20261219212000_atomic_trade_media_quotas.sql';
const USER_ID = '00000000-0000-0000-0000-000000000099';

test('disposable PostgreSQL 17 rehearsal: mirrored third uploads, direct message uploads, external links, and concurrent quota enforcement', { skip: SKIP_REASON }, async () => {
  const clusterDir = mkdtempSync(join(tmpdir(), 'wayones-trade-media-quota-pg17-'));
  const port = 59000 + (process.pid % 500);
  const host = '127.0.0.1';
  let pgProc = null;
  let startupError = '';
  const pool = new pg.Pool({ host, port, user: 'postgres', database: 'postgres', max: 10 });

  try {
    execFileSync(pg17Binary("initdb"), ['-D', clusterDir, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--locale=C'], { stdio: 'ignore' });
    pgProc = spawn(pg17Binary("postgres"), ['-D', clusterDir, '-p', String(port), '-h', host, ...(process.platform === 'win32' ? [] : ['-k', clusterDir])], { stdio: ['ignore', 'ignore', 'pipe'] });
    pgProc.stderr?.setEncoding('utf8');
    pgProc.stderr?.on('data', chunk => { startupError += chunk; });

    let ready = false;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (pgProc.exitCode !== null) break;
      try {
        execFileSync(pg17Binary("pg_isready"), ['-h', host, '-p', String(port), '-U', 'postgres'], { stdio: 'ignore' });
        ready = true;
        break;
      } catch { await new Promise(resolve => setTimeout(resolve, 250)); }
    }
    assert.ok(ready, 'Disposable PostgreSQL did not start: ' + startupError);

    await pool.query([
      'CREATE ROLE anon NOLOGIN;',
      'CREATE ROLE authenticated NOLOGIN;',
      'CREATE ROLE service_role NOLOGIN;',
      'CREATE TABLE public.trade_files (',
      '  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),',
      '  trade_id uuid NOT NULL,',
      '  uploaded_by uuid NOT NULL,',
      '  file_type text NOT NULL,',
      '  object_key text NOT NULL,',
      '  is_external_link boolean DEFAULT false',
      ');',
      'CREATE TABLE public.trade_messages (',
      '  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),',
      '  trade_id text NOT NULL,',
      '  sender_id text NOT NULL,',
      "  media_type text DEFAULT 'none',",
      '  media_url text',
      ');'
    ].join('\n'));

    await pool.query(readFileSync(MIGRATION, 'utf8'));

    const functionAcl = await pool.query(
      "SELECT has_function_privilege('anon', 'public.enforce_trade_media_quota()', 'EXECUTE') AS anon_exec, has_function_privilege('authenticated', 'public.enforce_trade_media_quota()', 'EXECUTE') AS auth_exec, has_function_privilege('service_role', 'public.enforce_trade_media_quota()', 'EXECUTE') AS service_exec",
    );
    assert.deepEqual(functionAcl.rows[0], { anon_exec: false, auth_exec: false, service_exec: false });

    const triggerCounts = await pool.query(
      "SELECT c.relname, count(*)::integer AS trigger_count FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid WHERE NOT t.tgisinternal AND t.tgname='c_enforce_trade_media_quota' GROUP BY c.relname ORDER BY c.relname",
    );
    assert.deepEqual(triggerCounts.rows, [
      { relname: 'trade_files', trigger_count: 1 },
      { relname: 'trade_messages', trigger_count: 1 },
    ]);

    async function insertFile(tradeId, objectKey, fileType = 'image', external = false) {
      return pool.query(
        'INSERT INTO public.trade_files (trade_id, uploaded_by, file_type, object_key, is_external_link) VALUES ($1, $2, $3, $4, $5)',
        [tradeId, USER_ID, fileType, objectKey, external],
      );
    }
    async function insertMessage(tradeId, objectKey, mediaType = 'image') {
      const mediaUrl = '/api/trade/media?key=' + encodeURIComponent(objectKey);
      return pool.query(
        'INSERT INTO public.trade_messages (trade_id, sender_id, media_type, media_url) VALUES ($1, $2, $3, $4)',
        [tradeId, USER_ID, mediaType, mediaUrl],
      );
    }
    async function assertQuotaRejected(promise, scenario) {
      await assert.rejects(promise, (error) => {
        assert.equal(error.code, 'P0001', scenario + ' must fail with P0001');
        assert.equal(error.detail, 'TRADE_MEDIA_LIMIT_REACHED', scenario + ' must expose the stable quota detail');
        return true;
      });
    }

    // Two mirrored legacy/new uploads count as two physical objects. The
    // third file row and its matching chat row both succeed; the fourth fails.
    const mirroredTrade = '00000000-0000-0000-0000-000000000001';
    for (const key of ['trades/t1/one.png', 'trades/t1/two.png']) {
      await insertFile(mirroredTrade, key);
      await insertMessage(mirroredTrade, key);
    }
    const thirdMirroredKey = 'trades/t1/three.png';
    await insertFile(mirroredTrade, thirdMirroredKey);
    await insertMessage(mirroredTrade, thirdMirroredKey);
    await assertQuotaRejected(insertFile(mirroredTrade, 'trades/t1/four.png'), 'fourth mirrored-route image');

    const mirroredCount = await pool.query(
      'SELECT count(DISTINCT attachment_key)::integer AS count FROM (SELECT object_key AS attachment_key FROM public.trade_files WHERE trade_id::text=$1 AND uploaded_by::text=$2 AND NOT is_external_link UNION ALL SELECT regexp_replace(split_part(split_part(media_url, \'key=\', 2), \'&\', 1), \'%2F\', \'/\', \'gi\') FROM public.trade_messages WHERE trade_id::text=$1 AND sender_id::text=$2) q',
      [mirroredTrade, USER_ID],
    );
    assert.equal(mirroredCount.rows[0].count, 3);

    // Direct authenticated chat-media writes cannot bypass the table trigger.
    const messageOnlyTrade = '00000000-0000-0000-0000-000000000002';
    for (const key of ['trades/t2/one.png', 'trades/t2/two.png', 'trades/t2/three.png']) {
      await insertMessage(messageOnlyTrade, key);
    }
    await assertQuotaRejected(insertMessage(messageOnlyTrade, 'trades/t2/four.png'), 'fourth direct chat image');

    // External cloud links do not consume the binary attachment quota.
    const cloudTrade = '00000000-0000-0000-0000-000000000003';
    for (let i = 0; i < 5; i += 1) {
      await insertFile(cloudTrade, 'external-' + i, 'document', true);
      await pool.query(
        'INSERT INTO public.trade_messages (trade_id, sender_id, media_type, media_url) VALUES ($1, $2, $3, $4)',
        [cloudTrade, USER_ID, 'document', 'https://drive.google.com/file/d/' + i + '/view'],
      );
    }
    for (const key of ['trades/t3/one.pdf', 'trades/t3/two.pdf', 'trades/t3/three.pdf']) {
      await insertFile(cloudTrade, key, 'document');
      await insertMessage(cloudTrade, key, 'document');
    }
    await assertQuotaRejected(insertFile(cloudTrade, 'trades/t3/four.pdf', 'document'), 'fourth binary document after cloud links');

    // Two uploads race when two slots are occupied. The shared transaction
    // advisory lock must let only one contender become the third attachment.
    const concurrentTrade = '00000000-0000-0000-0000-000000000004';
    for (const key of ['trades/t4/one.png', 'trades/t4/two.png']) {
      await insertFile(concurrentTrade, key);
      await insertMessage(concurrentTrade, key);
    }
    const concurrent = await Promise.allSettled([
      insertFile(concurrentTrade, 'trades/t4/three-a.png'),
      insertFile(concurrentTrade, 'trades/t4/three-b.png'),
    ]);
    assert.equal(concurrent.filter(result => result.status === 'fulfilled').length, 1);
    const rejected = concurrent.filter(result => result.status === 'rejected');
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.detail, 'TRADE_MEDIA_LIMIT_REACHED');

    console.log('PASS: third mirrored upload succeeds; fourth/direct/concurrent excess uploads are rejected; external cloud links are excluded.');
  } finally {
    await pool.end().catch(() => {});
    if (pgProc && !pgProc.killed) {
      pgProc.kill('SIGTERM');
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    rmSync(clusterDir, { recursive: true, force: true });
  }
});
