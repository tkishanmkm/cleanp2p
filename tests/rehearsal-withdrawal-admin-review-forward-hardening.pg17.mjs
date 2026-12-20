import { PG17_BIN_DIR, pg17Binary } from "./pg17-runtime.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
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
    ? 'Run this disposable PostgreSQL rehearsal under a standard non-admin Windows identity.'
    : false;

const MIGRATION = 'supabase/migrations/20261215073413_harden_withdrawal_admin_review_paired_identity_totals.sql';

test('disposable PostgreSQL 17 rehearsal: withdrawal approval and rejection paired identity guard', { skip: SKIP_REASON }, async () => {
  const clusterDir = mkdtempSync(join(tmpdir(), 'wayones-withdraw-review-pg17-'));
  const port = 58000 + (process.pid % 600);
  const host = '127.0.0.1';
  let pgProc = null;
  let startupError = '';
  const pool = new pg.Pool({ host, port, user: 'postgres', database: 'postgres' });
  const withdrawalId = randomUUID();
  const userId = randomUUID();
  const adminId = randomUUID();
  const goodAddress = '0x1111111111111111111111111111111111111111';
  const badAddress = '0x2222222222222222222222222222222222222222';

  async function resetRows(options = {}) {
    await pool.query('DELETE FROM public.withdrawals; DELETE FROM public.onchain_withdrawals;');
    const legacyAddress = options.legacyAddress ?? goodAddress;
    const metadataFee = options.metadataFee ?? '2';
    const metadataTotal = options.metadataTotal ?? '102';
    const onchainTx = options.onchainTx ?? null;
    const legacyTx = options.legacyTx ?? null;
    const legacyTxid = options.legacyTxid ?? null;

    const legacyInsert = [
      'INSERT INTO public.withdrawals',
      '(id,user_id,status,amount,fee,network_fee,total_deducted,destination_address,to_address,',
      'asset_symbol,asset_code,token_symbol,asset,network_code,network,chain,tx_hash,txid)',
      "VALUES ($1,$2,'QUEUED',100,99,2,102,$3::text,$3::varchar,'USDT','USDT','USDT','USDT','BEP20','BEP20','BEP20',$4,$5)"
    ].join(' ');
    await pool.query(legacyInsert, [withdrawalId, userId, legacyAddress, legacyTx, legacyTxid]);

    const onchainInsert = [
      'INSERT INTO public.onchain_withdrawals',
      '(id,user_id,status,amount,fee,asset_symbol,network,to_address,metadata,tx_hash)',
      "VALUES ($1,$2,'QUEUED',100,2,'USDT','BEP20',$3,jsonb_build_object('fee',$4::numeric,'total_deducted',$5::numeric),$6)"
    ].join(' ');
    await pool.query(onchainInsert, [withdrawalId, userId, goodAddress, metadataFee, metadataTotal, onchainTx]);
  }

  async function expectPairMismatch(sql, args = []) {
    await assert.rejects(
      pool.query(sql, args),
      error => error.code === 'P0001' && error.detail === 'WITHDRAWAL_ADMIN_PAIR_MISMATCH'
    );
  }

  try {
    execFileSync(pg17Binary("initdb"), [
      '-D', clusterDir, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--locale=C'
    ], { stdio: 'ignore' });
    pgProc = spawn(pg17Binary("postgres"), [
      '-D', clusterDir, '-p', String(port), '-h', host, ...(process.platform === 'win32' ? [] : ['-k', clusterDir])
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    pgProc.stderr?.setEncoding('utf8');
    pgProc.stderr?.on('data', chunk => { startupError += chunk; });

    let ready = false;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (pgProc.exitCode !== null) break;
      try {
        execFileSync(pg17Binary("pg_isready"), [
          '-h', host, '-p', String(port), '-U', 'postgres'
        ], { stdio: 'ignore' });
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
      'GRANT USAGE ON SCHEMA public TO service_role;'
    ].join('\n'));

    await pool.query([
      'CREATE TABLE public.withdrawals(',
      'id uuid PRIMARY KEY,user_id uuid NOT NULL,status text NOT NULL,amount numeric NOT NULL,',
      'fee numeric,network_fee numeric,total_deducted numeric,destination_address text,to_address varchar,',
      'asset_symbol text,asset_code text,token_symbol varchar,asset text,network_code text,network text,',
      'chain varchar,tx_hash varchar,txid text',
      ');',
      'CREATE TABLE public.onchain_withdrawals(',
      'id uuid PRIMARY KEY,user_id uuid NOT NULL,status text NOT NULL,amount numeric NOT NULL,',
      'fee numeric NOT NULL,asset_symbol varchar NOT NULL,network varchar NOT NULL,',
      'to_address varchar NOT NULL,metadata jsonb NOT NULL,tx_hash varchar',
      ');'
    ].join('\n'));

    const approveFunction = [
      'CREATE OR REPLACE FUNCTION public.approve_withdrawal(p_withdrawal_id uuid,p_admin_id uuid)',
      "RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$",
      'DECLARE',
      '  v_legacy public.withdrawals%ROWTYPE;',
      '  v_onchain public.onchain_withdrawals%ROWTYPE;',
      'BEGIN',
      '  SELECT * INTO v_legacy FROM public.withdrawals WHERE id=p_withdrawal_id;',
      '  SELECT * INTO v_onchain FROM public.onchain_withdrawals WHERE id=p_withdrawal_id;',
      '  IF NOT FOUND THEN',
      "    RAISE EXCEPTION 'Canonical on-chain withdrawal not found';",
      '  END IF;',
      '  RETURN true;',
      'END;',
      '$function$;'
    ].join('\n');

    const rejectFunction = [
      'CREATE OR REPLACE FUNCTION public.reject_withdrawal_pending_approval(p_withdrawal_id uuid,p_admin_id uuid,p_reason text)',
      "RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$",
      'DECLARE',
      '  v_legacy public.withdrawals%ROWTYPE;',
      '  v_onchain public.onchain_withdrawals%ROWTYPE;',
      'BEGIN',
      '  SELECT * INTO v_legacy FROM public.withdrawals WHERE id=p_withdrawal_id;',
      '  SELECT * INTO v_onchain FROM public.onchain_withdrawals WHERE id=p_withdrawal_id;',
      '  IF NOT FOUND THEN',
      "    RAISE EXCEPTION 'Canonical on-chain withdrawal not found'",
      "      USING ERRCODE = 'P0002';",
      '  END IF;',
      '  RETURN true;',
      'END;',
      '$function$;'
    ].join('\n');

    await pool.query(approveFunction);
    await pool.query(rejectFunction);
    await pool.query([
      'REVOKE ALL ON FUNCTION public.approve_withdrawal(uuid,uuid) FROM PUBLIC,anon,authenticated;',
      'REVOKE ALL ON FUNCTION public.reject_withdrawal_pending_approval(uuid,uuid,text) FROM PUBLIC,anon,authenticated;',
      'GRANT EXECUTE ON FUNCTION public.approve_withdrawal(uuid,uuid) TO service_role;',
      'GRANT EXECUTE ON FUNCTION public.reject_withdrawal_pending_approval(uuid,uuid,text) TO service_role;'
    ].join('\n'));

    await resetRows();
    await pool.query('SELECT public.approve_withdrawal($1,$2)', [withdrawalId, adminId]);
    await pool.query('SELECT public.reject_withdrawal_pending_approval($1,$2,$3)', [withdrawalId, adminId, 'rehearsal']);

    const migrationSql = readFileSync(MIGRATION, 'utf8');
    await pool.query(migrationSql);

    // The unrelated legacy fee alias is 99; reserved network_fee remains 2.
    await resetRows();
    const approved = await pool.query('SELECT public.approve_withdrawal($1,$2) AS ok', [withdrawalId, adminId]);
    assert.equal(approved.rows[0].ok, true);
    const rejected = await pool.query('SELECT public.reject_withdrawal_pending_approval($1,$2,$3) AS ok', [
      withdrawalId, adminId, 'rehearsal'
    ]);
    assert.equal(rejected.rows[0].ok, true);

    await resetRows({ legacyAddress: badAddress });
    await expectPairMismatch('SELECT public.approve_withdrawal($1,$2)', [withdrawalId, adminId]);
    await expectPairMismatch('SELECT public.reject_withdrawal_pending_approval($1,$2,$3)', [
      withdrawalId, adminId, 'rehearsal'
    ]);

    await resetRows({ metadataTotal: '103' });
    await expectPairMismatch('SELECT public.approve_withdrawal($1,$2)', [withdrawalId, adminId]);

    await resetRows({ onchainTx: '0x' + 'ab'.repeat(32) });
    await expectPairMismatch('SELECT public.reject_withdrawal_pending_approval($1,$2,$3)', [
      withdrawalId, adminId, 'rehearsal'
    ]);

    await resetRows({ legacyTx: '0x' + 'cd'.repeat(32) });
    await expectPairMismatch('SELECT public.approve_withdrawal($1,$2)', [withdrawalId, adminId]);

    const postflight = await pool.query([
      "SELECT ('public.'||p.oid::regprocedure::text) AS signature,",
      'pg_get_userbyid(p.proowner) AS owner,p.prosecdef,p.proconfig,p.proacl::text AS acl,',
      "strpos(pg_get_functiondef(p.oid),'WAYONES_WITHDRAWAL_ADMIN_PAIR_IDENTITY_TOTALS_V1')>0 AS marker,",
      "has_function_privilege('service_role',p.oid,'EXECUTE') AS service_execute,",
      "has_function_privilege('anon',p.oid,'EXECUTE') AS anon_execute,",
      "has_function_privilege('authenticated',p.oid,'EXECUTE') AS authenticated_execute,",
      "EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS public_execute",
      "FROM pg_proc p WHERE p.oid IN (to_regprocedure('public.approve_withdrawal(uuid,uuid)'),",
      "to_regprocedure('public.reject_withdrawal_pending_approval(uuid,uuid,text)')) ORDER BY 1"
    ].join(' '));
    assert.equal(postflight.rows.length, 2);
    for (const row of postflight.rows) {
      assert.equal(row.owner, 'postgres');
      assert.equal(row.prosecdef, true);
      assert.deepEqual(row.proconfig, ['search_path=""']);
      assert.equal(row.marker, true);
      assert.equal(row.service_execute, true);
      assert.equal(row.anon_execute, false);
      assert.equal(row.authenticated_execute, false);
      assert.equal(row.public_execute, false);
    }
  } finally {
    await pool.end().catch(() => {});
    if (pgProc && !pgProc.killed) {
      pgProc.kill('SIGTERM');
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    rmSync(clusterDir, { recursive: true, force: true });
  }
});
