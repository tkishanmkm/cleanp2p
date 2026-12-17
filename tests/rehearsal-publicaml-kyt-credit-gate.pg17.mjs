import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

const PG_BIN = 'C:\\Program Files\\PostgreSQL\\17\\bin';
const HAS_PG17 = existsSync(join(PG_BIN, 'initdb.exe')) && existsSync(join(PG_BIN, 'pg_isready.exe'));
const IS_ADMINISTRATOR = process.platform === 'win32' && (() => {
  try {
    const groups = execFileSync('whoami.exe', ['/groups'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    return /S-1-5-32-544[\\s\\S]{0,160}Mandatory group, Enabled by default, Enabled/i.test(groups);
  } catch {
    return false;
  }
})();
const SKIP_REASON = !HAS_PG17
  ? 'PostgreSQL 17 local binaries are unavailable.'
  : IS_ADMINISTRATOR
    ? 'Run under a standard non-admin Windows identity.'
    : false;

async function withRole(client, role, sub, fn) {
  await client.query('BEGIN');
  try {
    await client.query("SELECT set_config('request.jwt.claim.role', $1, true)", [role]);
    await client.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [sub || '']);
    await client.query(`SET LOCAL ROLE ${role}`);
    const result = await fn();
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

test('disposable PostgreSQL 17: PublicAML KYT audit permissions, deposit credit interlock, and Litecoin exclusion', { skip: SKIP_REASON }, async () => {
  const clusterDir = mkdtempSync(join(tmpdir(), 'wayones-publicaml-kyt-pg17-'));
  const port = 62000 + (process.pid % 700);
  const host = '127.0.0.1';
  let pgProc = null;
  let startupError = '';
  const pool = new pg.Pool({ host, port, user: 'postgres', database: 'postgres' });
  const userA = '11111111-1111-4111-8111-111111111111';
  const userB = '22222222-2222-4222-8222-222222222222';
  const depositA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const depositB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const depositC = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const txA = '0x' + 'a'.repeat(64);
  const txB = '0x' + 'b'.repeat(64);
  const sourceA = 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE';

  try {
    execFileSync(join(PG_BIN, 'initdb.exe'), ['-D', clusterDir, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--locale=C'], { stdio: 'ignore' });
    pgProc = spawn(join(PG_BIN, 'postgres.exe'), ['-D', clusterDir, '-p', String(port), '-h', host], { stdio: ['ignore', 'ignore', 'pipe'] });
    pgProc.stderr?.setEncoding('utf8');
    pgProc.stderr?.on('data', chunk => { startupError += chunk; });

    let ready = false;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (pgProc.exitCode !== null) break;
      try {
        execFileSync(join(PG_BIN, 'pg_isready.exe'), ['-h', host, '-p', String(port), '-U', 'postgres'], { stdio: 'ignore' });
        ready = true;
        break;
      } catch {
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    }
    assert.ok(ready, 'Disposable PostgreSQL did not start: ' + startupError);

    await pool.query([
      'CREATE EXTENSION IF NOT EXISTS pgcrypto;',
      'CREATE ROLE anon NOLOGIN;',
      'CREATE ROLE authenticated NOLOGIN;',
      'CREATE ROLE service_role NOLOGIN BYPASSRLS;',
      'GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;',
      'CREATE SCHEMA auth;',
      'GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;',
      'CREATE TABLE auth.users (id uuid PRIMARY KEY);',
      'CREATE TABLE public.assets (code text PRIMARY KEY, is_enabled boolean NOT NULL DEFAULT true);',
      'CREATE TABLE public.asset_networks (asset_code text NOT NULL, network_code text NOT NULL, is_enabled boolean NOT NULL DEFAULT true, is_deposit_enabled boolean NOT NULL DEFAULT false, is_withdrawal_enabled boolean NOT NULL DEFAULT false, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (asset_code, network_code));',
      'CREATE TABLE public.onchain_deposits (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id), tx_hash text NOT NULL, network text NOT NULL, asset_symbol text NOT NULL, from_address text, status text NOT NULL DEFAULT \'PENDING\');',
    ].join('\\n'));

    await pool.query("INSERT INTO auth.users(id) VALUES ($1), ($2)", [userA, userB]);
    await pool.query("INSERT INTO public.assets(code,is_enabled) VALUES ('LTC', true), ('BTC', true)");
    await pool.query("INSERT INTO public.asset_networks(asset_code,network_code,is_enabled,is_deposit_enabled,is_withdrawal_enabled) VALUES ('LTC','LTC',true,true,true), ('BTC','BTC',true,false,false)");
    await pool.query(
      "INSERT INTO public.onchain_deposits(id,user_id,tx_hash,network,asset_symbol,from_address) VALUES ($1,$2,$3,'TRC20','USDT',$4),($5,$2,$6,'TRC20','USDT',$4),($7,$2,$6,'TRC20','USDT',$4)",
      [depositA, userA, txA, sourceA, depositB, txB, depositC],
    );

    const migration = readFileSync('supabase/migrations/20261217130000_publicaml_kyt_audit_and_deposit_credit_gate.sql', 'utf8');
    await pool.query(migration);

    const ltc = await pool.query("SELECT a.is_enabled AS asset_enabled, n.is_enabled, n.is_deposit_enabled, n.is_withdrawal_enabled FROM public.assets a JOIN public.asset_networks n ON n.asset_code=a.code WHERE a.code='LTC' AND n.network_code='LTC'");
    assert.deepEqual(ltc.rows[0], {
      asset_enabled: false,
      is_enabled: false,
      is_deposit_enabled: false,
      is_withdrawal_enabled: false,
    });

    const auditAccess = await pool.query(
      "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid='public.onchain_kyt_screenings'::regclass",
    );
    assert.equal(auditAccess.rows[0].relrowsecurity, true);
    assert.equal(auditAccess.rows[0].relforcerowsecurity, true);

    const client = await pool.connect();
    try {
      await assert.rejects(
        withRole(client, 'anon', '', () => client.query('SELECT * FROM public.onchain_kyt_screenings')),
        /permission denied/,
      );
      await assert.rejects(
        withRole(client, 'authenticated', userA, () => client.query('INSERT INTO public.onchain_kyt_screenings(operation_type,operation_id,user_id,direction,network_code,asset_code,counterparty_addresses,tx_hash,provider_name,decision,evaluated_at) VALUES (\'deposit\',$1,$2,\'deposit\',\'TRC20\',\'USDT\',ARRAY[$3],$4,\'publicaml\',\'APPROVED\',now())', [depositA,userA,sourceA,txA])),
        /permission denied/,
      );
      await assert.rejects(
        withRole(client, 'service_role', '', () => client.query('UPDATE public.onchain_kyt_screenings SET decision=\'REJECTED\'')),
        /permission denied/,
      );
      await assert.rejects(
        withRole(client, 'service_role', '', () => client.query('DELETE FROM public.onchain_kyt_screenings')),
        /permission denied/,
      );

      // A deposit without an audit approval cannot be moved to CONFIRMED.
      await assert.rejects(
        client.query("UPDATE public.onchain_deposits SET status='CONFIRMED' WHERE id=$1", [depositA]),
        /ONCHAIN_KYT_APPROVAL_REQUIRED/,
      );

      // An approved row with the wrong transaction hash cannot authorize a credit.
      await withRole(client, 'service_role', '', () => client.query(
        "INSERT INTO public.onchain_kyt_screenings(operation_type,operation_id,user_id,direction,network_code,asset_code,counterparty_addresses,tx_hash,provider_name,decision,evaluated_at) VALUES ('deposit',$1,$2,'deposit','TRC20','USDT',ARRAY[$3],$4,'publicaml','APPROVED',now())",
        [depositB,userA,sourceA,txA],
      ));
      await assert.rejects(
        client.query("UPDATE public.onchain_deposits SET status='CONFIRMED' WHERE id=$1", [depositB]),
        /ONCHAIN_KYT_APPROVAL_REQUIRED/,
      );

      // Rejected screening results never authorize credit.
      await withRole(client, 'service_role', '', () => client.query(
        "INSERT INTO public.onchain_kyt_screenings(operation_type,operation_id,user_id,direction,network_code,asset_code,counterparty_addresses,tx_hash,provider_name,decision,reason_codes,evaluated_at) VALUES ('deposit',$1,$2,'deposit','TRC20','USDT',ARRAY[$3],$4,'publicaml','REJECTED',ARRAY['SANCTIONS_MATCH'],now())",
        [depositC,userA,sourceA,txB],
      ));
      await assert.rejects(
        client.query("UPDATE public.onchain_deposits SET status='CONFIRMED' WHERE id=$1", [depositC]),
        /ONCHAIN_KYT_APPROVAL_REQUIRED/,
      );

      // The exact, recent, approved decision permits this pending deposit only.
      await withRole(client, 'service_role', '', () => client.query(
        "INSERT INTO public.onchain_kyt_screenings(operation_type,operation_id,user_id,direction,network_code,asset_code,counterparty_addresses,tx_hash,provider_name,decision,reason_codes,screening_reference,evaluated_at) VALUES ('deposit',$1,$2,'deposit','TRC20','USDT',ARRAY[$3],$4,'publicaml','APPROVED',ARRAY['KYT_CLEAR'],'req-test-1',now())",
        [depositA,userA,sourceA,txA],
      ));
      await client.query("UPDATE public.onchain_deposits SET status='CONFIRMED' WHERE id=$1", [depositA]);
      const confirmed = await client.query('SELECT status FROM public.onchain_deposits WHERE id=$1', [depositA]);
      assert.equal(confirmed.rows[0].status, 'CONFIRMED');

      const auditRows = await withRole(client, 'service_role', '', async () =>
        (await client.query("SELECT decision, screening_reference FROM public.onchain_kyt_screenings WHERE operation_id=$1 ORDER BY created_at", [depositA])).rows
      );
      assert.deepEqual(auditRows.map(row => row.decision), ['APPROVED']);
      assert.equal(auditRows[0].screening_reference, 'req-test-1');
    } finally {
      client.release();
    }
  } finally {
    await pool.end().catch(() => {});
    try {
      execFileSync(join(PG_BIN, 'pg_ctl.exe'), ['-D', clusterDir, 'stop', '-m', 'immediate'], { stdio: 'ignore' });
    } catch {
      if (pgProc && pgProc.exitCode === null) {
        pgProc.kill('SIGTERM');
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    }
    rmSync(clusterDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  }
});
