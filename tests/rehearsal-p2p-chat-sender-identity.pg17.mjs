import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

const { Pool } = pg;
const PG17_TEST_DATABASE_URL = process.env.PG17_TEST_DATABASE_URL || '';
const PG_BIN = process.env.PG17_BIN_DIR || 'C:\\Program Files\\PostgreSQL\\17\\bin';
const HAS_PG17 = existsSync(join(PG_BIN, 'initdb.exe')) && existsSync(join(PG_BIN, 'postgres.exe'));

function isAdministrator() {
  if (process.platform !== 'win32') return false;
  try {
    const groups = execFileSync('whoami.exe', ['/groups'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    return groups.split(/\r?\n/).some((line) => /S-1-5-32-544/i.test(line) && /Enabled group/i.test(line) && !/deny only/i.test(line));
  } catch {
    return false;
  }
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

async function waitForDatabase(pool, getDetails = () => '') {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      await pool.query('SELECT 1');
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  throw new Error('Disposable PostgreSQL 17 did not become ready. ' + getDetails());
}

async function asRole(pool, role, userId, callback) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE ' + role);
    await client.query(
      "SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claim.role', $2, true)",
      [userId || '', role],
    );
    return await callback(client);
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    client.release();
  }
}

test('disposable PostgreSQL 17: legacy P2P chat prevents sender spoofing and anonymous access', {
  skip: !PG17_TEST_DATABASE_URL && (!HAS_PG17 || isAdministrator()) ? 'Requires PG17_TEST_DATABASE_URL or local PostgreSQL 17 under a non-administrator identity.' : false,
}, async () => {
  const useExternalDatabase = Boolean(PG17_TEST_DATABASE_URL);
  const clusterDir = useExternalDatabase ? null : mkdtempSync(join(tmpdir(), 'wayones-p2p-chat-identity-pg17-'));
  const port = useExternalDatabase ? null : await findFreePort();
  const host = '127.0.0.1';
  let postgres = null;
  let startupError = '';
  const pool = new Pool(useExternalDatabase
    ? { connectionString: PG17_TEST_DATABASE_URL, max: 8 }
    : { host, port, user: 'postgres', database: 'postgres', max: 8 });

  const USER_A = '11111111-1111-4111-8111-111111111111';
  const USER_B = '22222222-2222-4222-8222-222222222222';
  const USER_C = '33333333-3333-4333-8333-333333333333';
  const TRADE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  try {
    if (!useExternalDatabase) {
      execFileSync(join(PG_BIN, 'initdb.exe'), ['-D', clusterDir, '-U', 'postgres', '--auth=trust', '--encoding=UTF8', '--no-sync'], { stdio: 'pipe' });
      postgres = spawn(join(PG_BIN, 'postgres.exe'), ['-D', clusterDir, '-p', String(port), '-h', host], { stdio: ['ignore', 'ignore', 'pipe'] });
      postgres.stderr?.setEncoding('utf8');
      postgres.stderr?.on('data', (chunk) => { startupError += chunk; });
    }
    await waitForDatabase(pool, () => 'exitCode=' + postgres?.exitCode + '\\n' + startupError);

    await pool.query(`
      CREATE ROLE anon NOLOGIN;
      CREATE ROLE authenticated NOLOGIN;
      CREATE ROLE service_role NOLOGIN BYPASSRLS;
      CREATE SCHEMA auth;
      GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;

      CREATE OR REPLACE FUNCTION auth.uid()
      RETURNS uuid LANGUAGE sql STABLE
      AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

      CREATE OR REPLACE FUNCTION auth.role()
      RETURNS text LANGUAGE sql STABLE
      AS $$ SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), current_user) $$;

      CREATE TABLE public.p2p_orders (id uuid PRIMARY KEY);
      CREATE TABLE public.trades (
        id uuid PRIMARY KEY,
        buyer_id text NOT NULL,
        seller_id text NOT NULL
      );
      CREATE TABLE public.p2p_chat_messages (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        order_id uuid NOT NULL REFERENCES public.p2p_orders(id) ON DELETE CASCADE,
        sender_id uuid NOT NULL,
        message text NOT NULL,
        created_at timestamptz DEFAULT now()
      );

      ALTER TABLE public.p2p_chat_messages ENABLE ROW LEVEL SECURITY;
      GRANT SELECT ON public.trades TO anon, authenticated, service_role;
      GRANT ALL PRIVILEGES ON public.p2p_chat_messages TO PUBLIC, anon, authenticated, service_role;

      -- Recreate the production-era weak policies before applying the fix.
      CREATE POLICY "Users can insert chat messages as sender"
        ON public.p2p_chat_messages FOR INSERT TO PUBLIC
        WITH CHECK (
          EXISTS (
            SELECT 1 FROM public.trades t
            WHERE t.id = p2p_chat_messages.order_id
              AND (t.buyer_id = (SELECT auth.uid())::text OR t.seller_id = (SELECT auth.uid())::text)
          )
        );
      CREATE POLICY "Users can view chat messages for their orders"
        ON public.p2p_chat_messages FOR SELECT TO PUBLIC
        USING (
          EXISTS (
            SELECT 1 FROM public.trades t
            WHERE t.id = p2p_chat_messages.order_id
              AND (t.buyer_id = (SELECT auth.uid())::text OR t.seller_id = (SELECT auth.uid())::text)
          )
        );

      INSERT INTO public.p2p_orders(id) VALUES ('${TRADE_ID}');
      INSERT INTO public.trades(id, buyer_id, seller_id)
      VALUES ('${TRADE_ID}', '${USER_A}', '${USER_B}');
    `);

    const migration = readFileSync(
      join(process.cwd(), 'supabase', 'migrations', '20261220180746_harden_legacy_p2p_chat_sender_identity.sql'),
      'utf8',
    );
    await pool.query(migration);
    await pool.query(migration); // Prove the forward migration is idempotent.

    const acl = await pool.query(`
      SELECT
        has_table_privilege('anon', 'public.p2p_chat_messages', 'SELECT') AS anon_select,
        has_table_privilege('anon', 'public.p2p_chat_messages', 'INSERT') AS anon_insert,
        has_table_privilege('authenticated', 'public.p2p_chat_messages', 'SELECT') AS auth_select,
        has_table_privilege('authenticated', 'public.p2p_chat_messages', 'INSERT') AS auth_insert,
        has_table_privilege('authenticated', 'public.p2p_chat_messages', 'UPDATE') AS auth_update,
        has_table_privilege('authenticated', 'public.p2p_chat_messages', 'DELETE') AS auth_delete,
        has_table_privilege('service_role', 'public.p2p_chat_messages', 'INSERT') AS service_insert
    `);
    assert.deepEqual(acl.rows[0], {
      anon_select: false,
      anon_insert: false,
      auth_select: true,
      auth_insert: true,
      auth_update: false,
      auth_delete: false,
      service_insert: true,
    });

    const valid = await asRole(pool, 'authenticated', USER_A, async (client) => {
      const inserted = await client.query(
        'INSERT INTO public.p2p_chat_messages(order_id, sender_id, message) VALUES ($1, $2, $3) RETURNING id',
        [TRADE_ID, USER_A, 'Buyer message'],
      );
      const visible = await client.query('SELECT sender_id, message FROM public.p2p_chat_messages WHERE id = $1', [inserted.rows[0].id]);
      assert.equal(visible.rows.length, 1);
      assert.equal(visible.rows[0].sender_id, USER_A);
      return inserted.rows[0].id;
    });
    assert.ok(valid, 'a legitimate participant message is accepted');

    await asRole(pool, 'authenticated', USER_A, async (client) => {
      await assert.rejects(
        client.query(
          'INSERT INTO public.p2p_chat_messages(order_id, sender_id, message) VALUES ($1, $2, $3)',
          [TRADE_ID, USER_B, 'Spoofed counterparty message'],
        ),
        /row-level security policy/i,
      );
    });

    await asRole(pool, 'authenticated', USER_C, async (client) => {
      await assert.rejects(
        client.query(
          'INSERT INTO public.p2p_chat_messages(order_id, sender_id, message) VALUES ($1, $2, $3)',
          [TRADE_ID, USER_C, 'Non-participant message'],
        ),
        /row-level security policy/i,
      );
    });

    await asRole(pool, 'anon', null, async (client) => {
      await assert.rejects(client.query('SELECT * FROM public.p2p_chat_messages'), /permission denied/i);
      await assert.rejects(
        client.query(
          'INSERT INTO public.p2p_chat_messages(order_id, sender_id, message) VALUES ($1, $2, $3)',
          [TRADE_ID, USER_A, 'Anonymous message'],
        ),
        /permission denied/i,
      );
    });

    await asRole(pool, 'service_role', null, async (client) => {
      const inserted = await client.query(
        'INSERT INTO public.p2p_chat_messages(order_id, sender_id, message) VALUES ($1, $2, $3) RETURNING id',
        [TRADE_ID, USER_B, 'Trusted server notice'],
      );
      assert.ok(inserted.rows[0].id, 'trusted service-role compatibility writes remain available');
    });
  } finally {
    await pool.end().catch(() => {});
    if (postgres && postgres.exitCode === null) {
      postgres.kill('SIGTERM');
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    if (clusterDir) rmSync(clusterDir, { recursive: true, force: true });
  }
});
