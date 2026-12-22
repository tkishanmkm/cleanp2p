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

test('disposable PostgreSQL 17: PublicAML KYT audit, UTXO multi-sender credit, deposit interlock, and Litecoin exclusion', { skip: SKIP_REASON }, async () => {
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
  const depositD = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const depositE = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const depositF = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  const depositG = 'abababab-abab-4bab-8bab-abababababab';
  const txA = '0x' + 'a'.repeat(64);
  const txB = '0x' + 'b'.repeat(64);
  const txF = '0x' + 'f'.repeat(64);
  const txG = '0x' + '9'.repeat(64);
  const sourceA = 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE';
  const sourceB = 'bc1qsourceaddress0000000000000000000000000';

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
      'CREATE EXTENSION IF NOT EXISTS pgcrypto;',
      'CREATE ROLE anon NOLOGIN;',
      'CREATE ROLE authenticated NOLOGIN;',
      'CREATE ROLE service_role NOLOGIN BYPASSRLS;',
      'GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;',
      'CREATE SCHEMA auth;',
      'GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;',
      'CREATE TABLE auth.users (id uuid PRIMARY KEY);',
      'CREATE TABLE public.platform_settings (id integer PRIMARY KEY, global_kill_switch_active boolean NOT NULL);',
      'INSERT INTO public.platform_settings(id, global_kill_switch_active) VALUES (1, TRUE);',
      'CREATE TABLE public.assets (code text PRIMARY KEY, name text NOT NULL, decimals integer NOT NULL, is_enabled boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now());',
      'CREATE TABLE public.deposits (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id), chain text NOT NULL, token_symbol text NOT NULL, tx_hash text NOT NULL, amount numeric NOT NULL, from_address text NOT NULL, to_address text, status text, output_index integer NOT NULL DEFAULT 0, block_number bigint, asset text NOT NULL DEFAULT \'USDT\', created_at timestamptz NOT NULL DEFAULT now());',
      'CREATE TABLE public.onchain_deposits (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id), tx_hash text NOT NULL, network text NOT NULL, asset_symbol text NOT NULL, address text NOT NULL, amount numeric NOT NULL, status text NOT NULL DEFAULT \'PENDING\', output_index integer NOT NULL DEFAULT 0, to_address text, block_number bigint, asset text NOT NULL DEFAULT \'USDT\');',
    ].join('\n'));

    await pool.query("INSERT INTO auth.users(id) VALUES ($1), ($2)", [userA, userB]);
    await pool.query(
      "INSERT INTO public.onchain_deposits(id,user_id,tx_hash,network,asset_symbol,address,amount,status,output_index,to_address,block_number) VALUES ($1,$2,$3,'TRC20','USDT','T-DEST-A',25,'PENDING',0,'T-DEST-A',82896095),($4,$2,$5,'TRC20','USDT','T-DEST-B',25,'PENDING',0,'T-DEST-B',82896095),($6,$2,$5,'TRC20','USDT','T-DEST-C',25,'PENDING',0,'T-DEST-C',82896095),($7,$2,$8,'TRC20','USDT','T-DEST-D',25,'PENDING',0,'T-DEST-D',82896095),($9,$2,$10,'TRC20','USDT','T-DEST-E',25,'PENDING',0,'T-DEST-E',82896095)",
      [depositA, userA, txA, depositB, txB, depositC, depositD, '0x' + 'd'.repeat(64), depositE, '0x' + 'e'.repeat(64)],
    );
    await pool.query(
      "INSERT INTO public.deposits(id,user_id,chain,token_symbol,tx_hash,amount,from_address,to_address,status,output_index,block_number) VALUES ($1,$2,'TRC20','USDT',$3,25,$4,'T-DEST-A','PENDING',0,82896095),($5,$2,'TRC20','USDT',$6,25,$4,'T-DEST-B','PENDING',0,82896095),($7,$2,'TRC20','USDT',$6,25,$4,'T-DEST-C','PENDING',0,82896095),($8,$2,'TRC20','USDT',$9,25,$4,'T-DEST-D','PENDING',0,82896095),($10,$2,'TRC20','USDT',$11,25,$4,'T-DEST-E','PENDING',0,82896096)",
      [depositA, userA, txA, sourceA, depositB, txB, depositC, depositD, '0x' + 'd'.repeat(64), depositE, '0x' + 'e'.repeat(64)],
    );

    const registryMigration = readFileSync('supabase/migrations/20261216100000_create_asset_networks_canonical_registry.sql', 'utf8');
    await pool.query(registryMigration);
    const migration = readFileSync('supabase/migrations/20261217130000_publicaml_kyt_audit_and_deposit_credit_gate.sql', 'utf8');
    await pool.query(migration);
    const runtimeControlsMigration = readFileSync('supabase/migrations/20261220250000_enforce_deposit_credit_runtime_controls.sql', 'utf8');
    await pool.query(runtimeControlsMigration);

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

      // An approved row for the correct transaction but the wrong sender cannot authorize a credit.
      await withRole(client, 'service_role', '', () => client.query(
        "INSERT INTO public.onchain_kyt_screenings(operation_type,operation_id,user_id,direction,network_code,asset_code,counterparty_addresses,tx_hash,provider_name,decision,transaction_screening_reference,transaction_risk_score,transaction_risk_level,transaction_decision,transaction_block_number,transaction_focus_address,evaluated_at) VALUES ('deposit',$1,$2,'deposit','TRC20','USDT',ARRAY[$3],$4,'publicaml','APPROVED','req-tx-b',0,'low','allow',82896095,'T-DEST-B',now())",
        [depositB,userA,'TWrongSender1111111111111111111111111111',txB],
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

      // Address-only KYT is insufficient: the database requires a transaction verdict.
      await withRole(client, 'service_role', '', () => client.query(
        "INSERT INTO public.onchain_kyt_screenings(operation_type,operation_id,user_id,direction,network_code,asset_code,counterparty_addresses,tx_hash,provider_name,decision,reason_codes,screening_reference,evaluated_at) VALUES ('deposit',$1,$2,'deposit','TRC20','USDT',ARRAY[$3],$4,'publicaml','APPROVED',ARRAY['KYT_CLEAR'],'req-address-only',now())",
        [depositD,userA,sourceA,'0x' + 'd'.repeat(64)],
      ));
      await assert.rejects(
        client.query("UPDATE public.onchain_deposits SET status='CONFIRMED' WHERE id=$1", [depositD]),
        /ONCHAIN_KYT_APPROVAL_REQUIRED/,
      );

      // A matching transaction approval cannot pass if the original deposits
      // ledger records a different block from the chain-verification row.
      await withRole(client, 'service_role', '', () => client.query(
        "INSERT INTO public.onchain_kyt_screenings(operation_type,operation_id,user_id,direction,network_code,asset_code,counterparty_addresses,tx_hash,provider_name,decision,transaction_screening_reference,transaction_risk_score,transaction_risk_level,transaction_decision,transaction_block_number,transaction_focus_address,evaluated_at) VALUES ('deposit',$1,$2,'deposit','TRC20','USDT',ARRAY[$3],$4,'publicaml','APPROVED','req-tx-e',0,'low','allow',82896095,'T-DEST-E',now())",
        [depositE,userA,sourceA,'0x' + 'e'.repeat(64)],
      ));
      await assert.rejects(
        client.query("UPDATE public.onchain_deposits SET status='CONFIRMED' WHERE id=$1", [depositE]),
        /ONCHAIN_KYT_APPROVAL_REQUIRED/,
      );

      // A valid screening cannot authorize a credit if the legacy deposit amount
      // differs from the exact on-chain row amount.
      await pool.query(
        "INSERT INTO public.onchain_deposits(id,user_id,tx_hash,network,asset_symbol,address,amount,status,output_index,to_address,block_number,asset) VALUES ($1,$2,$3,'TRC20','USDT','T-DEST-G',26,'PENDING',0,'T-DEST-G',82896095,'USDT')",
        [depositG,userA,txG],
      );
      await pool.query(
        "INSERT INTO public.deposits(id,user_id,chain,token_symbol,tx_hash,amount,from_address,to_address,status,output_index,block_number,asset) VALUES ($1,$2,'TRC20','USDT',$3,25,$4,'T-DEST-G','PENDING',0,82896095,'USDT')",
        [depositG,userA,txG,sourceA],
      );
      await withRole(client, 'service_role', '', () => client.query(
        "INSERT INTO public.onchain_kyt_screenings(operation_type,operation_id,user_id,direction,network_code,asset_code,counterparty_addresses,tx_hash,provider_name,decision,transaction_screening_reference,transaction_risk_score,transaction_risk_level,transaction_decision,transaction_block_number,transaction_focus_address,evaluated_at) VALUES ('deposit',$1,$2,'deposit','TRC20','USDT',ARRAY[$3],$4,'publicaml','APPROVED','req-tx-g',0,'low','allow',82896095,'T-DEST-G',now())",
        [depositG,userA,sourceA,txG],
      ));
      await assert.rejects(
        client.query("UPDATE public.onchain_deposits SET status='CONFIRMED' WHERE id=$1", [depositG]),
        /ONCHAIN_KYT_APPROVAL_REQUIRED/,
      );

      // The exact, recent, approved decision permits this pending deposit only.
      await withRole(client, 'service_role', '', () => client.query(
        "INSERT INTO public.onchain_kyt_screenings(operation_type,operation_id,user_id,direction,network_code,asset_code,counterparty_addresses,tx_hash,provider_name,decision,reason_codes,screening_reference,transaction_screening_reference,transaction_risk_score,transaction_risk_level,transaction_decision,transaction_block_number,transaction_focus_address,evaluated_at) VALUES ('deposit',$1,$2,'deposit','TRC20','USDT',ARRAY[$3],$4,'publicaml','APPROVED',ARRAY['KYT_CLEAR'],'req-test-1','req-tx-1',0,'low','allow',82896095,'T-DEST-A',now())",
        [depositA,userA,sourceA,txA],
      ));
      // A valid KYT audit must still be blocked by the global kill switch.
      await assert.rejects(
        client.query("UPDATE public.onchain_deposits SET status='CONFIRMED' WHERE id=$1", [depositA]),
        /DEPOSIT_PROCESSING_DISABLED/,
      );
      // Opening the global switch is insufficient while the exact network's
      // canonical deposit flag remains false.
      await pool.query("UPDATE public.platform_settings SET global_kill_switch_active=FALSE WHERE id=1");
      await assert.rejects(
        client.query("UPDATE public.onchain_deposits SET status='CONFIRMED' WHERE id=$1", [depositA]),
        /DEPOSIT_PROCESSING_DISABLED/,
      );
      // Only the exact enabled asset/network pair can complete the credit transition.
      await pool.query("UPDATE public.asset_networks SET is_deposit_enabled=TRUE WHERE asset_code='USDT' AND network_code='TRC20'");
      await client.query("UPDATE public.onchain_deposits SET status='CONFIRMED' WHERE id=$1", [depositA]);
      const confirmed = await client.query('SELECT status FROM public.onchain_deposits WHERE id=$1', [depositA]);
      assert.equal(confirmed.rows[0].status, 'CONFIRMED');

      // UTXO deposits have no single legacy from_address: the approved audit row
      // carries the full independently verified set of input senders instead.
      await pool.query(
        "INSERT INTO public.onchain_deposits(id,user_id,tx_hash,network,asset_symbol,address,amount,status,output_index,to_address,block_number,asset) VALUES ($1,$2,$3,'BTC','BTC','bc1qdestination000000000000000000000000000',0.001,'PENDING',0,'bc1qdestination000000000000000000000000000',900000,'BTC')",
        [depositF,userA,txF],
      );
      await pool.query(
        "INSERT INTO public.deposits(id,user_id,chain,token_symbol,tx_hash,amount,from_address,to_address,status,output_index,block_number,asset) VALUES ($1,$2,'BTC','BTC',$3,0.001,'','bc1qdestination000000000000000000000000000','PENDING',0,900000,'BTC')",
        [depositF,userA,txF],
      );
      await withRole(client, 'service_role', '', () => client.query(
        "INSERT INTO public.onchain_kyt_screenings(operation_type,operation_id,user_id,direction,network_code,asset_code,counterparty_addresses,tx_hash,provider_name,decision,transaction_screening_reference,transaction_risk_score,transaction_risk_level,transaction_decision,transaction_block_number,transaction_focus_address,evaluated_at) VALUES ('deposit',$1,$2,'deposit','BTC','BTC',ARRAY[$3,$4],$5,'publicaml','APPROVED','req-tx-btc',0,'low','allow',900000,'bc1qdestination000000000000000000000000000',now())",
        [depositF,userA,'bc1qsource1111111111111111111111111111111111',sourceB,txF],
      ));
      await pool.query("UPDATE public.asset_networks SET is_deposit_enabled=TRUE WHERE asset_code='BTC' AND network_code='BTC'");
      await client.query("UPDATE public.onchain_deposits SET status='CONFIRMED' WHERE id=$1", [depositF]);
      const btcConfirmed = await client.query('SELECT status FROM public.onchain_deposits WHERE id=$1', [depositF]);
      assert.equal(btcConfirmed.rows[0].status, 'CONFIRMED');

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
