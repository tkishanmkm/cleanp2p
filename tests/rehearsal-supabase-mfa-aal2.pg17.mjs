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

test('disposable PG17 Supabase MFA AAL2 rehearsal: AS RESTRICTIVE RLS & RPC guards block AAL1 mutations and cross-user probing', { skip: SKIP_REASON }, async () => {
  const clusterDir = mkdtempSync(join(tmpdir(), 'wayones-mfa-aal2-pg17-'));
  const port = 59500 + (process.pid % 400);
  const host = '127.0.0.1';
  let pgProc = null;
  let startupError = '';
  const pool = new pg.Pool({ host, port, user: 'postgres', database: 'postgres' });

  const userMfaEnrolled = '11111111-1111-4111-8111-111111111111';
  const userNoMfa = '22222222-2222-4222-8222-222222222222';

  try {
    execFileSync(pg17Binary("initdb"), ['-D', clusterDir, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--locale=C'], { stdio: 'ignore' });
    pgProc = spawn(pg17Binary("postgres"), ['-D', clusterDir, '-p', String(port), '-h', host, ...(process.platform === 'win32' ? [] : ['-k', clusterDir])], { stdio: ['ignore', 'ignore', 'pipe'] });
    pgProc.stderr?.setEncoding('utf8');
    pgProc.stderr?.on('data', (chunk) => { startupError += chunk; });

    let ready = false;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (pgProc.exitCode !== null) break;
      try {
        execFileSync(pg17Binary("pg_isready"), ['-h', host, '-p', String(port), '-U', 'postgres'], { stdio: 'ignore' });
        ready = true;
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
    assert.ok(ready, 'Disposable PG17 did not start: ' + startupError);

    // Bootstrap minimal Supabase auth + protected financial tables
    await pool.query([
      'CREATE ROLE anon NOLOGIN;',
      'CREATE ROLE authenticated NOLOGIN;',
      'CREATE ROLE service_role NOLOGIN;',
      'GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;',
      'CREATE SCHEMA auth;',
      'GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;',
      "CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $fn$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $fn$;",
      "CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $fn$ SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), current_user::text) $fn$;",
      "CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $fn$ SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $fn$;",
      "CREATE TABLE auth.mfa_factors (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, factor_type text NOT NULL, status text NOT NULL, created_at timestamptz DEFAULT now());",
      "CREATE TABLE public.withdrawal_requests (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, amount numeric NOT NULL);",
      "CREATE TABLE public.internal_transfers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sender_id uuid NOT NULL, amount numeric NOT NULL);",
      "CREATE TABLE public.trades (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), seller_id uuid NOT NULL, buyer_id uuid NOT NULL, status text NOT NULL);",
      'ALTER TABLE public.withdrawal_requests ENABLE ROW LEVEL SECURITY;',
      'ALTER TABLE public.internal_transfers ENABLE ROW LEVEL SECURITY;',
      'ALTER TABLE public.trades ENABLE ROW LEVEL SECURITY;',
      "CREATE POLICY wd_owner ON public.withdrawal_requests FOR ALL TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());",
      "CREATE POLICY tx_owner ON public.internal_transfers FOR ALL TO authenticated USING (sender_id = auth.uid()) WITH CHECK (sender_id = auth.uid());",
      "CREATE POLICY tr_owner ON public.trades FOR ALL TO authenticated USING (seller_id = auth.uid() OR buyer_id = auth.uid()) WITH CHECK (seller_id = auth.uid() OR buyer_id = auth.uid());",
      'GRANT SELECT, INSERT, UPDATE, DELETE ON public.withdrawal_requests, public.internal_transfers, public.trades TO authenticated, service_role;',
      "INSERT INTO auth.mfa_factors (user_id, factor_type, status) VALUES ('11111111-1111-4111-8111-111111111111', 'totp', 'verified'), ('22222222-2222-4222-8222-222222222222', 'totp', 'unverified');",
    ].join('\n'));

    const sql = readFileSync('supabase/migrations/20261218120000_supabase_mfa_aal2_rls_and_rpc_guards.sql', 'utf8');
    // Apply twice to verify idempotency
    await pool.query(sql);
    await pool.query(sql);

    const helperRlsSql = readFileSync(
      'supabase/migrations/20261219211000_use_aal2_session_helper_in_rls.sql',
      'utf8',
    );
    await pool.query(helperRlsSql);
    await pool.query(helperRlsSql);
    const helperPolicies = await pool.query(
      "SELECT tablename, policyname, COALESCE(qual, '') || ' ' || COALESCE(with_check, '') AS expression FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('withdrawal_requests', 'internal_transfers', 'trades') AND policyname LIKE 'Enforce AAL2 when TOTP enrolled (%)' ORDER BY tablename, policyname",
    );
    assert.equal(helperPolicies.rows.length, 9, 'three helper-backed mutation policies per financial table');
    for (const policy of helperPolicies.rows) {
      assert.match(policy.expression, /assert_current_session_aal2\(false\)/, policy.tablename + '/' + policy.policyname);
      assert.doesNotMatch(policy.expression, /user_has_verified_supabase_totp/, policy.tablename + '/' + policy.policyname);
    }

    const searchPathHardeningSql = readFileSync('supabase/migrations/20261220074816_harden_mfa_security_definer_search_path.sql', 'utf8');
    await pool.query(searchPathHardeningSql);
    await pool.query(searchPathHardeningSql);
    const hardenedSearchPaths = await pool.query(
      "SELECT proname, proconfig FROM pg_proc JOIN pg_namespace ON pg_namespace.oid = pronamespace WHERE nspname = 'public' AND proname IN ('assert_current_session_aal2', 'user_has_verified_supabase_totp') ORDER BY proname",
    );
    assert.equal(hardenedSearchPaths.rows.length, 2);
    for (const fn of hardenedSearchPaths.rows) {
      assert.deepEqual(fn.proconfig, ['search_path=""'], fn.proname + ': empty SECURITY DEFINER search_path');
    }

    const client = await pool.connect();
    try {
      // 1. User without a verified factor can insert on AAL1 (not locked out prior to opt-in)
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE authenticated');
      await client.query(`SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claim.role', 'authenticated', true), set_config('request.jwt.claims', '{"aal":"aal1"}', true)`, [userNoMfa]);
      await client.query('INSERT INTO public.withdrawal_requests (user_id, amount) VALUES ($1, 10)', [userNoMfa]);
      // Strict require_enrollment=true RPC still blocks them
      await assert.rejects(
        () => client.query('SELECT public.assert_current_session_aal2(true)'),
        /MFA_ENROLLMENT_REQUIRED/,
      );
      await client.query('ROLLBACK');

      // 2. Enrolled verified TOTP user at AAL1 is blocked by AS RESTRICTIVE RLS & RPC guard
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE authenticated');
      await client.query(`SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claim.role', 'authenticated', true), set_config('request.jwt.claims', '{"aal":"aal1"}', true)`, [userMfaEnrolled]);
      await client.query('SAVEPOINT sp_wd');
      await assert.rejects(
        () => client.query('INSERT INTO public.withdrawal_requests (user_id, amount) VALUES ($1, 50)', [userMfaEnrolled]),
        /row-level security policy|MFA_AAL2_REQUIRED/i,
      );
      await client.query('ROLLBACK TO SAVEPOINT sp_wd');
      await client.query('SAVEPOINT sp_tx');
      await assert.rejects(
        () => client.query('INSERT INTO public.internal_transfers (sender_id, amount) VALUES ($1, 50)', [userMfaEnrolled]),
        /row-level security policy|MFA_AAL2_REQUIRED/i,
      );
      await client.query('ROLLBACK TO SAVEPOINT sp_tx');
      await client.query('SAVEPOINT sp_rpc');
      await assert.rejects(
        () => client.query('SELECT public.assert_current_session_aal2(false)'),
        /MFA_AAL2_REQUIRED/,
      );
      await client.query('ROLLBACK TO SAVEPOINT sp_rpc');
      // Cross-user factor probing denied
      await assert.rejects(
        () => client.query('SELECT public.user_has_verified_supabase_totp($1)', [userNoMfa]),
        /FORBIDDEN_MFA_STATUS_QUERY/,
      );
      await client.query('ROLLBACK');

      // 3. Same enrolled user at AAL2 passes AS RESTRICTIVE RLS & assert_current_session_aal2(true)
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE authenticated');
      await client.query(`SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claim.role', 'authenticated', true), set_config('request.jwt.claims', '{"aal":"aal2"}', true)`, [userMfaEnrolled]);
      await client.query('INSERT INTO public.withdrawal_requests (user_id, amount) VALUES ($1, 50)', [userMfaEnrolled]);
      const rpcOk = await client.query('SELECT public.assert_current_session_aal2(true) AS ok');
      assert.equal(rpcOk.rows[0].ok, true);
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  } finally {
    await pool.end().catch(() => undefined);
    if (pgProc && pgProc.exitCode === null) {
      try { execFileSync(pg17Binary("pg_ctl"), ['-D', clusterDir, 'stop', '-m', 'immediate'], { stdio: 'ignore' }); } catch { pgProc.kill('SIGKILL'); }
    }
    try { rmSync(clusterDir, { recursive: true, force: true }); } catch {}
  }
});
