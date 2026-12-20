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
  } catch {
    return false;
  }
})();
const SKIP_REASON = !HAS_PG17
  ? 'PostgreSQL 17 local binaries are unavailable.'
  : IS_ADMINISTRATOR
    ? 'Run under a standard non-admin Windows identity.'
    : false;

const MIGRATIONS = [
  'supabase/migrations/20261216090000_trade_chat_server_side_security_guards.sql',
  'supabase/migrations/20261216091000_atomic_user_block_operation.sql',
  'supabase/migrations/20261216092000_feedback_ledger_private_reads.sql',
];

async function withJwtRole(client, role, sub, fn) {
  await client.query('BEGIN');
  try {
    await client.query("SELECT set_config('request.jwt.claim.role', $1, true)", [role]);
    await client.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [sub || '']);
    await client.query(`SET LOCAL ROLE ${role}`);
    const result = await fn();
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}

test('disposable PostgreSQL 17 rehearsal: 20261216 trade chat, atomic block, and feedback RLS migrations', { skip: SKIP_REASON }, async () => {
  const clusterDir = mkdtempSync(join(tmpdir(), 'wayones-20261216-pg17-'));
  const port = 59500 + (process.pid % 400);
  const host = '127.0.0.1';
  let pgProc = null;
  let startupError = '';
  const pool = new pg.Pool({ host, port, user: 'postgres', database: 'postgres' });

  const buyerId = '11111111-1111-4111-8111-111111111111';
  const sellerId = '22222222-2222-4222-8222-222222222222';
  const outsiderId = '33333333-3333-4333-8333-333333333333';
  const bannedId = '44444444-4444-4444-8444-444444444444';
  const adminId = '55555555-5555-4555-8555-555555555555';
  const openTradeUuid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const closedTradeUuid = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const disputedTradeUuid = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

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
      } catch {
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    }
    assert.ok(ready, 'Disposable PostgreSQL did not start: ' + startupError);

    await pool.query([
      'CREATE ROLE anon NOLOGIN;',
      'CREATE ROLE authenticated NOLOGIN;',
      'CREATE ROLE service_role NOLOGIN;',
      'GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;',
      'CREATE SCHEMA auth;',
      'GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;',
      "CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $fn$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $fn$;",
      "CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $fn$ SELECT NULLIF(current_setting('request.jwt.claim.role', true), '') $fn$;",
      "CREATE TABLE public.profiles (id uuid PRIMARY KEY, username text, role text DEFAULT 'user', status text NOT NULL DEFAULT 'active', account_status text DEFAULT 'active', is_admin boolean DEFAULT false, is_admin_account boolean DEFAULT false, is_banned boolean DEFAULT false, is_restricted boolean DEFAULT false, is_suspended boolean DEFAULT false, is_on_hold boolean DEFAULT false, is_emergency_frozen boolean DEFAULT false, is_minor_restricted boolean DEFAULT false, blocked_users text[] DEFAULT ARRAY[]::text[], updated_at timestamptz DEFAULT now());",
      "CREATE TABLE public.trades (id uuid PRIMARY KEY, trade_id text, buyer_id text NOT NULL, seller_id text NOT NULL, status text NOT NULL, escrow_status text, is_disputed boolean DEFAULT false);",
      "CREATE TABLE public.trade_messages (id bigserial PRIMARY KEY, trade_id text NOT NULL, sender_id text NOT NULL, message text, media_url text, media_type text DEFAULT 'none', file_name text, file_size bigint, is_moderator boolean DEFAULT false, visibility text DEFAULT 'all', created_at timestamptz DEFAULT now());",
      "CREATE TABLE public.trade_chat_messages (id bigserial PRIMARY KEY, trade_id text NOT NULL, sender_id text NOT NULL, message text, created_at timestamptz DEFAULT now());",
      'CREATE TABLE public.user_blocks (blocker_id uuid NOT NULL, blocked_id uuid NOT NULL, PRIMARY KEY (blocker_id, blocked_id));',
      'CREATE TABLE public.feedbacks (id bigserial PRIMARY KEY, trade_id uuid, reviewer_id uuid NOT NULL, reviewee_id uuid NOT NULL, rating text NOT NULL, comment text);',
      'CREATE TABLE public.feedback (id bigserial PRIMARY KEY, trade_id uuid, from_user uuid NOT NULL, to_user uuid NOT NULL, is_positive boolean NOT NULL, comment text);',
      'ALTER TABLE public.trade_messages ENABLE ROW LEVEL SECURITY;',
      'CREATE POLICY tm_auth_all ON public.trade_messages FOR ALL TO authenticated USING (true) WITH CHECK (true);',
      'GRANT SELECT, INSERT ON public.trade_messages TO authenticated, service_role;',
      'GRANT USAGE, SELECT ON SEQUENCE public.trade_messages_id_seq TO authenticated, service_role;',
      'GRANT SELECT, INSERT ON public.trade_chat_messages TO service_role;',
      'GRANT USAGE, SELECT ON SEQUENCE public.trade_chat_messages_id_seq TO service_role;',
      'ALTER TABLE public.feedbacks ENABLE ROW LEVEL SECURITY;',
      'CREATE POLICY "Feedbacks are viewable by everyone" ON public.feedbacks FOR SELECT USING (true);',
      'GRANT SELECT ON public.feedbacks TO anon, authenticated;',
      'ALTER TABLE public.feedback ENABLE ROW LEVEL SECURITY;',
      'CREATE POLICY "Public feedback is viewable by everyone" ON public.feedback FOR SELECT USING (true);',
      'GRANT SELECT ON public.feedback TO anon, authenticated;',
    ].join('\n'));

    await pool.query(
      `INSERT INTO public.profiles (id, username, role, is_admin, is_banned) VALUES
       ($1, 'buyer1', 'user', false, false),
       ($2, 'seller1', 'user', false, false),
       ($3, 'outsider1', 'user', false, false),
       ($4, 'banned1', 'user', false, true),
       ($5, 'admin1', 'admin', true, false)`,
      [buyerId, sellerId, outsiderId, bannedId, adminId],
    );

    await pool.query(
      `INSERT INTO public.trades (id, trade_id, buyer_id, seller_id, status, escrow_status, is_disputed) VALUES
       ($1, 'TRD-OPEN', $4, $5, 'payment_sent', 'locked', false),
       ($2, 'TRD-CLOSED', $4, $5, 'completed', 'released', false),
       ($3, 'TRD-DISPUTE', $4, $5, 'disputed', 'disputed', true)`,
      [openTradeUuid, closedTradeUuid, disputedTradeUuid, buyerId, sellerId],
    );

    await pool.query(
      `INSERT INTO public.feedbacks (trade_id, reviewer_id, reviewee_id, rating, comment) VALUES ($1, $2, $3, 'positive', 'fast release')`,
      [closedTradeUuid, buyerId, sellerId],
    );
    await pool.query(
      `INSERT INTO public.feedback (trade_id, from_user, to_user, is_positive, comment) VALUES ($1, $2, $3, true, 'legacy ok')`,
      [closedTradeUuid, buyerId, sellerId],
    );

    for (const file of MIGRATIONS) {
      await pool.query(readFileSync(file, 'utf8'));
    }

    const client = await pool.connect();
    try {
      // 1) Normal buyer message on open trade succeeds (would fail if v_is_elevated were undeclared).
      await withJwtRole(client, 'authenticated', buyerId, async () => {
        await client.query(
          `INSERT INTO public.trade_messages (trade_id, sender_id, message) VALUES ($1, $2, 'Hello, payment sent via bank transfer.')`,
          [openTradeUuid, buyerId],
        );
      });

      // 2) Closed trade chat rejects participant message.
      await assert.rejects(
        withJwtRole(client, 'authenticated', buyerId, async () => {
          await client.query(
            `INSERT INTO public.trade_messages (trade_id, sender_id, message) VALUES ($1, $2, 'Still trying to chat')`,
            [closedTradeUuid, buyerId],
          );
        }),
        /Trade chat is closed after the trade has completed or been cancelled/,
      );

      // 3) Sender spoofing rejected.
      await assert.rejects(
        withJwtRole(client, 'authenticated', buyerId, async () => {
          await client.query(
            `INSERT INTO public.trade_messages (trade_id, sender_id, message) VALUES ($1, $2, 'Spoof')`,
            [openTradeUuid, sellerId],
          );
        }),
        /Chat sender identity does not match/,
      );

      // 4) Non-participant outsider rejected.
      await assert.rejects(
        withJwtRole(client, 'authenticated', outsiderId, async () => {
          await client.query(
            `INSERT INTO public.trade_messages (trade_id, sender_id, message) VALUES ($1, $2, 'Spying')`,
            [openTradeUuid, outsiderId],
          );
        }),
        /Only trade participants may send messages/,
      );

      // 5) Moderator flag spoofing rejected.
      await assert.rejects(
        withJwtRole(client, 'authenticated', buyerId, async () => {
          await client.query(
            `INSERT INTO public.trade_messages (trade_id, sender_id, message, is_moderator) VALUES ($1, $2, 'Pay now!', true)`,
            [openTradeUuid, buyerId],
          );
        }),
        /Only verified moderators/,
      );

      // 6) moderator_only blocked outside dispute, allowed inside dispute.
      await assert.rejects(
        withJwtRole(client, 'authenticated', buyerId, async () => {
          await client.query(
            `INSERT INTO public.trade_messages (trade_id, sender_id, message, visibility) VALUES ($1, $2, 'Hidden', 'moderator_only')`,
            [openTradeUuid, buyerId],
          );
        }),
        /Moderator-only evidence is available only while a trade is in dispute/,
      );
      await withJwtRole(client, 'authenticated', buyerId, async () => {
        await client.query(
          `INSERT INTO public.trade_messages (trade_id, sender_id, message, visibility) VALUES ($1, $2, 'Dispute note', 'moderator_only')`,
          [disputedTradeUuid, buyerId],
        );
      });

      // 7) Off-platform contact blocked.
      await assert.rejects(
        withJwtRole(client, 'authenticated', buyerId, async () => {
          await client.query(
            `INSERT INTO public.trade_messages (trade_id, sender_id, message) VALUES ($1, $2, 'Ping me on whatsapp +919876543210')`,
            [openTradeUuid, buyerId],
          );
        }),
        /Off-platform contact details are not allowed/,
      );

      // 8) Media proxy scoping: reject foreign trade path; accept own canonical path.
      await assert.rejects(
        withJwtRole(client, 'authenticated', buyerId, async () => {
          await client.query(
            `INSERT INTO public.trade_messages (trade_id, sender_id, message, media_type, media_url) VALUES ($1, $2, 'Receipt', 'image', $3)`,
            [openTradeUuid, buyerId, `/api/trade/media?key=trades%2F${closedTradeUuid}%2Fimages%2Fproof.jpg`],
          );
        }),
        /Trade attachment must reference an object/,
      );
      await withJwtRole(client, 'authenticated', buyerId, async () => {
        await client.query(
          `INSERT INTO public.trade_messages (trade_id, sender_id, message, media_type, media_url) VALUES ($1, $2, 'Receipt', 'image', $3)`,
          [openTradeUuid, buyerId, `/api/trade/media?key=trades%2F${openTradeUuid}%2Fimages%2Fproof.jpg`],
        );
      });

      // 9) Quota trigger blocks 101st human message (including legacy trade_chat_messages count).
      await withJwtRole(client, 'service_role', '', async () => {
        await client.query(
          `INSERT INTO public.trade_chat_messages (trade_id, sender_id, message)
           SELECT $1, $2, 'msg ' || g FROM generate_series(1, 98) AS g`,
          [openTradeUuid, buyerId],
        );
      });
      // 2 already in trade_messages + 98 in trade_chat_messages = 100
      await assert.rejects(
        withJwtRole(client, 'authenticated', buyerId, async () => {
          await client.query(
            `INSERT INTO public.trade_messages (trade_id, sender_id, message) VALUES ($1, $2, '101st message')`,
            [openTradeUuid, buyerId],
          );
        }),
        /100-message limit/,
      );

      // 10) set_user_block_atomic: anon denied, admin target denied, BLOCK & UNBLOCK synchronize both tables.
      await assert.rejects(
        withJwtRole(client, 'anon', '', async () => {
          await client.query('SELECT public.set_user_block_atomic($1, $2)', [sellerId, 'BLOCK']);
        }),
        /permission denied/,
      );
      await assert.rejects(
        withJwtRole(client, 'authenticated', buyerId, async () => {
          await client.query('SELECT public.set_user_block_atomic($1, $2)', [adminId, 'BLOCK']);
        }),
        /Administrator and moderator accounts cannot be blocked/,
      );
      await assert.rejects(
        withJwtRole(client, 'authenticated', bannedId, async () => {
          await client.query('SELECT public.set_user_block_atomic($1, $2)', [sellerId, 'BLOCK']);
        }),
        /Restricted accounts cannot manage block relationships/,
      );

      await withJwtRole(client, 'authenticated', buyerId, async () => {
        const res = await client.query('SELECT public.set_user_block_atomic($1, $2) AS r', [sellerId, 'BLOCK']);
        assert.equal(res.rows[0].r.success, true);
      });
      const afterBlock = await client.query('SELECT COUNT(*)::int AS cnt FROM public.user_blocks WHERE blocker_id = $1 AND blocked_id = $2', [buyerId, sellerId]);
      const mirrorBlock = await client.query('SELECT blocked_users FROM public.profiles WHERE id = $1', [buyerId]);
      assert.equal(afterBlock.rows[0].cnt, 1);
      assert.deepEqual(mirrorBlock.rows[0].blocked_users, [sellerId]);

      await withJwtRole(client, 'authenticated', buyerId, async () => {
        const res = await client.query('SELECT public.set_user_block_atomic($1, $2) AS r', [sellerId, 'UNBLOCK']);
        assert.equal(res.rows[0].r.success, true);
      });
      const afterUnblock = await client.query('SELECT COUNT(*)::int AS cnt FROM public.user_blocks WHERE blocker_id = $1 AND blocked_id = $2', [buyerId, sellerId]);
      const mirrorUnblock = await client.query('SELECT blocked_users FROM public.profiles WHERE id = $1', [buyerId]);
      assert.equal(afterUnblock.rows[0].cnt, 0);
      assert.deepEqual(mirrorUnblock.rows[0].blocked_users, []);

      // 11) Feedback RLS: anon denied, outsider sees 0, involved buyer & seller see 1.
      await assert.rejects(
        withJwtRole(client, 'anon', '', async () => {
          await client.query('SELECT * FROM public.feedbacks');
        }),
        /permission denied/,
      );
      await assert.rejects(
        withJwtRole(client, 'anon', '', async () => {
          await client.query('SELECT * FROM public.feedback');
        }),
        /permission denied/,
      );
      const outsiderFeedbacks = await withJwtRole(client, 'authenticated', outsiderId, async () => {
        return (await client.query('SELECT * FROM public.feedbacks')).rows.length;
      });
      const outsiderLegacy = await withJwtRole(client, 'authenticated', outsiderId, async () => {
        return (await client.query('SELECT * FROM public.feedback')).rows.length;
      });
      assert.equal(outsiderFeedbacks, 0);
      assert.equal(outsiderLegacy, 0);

      const sellerFeedbacks = await withJwtRole(client, 'authenticated', sellerId, async () => {
        return (await client.query('SELECT * FROM public.feedbacks')).rows.length;
      });
      assert.equal(sellerFeedbacks, 1);
    } finally {
      client.release();
    }
  } finally {
    await pool.end().catch(() => {});
    try {
      execFileSync(pg17Binary("pg_ctl"), ['-D', clusterDir, 'stop', '-m', 'immediate'], { stdio: 'ignore' });
    } catch {
      if (pgProc && pgProc.exitCode === null) {
        pgProc.kill('SIGTERM');
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    }
    rmSync(clusterDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  }
});
