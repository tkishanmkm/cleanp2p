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
    return groups.split(/\r?\n/).some(line => /S-1-5-32-544/i.test(line) && !/deny only/i.test(line) && /Enabled group/i.test(line));
  } catch { return false; }
})();
const SKIP_REASON = !HAS_PG17 ? 'PostgreSQL 17 local binaries are unavailable.' : IS_ADMINISTRATOR ? 'Run under a standard non-admin Windows identity.' : false;
const MIGRATION = 'supabase/migrations/20261220300000_harden_withdrawal_network_controls_and_jwt.sql';

test('disposable PostgreSQL 17: withdrawal request, approval and queue claim enforce per-network flags and JWT-only service role', { skip: SKIP_REASON }, async () => {
  const clusterDir = mkdtempSync(join(tmpdir(), 'wayones-withdrawal-network-pg17-'));
  const port = 59600 + (process.pid % 80);
  const host = '127.0.0.1';
  let pgProc = null;
  let startupError = '';
  const pool = new pg.Pool({ host, port, user: 'postgres', database: 'postgres', max: 1 });
  let client = null;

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
    client = await pool.connect();

    await client.query([
      'CREATE ROLE anon NOLOGIN',
      'CREATE ROLE authenticated NOLOGIN',
      'CREATE ROLE service_role NOLOGIN',
      'CREATE SCHEMA auth',
      "CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.role',true),'') $$",
      'CREATE TABLE public.platform_settings (id integer PRIMARY KEY, global_kill_switch_active boolean, withdrawals_enabled boolean, utxo_withdrawals_enabled boolean)',
      'CREATE TABLE public.system_settings (key text PRIMARY KEY, value jsonb NOT NULL)',
      'CREATE TABLE public.asset_networks (asset_code text NOT NULL, network_code text NOT NULL, is_enabled boolean NOT NULL, is_withdrawal_enabled boolean NOT NULL)',
      'CREATE UNIQUE INDEX asset_networks_asset_code_network_code_key ON public.asset_networks(asset_code,network_code)',
      'CREATE TABLE public.onchain_withdrawals (id uuid PRIMARY KEY, status text NOT NULL, network text NOT NULL, asset_symbol text NOT NULL, created_at timestamptz NOT NULL DEFAULT now())',
      'CREATE TABLE public.support_admin_grants (user_id uuid NOT NULL, is_enabled boolean NOT NULL)',
      "CREATE FUNCTION public.is_active_full_admin_actor(uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$ SELECT true $$",
      "CREATE FUNCTION public.acquire_support_admin_actor_lock(uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ BEGIN RETURN; END $$",
      "CREATE OR REPLACE FUNCTION public.request_withdrawal(p_user_id uuid, p_network text, p_to_address text, p_amount numeric, p_fee numeric, p_asset text DEFAULT 'USDT'::text, p_usd_equivalent numeric DEFAULT NULL::numeric) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE v_network text; v_asset text; BEGIN IF auth.role() IS DISTINCT FROM 'service_role' AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Service role required' USING ERRCODE='42501'; END IF; v_network := upper(pg_catalog.btrim(p_network)); v_asset := upper(pg_catalog.btrim(p_asset)); v_network := CASE v_network\n    WHEN 'TRON' THEN 'TRC20'\n    WHEN 'ETH' THEN 'ERC20'\n    WHEN 'ETHEREUM' THEN 'ERC20'\n    WHEN 'BSC' THEN 'BEP20'\n    WHEN 'BINANCE' THEN 'BEP20'\n    ELSE v_network\n  END; RETURN pg_catalog.jsonb_build_object('success',true,'asset',v_asset,'network',v_network); END $$",
      "CREATE OR REPLACE FUNCTION public.request_withdrawal_idempotent(p_user_id uuid, p_network text, p_to_address text, p_amount numeric, p_fee numeric, p_asset text DEFAULT 'USDT'::text, p_usd_equivalent numeric DEFAULT NULL::numeric, p_idempotency_key text DEFAULT NULL::text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ BEGIN IF auth.role() IS DISTINCT FROM 'service_role' AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Service role required' USING ERRCODE='42501'; END IF; RETURN public.request_withdrawal(p_user_id,p_network,p_to_address,p_amount,p_fee,p_asset,p_usd_equivalent); END $$",
      "CREATE OR REPLACE FUNCTION public.claim_pending_withdrawals(p_limit integer DEFAULT 10, p_worker_id text DEFAULT NULL::text) RETURNS SETOF public.onchain_withdrawals LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE v_limit integer := least(10,greatest(1,coalesce(p_limit,1))); BEGIN IF auth.role() IS DISTINCT FROM 'service_role' AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Service role required' USING ERRCODE='42501'; END IF; RETURN QUERY\n  WITH candidates AS (\n    SELECT w.id\n    FROM public.onchain_withdrawals w\n    WHERE w.status='PENDING'\n      AND ((w.network='TRC20' AND w.asset_symbol='USDT') OR (w.network='BTC' AND w.asset_symbol='BTC'))\n    ORDER BY w.created_at ASC, w.id ASC\n    LIMIT v_limit\n    FOR UPDATE SKIP LOCKED\n  ) SELECT w.* FROM public.onchain_withdrawals w JOIN candidates c ON c.id=w.id ORDER BY w.created_at ASC, w.id ASC; END $$",
      "CREATE OR REPLACE FUNCTION public.approve_withdrawal(p_withdrawal_id uuid, p_admin_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE v_onchain public.onchain_withdrawals%ROWTYPE; BEGIN IF auth.role() IS DISTINCT FROM 'service_role' AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Service role required' USING ERRCODE='42501'; END IF; PERFORM public.acquire_support_admin_actor_lock(p_admin_id); IF NOT public.is_active_full_admin_actor(p_admin_id) OR EXISTS (SELECT 1 FROM public.support_admin_grants g WHERE g.user_id=p_admin_id AND g.is_enabled IS TRUE) THEN RAISE EXCEPTION 'Full admin required' USING ERRCODE='42501'; END IF; SELECT * INTO v_onchain FROM public.onchain_withdrawals WHERE id=p_withdrawal_id FOR UPDATE;\n  -- WAYONES_WITHDRAWAL_ADMIN_PAIR_IDENTITY_TOTALS_V1\n  RETURN pg_catalog.jsonb_build_object('success',true,'withdrawal_id',p_withdrawal_id); END $$",
      'REVOKE ALL ON FUNCTION public.request_withdrawal(uuid,text,text,numeric,numeric,text,numeric) FROM PUBLIC, anon, authenticated',
      'REVOKE ALL ON FUNCTION public.request_withdrawal_idempotent(uuid,text,text,numeric,numeric,text,numeric,text) FROM PUBLIC, anon, authenticated',
      'REVOKE ALL ON FUNCTION public.claim_pending_withdrawals(integer,text) FROM PUBLIC, anon, authenticated',
      'REVOKE ALL ON FUNCTION public.approve_withdrawal(uuid,uuid) FROM PUBLIC, anon, authenticated',
      'GRANT EXECUTE ON FUNCTION public.request_withdrawal(uuid,text,text,numeric,numeric,text,numeric) TO service_role',
      'GRANT EXECUTE ON FUNCTION public.request_withdrawal_idempotent(uuid,text,text,numeric,numeric,text,numeric,text) TO service_role',
      'GRANT EXECUTE ON FUNCTION public.claim_pending_withdrawals(integer,text) TO service_role',
      'GRANT EXECUTE ON FUNCTION public.approve_withdrawal(uuid,uuid) TO service_role',
      "INSERT INTO public.platform_settings VALUES (1,false,true,false)",
      "INSERT INTO public.system_settings VALUES ('prevent_withdrawals','false'::jsonb),('emergency_mode','false'::jsonb)",
      "INSERT INTO public.asset_networks VALUES ('USDT','TRC20',true,true),('BTC','BTC',true,false),('USDT','BEP20',true,false)",
      "INSERT INTO public.onchain_withdrawals(id,status,network,asset_symbol) VALUES ('00000000-0000-4000-8000-000000000001','PENDING','TRC20','USDT'),('00000000-0000-4000-8000-000000000002','PENDING','BTC','BTC'),('00000000-0000-4000-8000-000000000003','PENDING','BEP20','USDT')",
    ].join(';\n') + ';');

    await client.query(readFileSync(MIGRATION, 'utf8'));

    const guardCheck = await client.query(
      "SELECT count(*)::integer AS total, (count(*) FILTER (WHERE position('IF auth.role() IS DISTINCT FROM ''service_role'' THEN' in pg_get_functiondef(to_regprocedure(signature)))>0))::integer AS hardened, (count(*) FILTER (WHERE position('current_setting(''role'', true)' in pg_get_functiondef(to_regprocedure(signature)))>0))::integer AS legacy FROM unnest($1::text[]) signature",
      [[
        'public.request_withdrawal(uuid,text,text,numeric,numeric,text,numeric)',
        'public.request_withdrawal_idempotent(uuid,text,text,numeric,numeric,text,numeric,text)',
        'public.claim_pending_withdrawals(integer,text)',
        'public.approve_withdrawal(uuid,uuid)',
      ]],
    );
    assert.deepEqual(guardCheck.rows[0], { total: 4, hardened: 4, legacy: 0 });

    await client.query('SET ROLE service_role');
    await client.query("SELECT set_config('request.jwt.claim.role','',false)");
    await assert.rejects(
      client.query("SELECT public.request_withdrawal(gen_random_uuid(),'TRON','T-destination',1,0,'USDT',10)"),
      error => error.code === '42501',
    );

    await client.query("SELECT set_config('request.jwt.claim.role','service_role',false)");
    await assert.rejects(
      client.query("SELECT public.request_withdrawal(gen_random_uuid(),'BTC','bc1-destination',1,0,'BTC',10)"),
      error => error.code === 'P0001',
    );
    const allowedRequest = await client.query("SELECT public.request_withdrawal(gen_random_uuid(),'TRON','T-destination',1,0,'USDT',10) AS result");
    assert.equal(allowedRequest.rows[0].result.success, true);
    assert.equal(allowedRequest.rows[0].result.network, 'TRC20');

    await assert.rejects(
      client.query("SELECT public.request_withdrawal_idempotent(gen_random_uuid(),'BEP20','0x-destination',1,0,'USDT',10,'idem-disabled')"),
      error => error.code === 'P0001',
    );
    const allowedIdempotent = await client.query("SELECT public.request_withdrawal_idempotent(gen_random_uuid(),'TRON','T-destination',1,0,'USDT',10,'idem-enabled') AS result");
    assert.equal(allowedIdempotent.rows[0].result.success, true);

    const claimed = await client.query("SELECT id,network,asset_symbol FROM public.claim_pending_withdrawals(10,'worker-test') ORDER BY network");
    assert.deepEqual(claimed.rows, [{ id: '00000000-0000-4000-8000-000000000001', network: 'TRC20', asset_symbol: 'USDT' }]);

    await assert.rejects(
      client.query("SELECT public.approve_withdrawal('00000000-0000-4000-8000-000000000003',gen_random_uuid())"),
      error => error.code === 'P0001',
    );
    // Network-registry administration is not a service_role table grant.
    // Simulate the trusted operator separately, then resume worker authority.
    await client.query('RESET ROLE');
    await client.query("UPDATE public.asset_networks SET is_withdrawal_enabled=true WHERE asset_code='USDT' AND network_code='BEP20'");
    await client.query('SET ROLE service_role');
    const approved = await client.query("SELECT public.approve_withdrawal('00000000-0000-4000-8000-000000000003',gen_random_uuid()) AS result");
    assert.equal(approved.rows[0].result.success, true);

    // Migrations are DBA-owned; the service_role worker must not need direct
    // registry privileges or access to information_schema metadata.
    await client.query('RESET ROLE');
    // Migration ownership/preflight checks require the database owner, not service_role.
    await client.query('RESET ROLE');
    await client.query(readFileSync(MIGRATION, 'utf8'));
    console.log('PASS: request/approval/queue enforce per-network controls, all four RPCs require JWT-only service role, and migration rerun is idempotent.');
  } finally {
    client?.release();
    await pool.end().catch(() => {});
    if (pgProc && !pgProc.killed) {
      pgProc.kill('SIGTERM');
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    rmSync(clusterDir, { recursive: true, force: true });
  }
});
