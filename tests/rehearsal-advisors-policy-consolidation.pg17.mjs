import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import pg from 'pg';

const { Pool } = pg;

function getPg17BinDir() {
  const candidates = [
    process.env.PG17_BIN_DIR,
    'C:\\Program Files\\PostgreSQL\\17\\bin',
  ].filter(Boolean);
  for (const dir of candidates) {
    try {
      const ver = execFileSync(path.join(dir, 'postgres.exe'), ['--version'], { encoding: 'utf8' });
      if (/17\.\d+/.test(ver)) return dir;
    } catch {}
  }
  return null;
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
  });
}

function isRunningElevatedWindowsAdmin() {
  if (process.platform !== 'win32') return false;
  try {
    const out = execFileSync('whoami.exe', ['/groups'], { encoding: 'utf8' });
    return out
      .split(/\r?\n/)
      .some((l) => /S-1-5-32-544/i.test(l) && /Enabled group/i.test(l) && !/deny only/i.test(l));
  } catch {
    return false;
  }
}

async function waitForPg(pool) {
  for (let i = 0; i < 40; i += 1) {
    try {
      await pool.query('SELECT 1');
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  throw new Error('PG17 cluster startup timed out.');
}

test('disposable PG17 advisor rehearsal: consolidates all 14 multiple_permissive_policies while enforcing strict owner/admin/anon RLS', async (t) => {
  const binDir = getPg17BinDir();
  if (!binDir || isRunningElevatedWindowsAdmin()) {
    t.skip('Requires non-elevated Windows token and local PG17 binaries.');
    return;
  }

  const dataDir = mkdtempSync(path.join(tmpdir(), 'wayones-pg17-rls-consolidate-'));
  const port = await findFreePort();
  let proc = null;
  let pool = null;

  const USER_A = '11111111-1111-4111-8111-111111111111';
  const USER_B = '22222222-2222-4222-8222-222222222222';
  const ADMIN_ID = '33333333-3333-4333-8333-333333333333';

  try {
    execFileSync(
      path.join(binDir, 'initdb.exe'),
      ['-D', dataDir, '-U', 'postgres', '--auth=trust', '--encoding=UTF8', '--no-sync'],
      { stdio: 'pipe' },
    );
    proc = spawn(
      path.join(binDir, 'postgres.exe'),
      ['-D', dataDir, '-p', String(port), '-k', dataDir, '-h', '127.0.0.1'],
      { stdio: 'pipe' },
    );
    pool = new Pool({ host: '127.0.0.1', port, user: 'postgres', database: 'postgres', max: 10 });
    await waitForPg(pool);

    // Bootstrap roles, auth stubs, is_admin(), all 14 production tables & exact pre-consolidation duplicate policies
    await pool.query(`
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE ROLE anon NOLOGIN;
      CREATE ROLE authenticated NOLOGIN;
      CREATE ROLE service_role NOLOGIN;
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
      GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;

      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
      $$;
      CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
        SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), current_user);
      $$;
      CREATE OR REPLACE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
        SELECT auth.role() = 'service_role' OR auth.uid() = '${ADMIN_ID}'::uuid;
      $$;

      CREATE TABLE public.admin_main_wallets (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
      CREATE TABLE public.escrow_ledger (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
      CREATE TABLE public.ads (id uuid PRIMARY KEY, user_id uuid, active boolean, is_active boolean, is_deleted boolean, status varchar);
      CREATE TABLE public.p2p_ads (id uuid PRIMARY KEY, user_id uuid, active boolean, is_active boolean, is_deleted boolean, status text);
      CREATE TABLE public.deposits (id uuid PRIMARY KEY, user_id uuid);
      CREATE TABLE public.ledger_entries (id uuid PRIMARY KEY, user_id uuid);
      CREATE TABLE public.onchain_deposits (id uuid PRIMARY KEY, user_id uuid);
      CREATE TABLE public.profiles (id uuid PRIMARY KEY);
      CREATE TABLE public.user_wallets (id uuid PRIMARY KEY, user_id uuid);
      CREATE TABLE public.wallet_assets (id uuid PRIMARY KEY, user_id uuid);
      CREATE TABLE public.wallet_balances (id uuid PRIMARY KEY, user_id uuid);
      CREATE TABLE public.wallet_transactions (id uuid PRIMARY KEY, user_id uuid);
      CREATE TABLE public.wallets (id uuid PRIMARY KEY, user_id uuid);
      CREATE TABLE public.withdrawals (id uuid PRIMARY KEY, user_id uuid);

      DO $$ DECLARE tbl text;
      BEGIN
        FOREACH tbl IN ARRAY ARRAY['admin_main_wallets','escrow_ledger','ads','p2p_ads','deposits','ledger_entries','onchain_deposits','profiles','user_wallets','wallet_assets','wallet_balances','wallet_transactions','wallets','withdrawals'] LOOP
          EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
          EXECUTE format('GRANT SELECT ON public.%I TO authenticated', tbl);
        END LOOP;
      END $$;
      GRANT SELECT ON public.ads TO anon;
      GRANT SELECT ON public.p2p_ads TO anon;
      GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;

      -- Recreate exact 14 duplicate policy groups observed on production before consolidation
      CREATE POLICY "Enable all access for service role on admin_main_wallets" ON public.admin_main_wallets FOR ALL TO PUBLIC USING ((SELECT auth.role()) = 'service_role');
      CREATE POLICY admin_main_wallets_admin_select ON public.admin_main_wallets FOR SELECT TO authenticated USING (public.is_admin());
      CREATE POLICY "Enable all access for service role on escrow_ledger" ON public.escrow_ledger FOR ALL TO PUBLIC USING ((SELECT auth.role()) = 'service_role');
      CREATE POLICY escrow_ledger_admin_select ON public.escrow_ledger FOR SELECT TO authenticated USING (public.is_admin());

      CREATE POLICY ads_owner_read ON public.ads FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
      CREATE POLICY ads_public_active_read ON public.ads FOR SELECT TO anon, authenticated USING (COALESCE(active,false) IS TRUE AND COALESCE(is_active,false) IS TRUE AND COALESCE(is_deleted,false) IS FALSE AND lower(btrim(COALESCE(status,'')::text))='active');
      CREATE POLICY p2p_ads_owner_read ON public.p2p_ads FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
      CREATE POLICY p2p_ads_public_active_read ON public.p2p_ads FOR SELECT TO anon, authenticated USING (COALESCE(active,false) IS TRUE AND COALESCE(is_active,false) IS TRUE AND COALESCE(is_deleted,false) IS FALSE AND upper(btrim(COALESCE(status,'')::text))='ACTIVE');

      CREATE POLICY deposits_owner_select ON public.deposits FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
      CREATE POLICY deposits_admin_select ON public.deposits FOR SELECT TO authenticated USING (public.is_admin());
      CREATE POLICY "Users can view their own ledger history" ON public.ledger_entries FOR SELECT TO PUBLIC USING (user_id = (SELECT auth.uid()));
      CREATE POLICY ledger_entries_admin_select ON public.ledger_entries FOR SELECT TO authenticated USING (public.is_admin());
      CREATE POLICY "Users can view their own onchain deposits" ON public.onchain_deposits FOR SELECT TO PUBLIC USING (user_id = (SELECT auth.uid()));
      CREATE POLICY onchain_deposits_admin_select ON public.onchain_deposits FOR SELECT TO authenticated USING (public.is_admin());
      CREATE POLICY profiles_select_own ON public.profiles FOR SELECT TO authenticated USING ((SELECT auth.uid()) = id);
      CREATE POLICY profiles_select_admin ON public.profiles FOR SELECT TO authenticated USING ((SELECT public.is_admin()));
      CREATE POLICY "Users can view own wallets" ON public.user_wallets FOR SELECT TO PUBLIC USING (user_id = (SELECT auth.uid()));
      CREATE POLICY user_wallets_admin_select ON public.user_wallets FOR SELECT TO authenticated USING (public.is_admin());
      CREATE POLICY "Users can read own assets" ON public.wallet_assets FOR SELECT TO authenticated USING ((SELECT auth.uid()) = user_id);
      CREATE POLICY wallet_assets_admin_select ON public.wallet_assets FOR SELECT TO authenticated USING (public.is_admin());
      CREATE POLICY "Users can view their own wallet balances" ON public.wallet_balances FOR SELECT TO PUBLIC USING (user_id = (SELECT auth.uid()));
      CREATE POLICY wallet_balances_admin_select ON public.wallet_balances FOR SELECT TO authenticated USING (public.is_admin());
      CREATE POLICY "Users can view their wallet transactions" ON public.wallet_transactions FOR SELECT TO PUBLIC USING (user_id = (SELECT auth.uid()));
      CREATE POLICY wallet_transactions_admin_select ON public.wallet_transactions FOR SELECT TO authenticated USING (public.is_admin());
      CREATE POLICY "Users can view own wallets" ON public.wallets FOR SELECT TO authenticated USING ((SELECT auth.uid()) = user_id);
      CREATE POLICY wallets_admin_select ON public.wallets FOR SELECT TO authenticated USING (public.is_admin());
      CREATE POLICY "Users view their own withdrawals" ON public.withdrawals FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
      CREATE POLICY withdrawals_admin_select ON public.withdrawals FOR SELECT TO authenticated USING (public.is_admin());
    `);

    // Confirm >= 14 multi-policy overlaps exist (accounting for ALL & PUBLIC expansion) before migration
    const overlapSql = `
      WITH expanded AS (
        SELECT
          p.tablename,
          p.policyname,
          r.eff_role,
          c.eff_cmd
        FROM pg_policies p
        CROSS JOIN LATERAL unnest(
          CASE WHEN 'public'::name = ANY(p.roles) THEN ARRAY['anon','authenticated']::name[] ELSE p.roles END
        ) AS r(eff_role)
        CROSS JOIN LATERAL unnest(
          CASE WHEN p.cmd = 'ALL' THEN ARRAY['SELECT','INSERT','UPDATE','DELETE'] ELSE ARRAY[p.cmd] END
        ) AS c(eff_cmd)
        WHERE p.schemaname = 'public' AND p.permissive = 'PERMISSIVE'
      )
      SELECT tablename, eff_role, eff_cmd, count(DISTINCT policyname)::int AS policy_count
      FROM expanded
      WHERE eff_role IN ('anon', 'authenticated')
      GROUP BY tablename, eff_role, eff_cmd
      HAVING count(DISTINCT policyname) > 1;
    `;
    const before = await pool.query(overlapSql);
    assert.ok(before.rows.length >= 14, `Expected >=14 overlap groups before migration, got ${before.rows.length}`);

    // Apply consolidation migration twice (must be idempotent)
    const migrationSql = readFileSync('supabase/migrations/20261218110000_consolidate_permissive_select_policies.sql', 'utf8');
    await pool.query(migrationSql);
    await pool.query(migrationSql);

    // Verify 0 multiple-permissive overlaps remain!
    const after = await pool.query(overlapSql);
    assert.equal(after.rows.length, 0, `Expected 0 overlap groups after consolidation, found: ${JSON.stringify(after.rows)}`);

    // Seed synthetic data and verify functional isolation across anon, User A, User B, and Admin
    await pool.query(`
      INSERT INTO public.profiles (id) VALUES ('${USER_A}'), ('${USER_B}');
      INSERT INTO public.wallets (id, user_id) VALUES (gen_random_uuid(), '${USER_A}'), (gen_random_uuid(), '${USER_B}');
      INSERT INTO public.ledger_entries (id, user_id) VALUES (gen_random_uuid(), '${USER_A}'), (gen_random_uuid(), '${USER_B}');
      INSERT INTO public.ads (id, user_id, active, is_active, is_deleted, status) VALUES
        (gen_random_uuid(), '${USER_A}', false, false, false, 'PAUSED'),
        (gen_random_uuid(), '${USER_B}', true, true, false, 'active');
      INSERT INTO public.p2p_ads (id, user_id, active, is_active, is_deleted, status) VALUES
        (gen_random_uuid(), '${USER_A}', false, false, false, 'PAUSED'),
        (gen_random_uuid(), '${USER_B}', true, true, false, 'ACTIVE');
      INSERT INTO public.escrow_ledger (id) VALUES (gen_random_uuid());
    `);

    const client = await pool.connect();
    try {
      // User A sees own paused ad + public active ad (2), own wallet (1), own ledger (1), and 0 escrow_ledger
      await client.query(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.role', 'authenticated', true), set_config('request.jwt.claim.sub', '${USER_A}', true);`);
      assert.equal((await client.query('SELECT count(*)::int AS c FROM public.ads')).rows[0].c, 2);
      assert.equal((await client.query('SELECT count(*)::int AS c FROM public.p2p_ads')).rows[0].c, 2);
      assert.equal((await client.query('SELECT count(*)::int AS c FROM public.wallets')).rows[0].c, 1);
      assert.equal((await client.query('SELECT count(*)::int AS c FROM public.ledger_entries')).rows[0].c, 1);
      assert.equal((await client.query('SELECT count(*)::int AS c FROM public.profiles')).rows[0].c, 1);
      assert.equal((await client.query('SELECT count(*)::int AS c FROM public.escrow_ledger')).rows[0].c, 0);
      await client.query('ROLLBACK');

      // Anon sees only active ad (1) and cannot read wallets/escrow
      await client.query(`BEGIN; SET LOCAL ROLE anon; SELECT set_config('request.jwt.claim.role', 'anon', true), set_config('request.jwt.claim.sub', '', true);`);
      assert.equal((await client.query('SELECT count(*)::int AS c FROM public.ads')).rows[0].c, 1);
      assert.equal((await client.query('SELECT count(*)::int AS c FROM public.p2p_ads')).rows[0].c, 1);
      await assert.rejects(() => client.query('SELECT 1 FROM public.wallets'), /permission denied/i);
      await client.query('ROLLBACK');

      // Active Admin reads all wallets (2), ledgers (2), profiles (2), escrow_ledger (1)
      await client.query(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.role', 'authenticated', true), set_config('request.jwt.claim.sub', '${ADMIN_ID}', true);`);
      assert.equal((await client.query('SELECT count(*)::int AS c FROM public.wallets')).rows[0].c, 2);
      assert.equal((await client.query('SELECT count(*)::int AS c FROM public.ledger_entries')).rows[0].c, 2);
      assert.equal((await client.query('SELECT count(*)::int AS c FROM public.profiles')).rows[0].c, 2);
      assert.equal((await client.query('SELECT count(*)::int AS c FROM public.escrow_ledger')).rows[0].c, 1);
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  } finally {
    if (pool) await pool.end().catch(() => {});
    if (proc && !proc.killed) {
      proc.kill('SIGTERM');
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
      }
    }
    rmSync(dataDir, { recursive: true, force: true });
  }
});
