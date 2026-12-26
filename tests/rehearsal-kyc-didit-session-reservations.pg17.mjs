import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

function findBinary(name) {
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const directories = [
    process.env.PG17_BIN_DIR,
    process.platform === 'win32' ? 'C:\\Program Files\\PostgreSQL\\17\\bin' : '/usr/lib/postgresql/17/bin',
  ].filter(Boolean);
  for (const directory of directories) {
    const candidate = join(directory, name + suffix);
    if (existsSync(candidate)) return candidate;
  }
  try {
    const locator = process.platform === 'win32' ? 'where.exe' : 'which';
    return execFileSync(locator, [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .split(/\r?\n/).map((item) => item.trim()).find(Boolean) ?? null;
  } catch {
    return null;
  }
}

const INITDB = findBinary('initdb');
const PG_ISREADY = findBinary('pg_isready');
const POSTGRES = findBinary('postgres');
const IS_ADMINISTRATOR = process.platform === 'win32' && (() => {
  try {
    const groups = execFileSync('whoami.exe', ['/groups', '/fo', 'csv'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
    });
    return groups.split(/\r?\n/).some((line) =>
      /S-1-5-32-544/i.test(line) && !/deny only/i.test(line) && /Enabled group/i.test(line));
  } catch {
    return false;
  }
})();
const SKIP_REASON = !INITDB || !PG_ISREADY || !POSTGRES
  ? 'PostgreSQL 17 server binaries are unavailable; install PostgreSQL 17 or set PG17_BIN_DIR.'
  : IS_ADMINISTRATOR
    ? 'Run the PostgreSQL rehearsal under a standard non-admin Windows identity.'
    : false;

const USERS = {
  first: '11111111-1111-4111-8111-111111111111',
  capped: '22222222-2222-4222-8222-222222222222',
  stale: '33333333-3333-4333-8333-333333333333',
  concurrent: '44444444-4444-4444-8444-444444444444',
};

test('disposable PostgreSQL 17 Didit reservation: serialization, lease fencing, finalization, release and privileges', {
  skip: SKIP_REASON,
  timeout: 120_000,
}, async () => {
  const clusterDir = mkdtempSync(join(tmpdir(), 'wayones-didit-reservation-pg17-'));
  const port = 59600 + (process.pid % 300);
  const host = '127.0.0.1';
  let pgProc = null;
  const pool = new pg.Pool({ host, port, user: 'postgres', database: 'postgres', max: 6 });
  const migration = readFileSync(
    join(process.cwd(), 'supabase/migrations/20261221121515_kyc_didit_session_creation_reservations.sql'),
    'utf8',
  );

  async function withRole(role, fn) {
    const client = await pool.connect();
    try {
      if (!['service_role', 'anon'].includes(role)) throw new Error('Unsupported rehearsal role');
      await client.query('BEGIN');
      await client.query(`SET LOCAL ROLE ${role}`);
      await client.query("SELECT set_config('request.jwt.claim.role', $1, true)", [role]);
      const value = await fn(client);
      await client.query('COMMIT');
      return value;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async function reserve(userId) {
    return withRole('service_role', async (client) => {
      const result = await client.query(
        'SELECT public.reserve_didit_kyc_session_initiation($1::uuid, $1::uuid) AS result',
        [userId],
      );
      return result.rows[0].result;
    });
  }

  async function finalize(userId, reservation, sessionId, token) {
    return withRole('service_role', async (client) => {
      const result = await client.query(
        'SELECT public.finalize_didit_kyc_session_initiation($1::uuid,$2::uuid,$3::uuid,$3::uuid,$4::text) AS result',
        [reservation.reservation_id, token ?? reservation.lease_token, userId, sessionId],
      );
      return result.rows[0].result;
    });
  }

  async function finish(reservation, failureCode) {
    return withRole('service_role', async (client) => {
      const result = await client.query(
        'SELECT public.finish_didit_kyc_session_initiation($1::uuid,$2::uuid,$3::text) AS result',
        [reservation.reservation_id, reservation.lease_token, failureCode ?? 'PROVIDER_REQUEST_FAILED'],
      );
      return result.rows[0].result;
    });
  }

  try {
    execFileSync(INITDB, ['-D', clusterDir, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--locale=C'], { stdio: 'ignore' });
    let startupError = '';
    pgProc = spawn(POSTGRES, [
      '-D', clusterDir, '-p', String(port), '-h', host,
      ...(process.platform === 'win32' ? [] : ['-k', clusterDir]),
    ], {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    });
    pgProc.stderr?.setEncoding('utf8');
    pgProc.stderr?.on('data', (chunk) => { startupError += chunk; });

    let ready = false;
    for (let attempt = 0; attempt < 80; attempt += 1) {
      if (pgProc.exitCode !== null) break;
      try {
        execFileSync(PG_ISREADY, ['-h', host, '-p', String(port)], { stdio: 'ignore' });
        ready = true;
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
    }
    assert.equal(ready, true, `disposable PostgreSQL 17 must start${startupError ? `: ${startupError}` : ''}`);

    const bootstrap = [
      'CREATE ROLE anon NOLOGIN;',
      'CREATE ROLE authenticated NOLOGIN;',
      'CREATE ROLE service_role NOLOGIN BYPASSRLS;',
      'CREATE SCHEMA auth;',
      'CREATE TABLE auth.users (id uuid PRIMARY KEY);',
      "CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), current_user) $$;",
      'CREATE TABLE public.profiles (',
      ' id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,',
      " kyc_status text NOT NULL DEFAULT 'not_started',",
      ' is_banned boolean NOT NULL DEFAULT false, is_suspended boolean NOT NULL DEFAULT false,',
      " is_on_hold boolean NOT NULL DEFAULT false, status text NOT NULL DEFAULT 'active',",
      ' kyc_retry_count integer NOT NULL DEFAULT 0, kyc_attempts integer NOT NULL DEFAULT 0,',
      ' kyc_last_attempt_at timestamptz, kyc_submitted_at timestamptz,',
      ' is_verified boolean NOT NULL DEFAULT false, id_verified boolean NOT NULL DEFAULT false,',
      ' is_kyc_locked boolean NOT NULL DEFAULT false);',
      'CREATE TABLE public.kyc_verifications (',
      ' id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES auth.users(id),',
      ' session_id text NOT NULL UNIQUE, status text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());',
      'CREATE OR REPLACE FUNCTION public.is_active_admin_identity(p_user_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;',
      "CREATE OR REPLACE FUNCTION public.check_kyc_review_timeout(p_user_id uuid) RETURNS text LANGUAGE sql AS $$ SELECT 'no_change'::text $$;",
      'CREATE OR REPLACE FUNCTION public.initiate_didit_kyc_secure(p_user_id uuid,p_session_id text,p_actor_id uuid)',
      'RETURNS jsonb LANGUAGE plpgsql AS $fn$ DECLARE v_attempts integer; BEGIN',
      " IF COALESCE(auth.role(), '') <> 'service_role' THEN RAISE EXCEPTION 'service role required' USING ERRCODE = '42501'; END IF;",
      " IF p_user_id IS NULL OR p_actor_id IS NULL OR p_session_id IS NULL THEN RETURN jsonb_build_object('success',false,'error','actor_required'); END IF;",
      " IF p_actor_id <> p_user_id AND NOT public.is_active_admin_identity(p_actor_id) THEN RETURN jsonb_build_object('success',false,'error','actor_not_authorized'); END IF;",
      ' SELECT kyc_attempts INTO v_attempts FROM public.profiles WHERE id=p_user_id FOR UPDATE;',
      " IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','user_not_found'); END IF;",
      " IF v_attempts >= 3 THEN RETURN jsonb_build_object('success',false,'error','max_attempts_exceeded'); END IF;",
      " INSERT INTO public.kyc_verifications(user_id,session_id,status) VALUES(p_user_id,p_session_id,'PENDING_REVIEW');",
      " UPDATE public.profiles SET kyc_status='in_review',kyc_attempts=kyc_attempts+1,kyc_last_attempt_at=clock_timestamp() WHERE id=p_user_id;",
      " RETURN jsonb_build_object('success',true,'session_id',p_session_id); END $fn$;",
    ].join('\n');
    await pool.query(bootstrap);
    await pool.query('INSERT INTO auth.users(id) VALUES ($1),($2),($3),($4)', Object.values(USERS));
    await pool.query(
      'INSERT INTO public.profiles(id,kyc_attempts) VALUES ($1,0),($2,3),($3,0),($4,0)',
      Object.values(USERS),
    );
    await pool.query(migration);

    const first = await reserve(USERS.first);
    assert.equal(first.success, true);
    assert.match(first.reservation_id, /^[0-9a-f-]{36}$/i);
    assert.match(first.lease_token, /^[0-9a-f-]{36}$/i);
    const concurrentStart = await reserve(USERS.first);
    assert.equal(concurrentStart.success, false);
    assert.equal(concurrentStart.error, 'initiation_in_progress');

    const wrongToken = '99999999-9999-4999-8999-999999999999';
    const fenced = await finalize(USERS.first, first, 'didit-wrong-token-session', wrongToken);
    assert.equal(fenced.success, false);
    assert.equal(fenced.error, 'initiation_reservation_expired');
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.kyc_verifications')).rows[0].n, 0);

    const registered = await finalize(USERS.first, first, 'didit-session-user-1');
    assert.equal(registered.success, true);
    assert.equal(registered.session_id, 'didit-session-user-1');
    assert.equal((await pool.query('SELECT status FROM public.kyc_session_initiation_reservations WHERE id=$1', [first.reservation_id])).rows[0].status, 'COMPLETED');
    assert.equal((await pool.query('SELECT kyc_status FROM public.profiles WHERE id=$1', [USERS.first])).rows[0].kyc_status, 'in_review');
    assert.equal((await pool.query('SELECT kyc_attempts FROM public.profiles WHERE id=$1', [USERS.first])).rows[0].kyc_attempts, 1);
    assert.equal((await reserve(USERS.first)).error, 'already_in_review');

    const capped = await reserve(USERS.capped);
    assert.equal(capped.success, false);
    assert.equal(capped.error, 'max_attempts_exceeded');

    const failing = await reserve(USERS.stale);
    assert.equal(failing.success, true);
    assert.equal(await finish(failing), true);
    assert.equal(await finish(failing), false);
    const failedRow = await pool.query('SELECT status,failure_code FROM public.kyc_session_initiation_reservations WHERE id=$1', [failing.reservation_id]);
    assert.equal(failedRow.rows[0].status, 'FAILED');
    assert.equal(failedRow.rows[0].failure_code, 'PROVIDER_REQUEST_FAILED');

    const stale = await reserve(USERS.stale);
    assert.equal(stale.success, true);
    await pool.query(
      "UPDATE public.kyc_session_initiation_reservations SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
      [stale.reservation_id],
    );
    const replacement = await reserve(USERS.stale);
    assert.equal(replacement.success, true);
    assert.notEqual(replacement.lease_token, stale.lease_token);
    assert.equal((await finalize(USERS.stale, stale, 'didit-stale-session')).error, 'initiation_reservation_expired');
    assert.equal((await finalize(USERS.stale, replacement, 'didit-current-session')).success, true);

    const concurrent = await Promise.all([reserve(USERS.concurrent), reserve(USERS.concurrent)]);
    assert.equal(concurrent.filter((row) => row.success === true).length, 1);
    assert.equal(concurrent.filter((row) => row.error === 'initiation_in_progress').length, 1);

    const security = await pool.query([
      "SELECT c.relrowsecurity AS rls, c.relforcerowsecurity AS force_rls,",
      "has_table_privilege('anon','public.kyc_session_initiation_reservations','SELECT') AS anon_select,",
      "has_table_privilege('authenticated','public.kyc_session_initiation_reservations','SELECT') AS authenticated_select,",
      "has_table_privilege('service_role','public.kyc_session_initiation_reservations','SELECT') AS service_select,",
      "has_function_privilege('anon','public.reserve_didit_kyc_session_initiation(uuid,uuid)','EXECUTE') AS anon_exec,",
      "has_function_privilege('service_role','public.reserve_didit_kyc_session_initiation(uuid,uuid)','EXECUTE') AS service_exec",
      "FROM pg_class c WHERE c.oid='public.kyc_session_initiation_reservations'::regclass",
    ].join('\n'));
    assert.deepEqual(security.rows[0], {
      rls: true, force_rls: true, anon_select: false, authenticated_select: false,
      service_select: false, anon_exec: false, service_exec: true,
    });
    await assert.rejects(
      withRole('anon', (client) => client.query(
        'SELECT public.reserve_didit_kyc_session_initiation($1::uuid,$1::uuid)',
        [USERS.first],
      )),
      /permission denied/i,
    );
  } finally {
    await pool.end().catch(() => undefined);
    if (pgProc && pgProc.exitCode === null && pgProc.signalCode === null) {
      const exitPromise = new Promise((resolve) => pgProc.once('exit', resolve));
      pgProc.kill();
      await Promise.race([exitPromise, new Promise((resolve) => setTimeout(resolve, 5_000))]);
      if (pgProc.exitCode === null && pgProc.signalCode === null) {
        const forcedExitPromise = new Promise((resolve) => pgProc.once('exit', resolve));
        pgProc.kill('SIGKILL');
        await Promise.race([forcedExitPromise, new Promise((resolve) => setTimeout(resolve, 1_000))]);
      }
    }
    rmSync(clusterDir, { recursive: true, force: true });
  }
});
