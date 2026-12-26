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
  const depositH = '12121212-1212-4212-8212-121212121212';
  const depositI = '13131313-1313-4313-8313-131313131313';
  const depositL = '16161616-1616-4616-8616-161616161616';
  const depositM = '17171717-1717-4717-8717-171717171717';
  const txA = '0x' + 'a'.repeat(64);
  const txB = '0x' + 'b'.repeat(64);
  const txF = '0x' + 'f'.repeat(64);
  const txG = '0x' + '9'.repeat(64);
  const txH = '0x' + '8'.repeat(64);
  const txI = '0x' + '7'.repeat(64);
  const txL = '0x' + '1'.repeat(64);
  const txM = '0x' + '2'.repeat(64);
  const ltcAddress = 'ltc1qdiditverifieddestination0000000000000000000000000000000000000';
  const ltcSource = 'ltc1qdiditsource000000000000000000000000000000000000000000000000000';
  const sourceA = 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE';
  const sourceB = 'bc1qsourceaddress0000000000000000000000000';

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
      'CREATE ROLE supabase_auth_admin NOLOGIN;',
      'GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role, supabase_auth_admin;',
      'CREATE SCHEMA auth;',
      'GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;',
      "CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), current_user::text) $$;",
      'CREATE TABLE auth.users (id uuid PRIMARY KEY);',
      'CREATE TABLE public.assets (code text PRIMARY KEY, name text NOT NULL, decimals integer NOT NULL, is_enabled boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now());',
      'CREATE TABLE public.system_settings (key text PRIMARY KEY, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());',
      'GRANT SELECT ON public.system_settings TO service_role;',
      'CREATE TABLE public.deposits (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id), chain text NOT NULL, token_symbol text NOT NULL, tx_hash text NOT NULL, amount numeric NOT NULL, from_address text NOT NULL, to_address text, status text, output_index integer NOT NULL DEFAULT 0, block_number bigint, block_hash text, asset text NOT NULL DEFAULT \'USDT\', created_at timestamptz NOT NULL DEFAULT now());',
      'CREATE TABLE public.onchain_deposits (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id), tx_hash text NOT NULL, network text NOT NULL, asset_symbol text NOT NULL, address text NOT NULL, amount numeric NOT NULL, status text NOT NULL DEFAULT \'PENDING\', output_index integer NOT NULL DEFAULT 0, to_address text, block_number bigint, block_hash text, confirmation_worker_id text, confirmation_lease_expires_at timestamptz, updated_at timestamptz DEFAULT now(), asset text NOT NULL DEFAULT \'USDT\', network_code text, asset_code text);',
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
    await pool.query(
      "INSERT INTO public.onchain_deposits(id,user_id,tx_hash,network,asset_symbol,address,amount,status,output_index,to_address,block_number) VALUES ($1,$2,$3,'TRC20','USDT','T-DEST-H',25,'PENDING',0,'T-DEST-H',82896095),($4,$2,$5,'TRC20','USDT','T-DEST-I',25,'PENDING',0,'T-DEST-I',82896095)",
      [depositH,userA,txH,depositI,txI],
    );
    await pool.query(
      "INSERT INTO public.deposits(id,user_id,chain,token_symbol,tx_hash,amount,from_address,to_address,status,output_index,block_number) VALUES ($1,$2,'TRC20','USDT',$3,25,$4,'T-DEST-H','PENDING',0,82896095),($5,$2,'TRC20','USDT',$6,25,$4,'T-DEST-I','PENDING',0,82896095)",
      [depositH,userA,txH,sourceA,depositI,txI],
    );

    const registryMigration = readFileSync('supabase/migrations/20261216100000_create_asset_networks_canonical_registry.sql', 'utf8');
    await pool.query(registryMigration);
    const migration = readFileSync('supabase/migrations/20261217130000_publicaml_kyt_audit_and_deposit_credit_gate.sql', 'utf8');
    await pool.query(migration);
    await pool.query([
      'CREATE TABLE public.sweep_operations (',
      ' id uuid PRIMARY KEY, deposit_id uuid NOT NULL, deposit_address text NOT NULL,',
      ' network text NOT NULL, asset_symbol text NOT NULL, status text NOT NULL,',
      ' worker_id text, lease_expires_at timestamptz);',
      'CREATE TABLE public.gas_funding_operations (',
      ' id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sweep_id uuid NOT NULL,',
      ' deposit_address text NOT NULL, network text NOT NULL, amount_allocated numeric NOT NULL,',
      ' status text NOT NULL, worker_id text, funding_wallet_address text, nonce bigint,',
      ' tx_hash text, signed_tx_hex text, error_message text,',
      ' created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());',
      'CREATE TABLE public.resource_delegation_operations (',
      ' id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sweep_id uuid NOT NULL,',
      ' pool_address text NOT NULL, receiver_address text NOT NULL,',
      ' delegated_amount_sun bigint NOT NULL, status text NOT NULL);',
      'CREATE TABLE public.custody_signer_operations (',
      ' id uuid PRIMARY KEY DEFAULT gen_random_uuid(),',
      ' operation_id text NOT NULL, user_id uuid REFERENCES auth.users(id),',
      ' network_code text NOT NULL, asset_code text NOT NULL, token_contract text, amount_base_units text NOT NULL DEFAULT \'0\',',
      ' operation_type text NOT NULL, source_address text NOT NULL, destination_address text NOT NULL,',
      ' expires_at timestamptz NOT NULL, kyt_screening_id uuid NOT NULL REFERENCES public.onchain_kyt_screenings(id));',
    ].join('\n'));

    const hardenedKytMigration = readFileSync('supabase/migrations/20261221140000_harden_kyt_sql_evidence_quality_gates.sql', 'utf8');
    await pool.query(hardenedKytMigration);
    const ltcGuardMigration = readFileSync('supabase/migrations/20261222062441_disable_ltc_onchain_deposit_credit.sql', 'utf8');
    await pool.query(ltcGuardMigration);
    const diditLtcReleaseMigration = readFileSync('supabase/migrations/20261222190000_allow_didit_ltc_kyt_behind_flag.sql', 'utf8');
    await pool.query(diditLtcReleaseMigration);
    await pool.query("CREATE TRIGGER trg_guard_custody_signer_ops_fresh_approved_kyt BEFORE INSERT ON public.custody_signer_operations FOR EACH ROW EXECUTE FUNCTION public.guard_custody_signer_operation_requires_fresh_approved_kyt()");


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
      const diditFlag = await pool.query("SELECT value FROM public.system_settings WHERE key='didit_ltc_kyt_enabled'");
      assert.equal(diditFlag.rows[0].value, false);
      const settingPrivileges = await pool.query("SELECT has_table_privilege('service_role','public.system_settings','SELECT') AS service_select, has_table_privilege('anon','public.system_settings','SELECT') AS anon_select");
      assert.deepEqual(settingPrivileges.rows[0], { service_select: true, anon_select: false });

      await pool.query("UPDATE public.assets SET is_enabled=true WHERE code='LTC'");
      await pool.query("UPDATE public.asset_networks SET is_enabled=true, is_deposit_enabled=true WHERE asset_code='LTC' AND network_code='LTC'");
      await assert.rejects(
        pool.query(
          "INSERT INTO public.onchain_deposits(id,user_id,tx_hash,network,asset_symbol,address,amount,status,output_index,to_address,block_number,block_hash,asset,network_code,asset_code) VALUES ($1,$2,$3,'LTC','LTC',$4,0.25,'PENDING',0,$4,2800000,$5,'LTC','LTC','LTC')",
          [depositL,userA,txL,ltcAddress,'3'.repeat(64)],
        ),
        /LTC_ONCHAIN_DEPOSITS_DISABLED/,
      );

      await pool.query("UPDATE public.system_settings SET value='true'::jsonb, updated_at=now() WHERE key='didit_ltc_kyt_enabled'");
      const insertLtcPending = async (id, txHash, blockHash) => {
        await pool.query(
          "INSERT INTO public.onchain_deposits(id,user_id,tx_hash,network,asset_symbol,address,amount,status,output_index,to_address,block_number,block_hash,asset,network_code,asset_code) VALUES ($1,$2,$3,'LTC','LTC',$4,0.25,'PENDING',0,$4,2800000,$5,'LTC','LTC','LTC')",
          [id,userA,txHash,ltcAddress,blockHash],
        );
        await pool.query(
          "INSERT INTO public.deposits(id,user_id,chain,token_symbol,tx_hash,amount,from_address,to_address,status,output_index,block_number,block_hash,asset) VALUES ($1,$2,'LTC','LTC',$3,0.25,$4,$5,'pending',0,2800000,$6,'LTC')",
          [id,userA,txHash,ltcSource,ltcAddress,blockHash],
        );
      };
      const insertDiditEvidence = async ({ id, txHash, blockHash, riskScore, riskLevel, transactionDecision, decision, outcome, reasonCode, suffix }) => {
        await withRole(client, 'service_role', '', () => client.query(
          "INSERT INTO public.onchain_kyt_screenings(operation_type,operation_id,user_id,direction,network_code,asset_code,counterparty_addresses,participant_addresses,tx_hash,provider_name,decision,canonical_outcome,reason_codes,screening_reference,transaction_screening_reference,risk_score,transaction_risk_score,transaction_risk_level,transaction_decision,transaction_block_number,transaction_focus_address,block_hash,raw_response_sha256,policy_version,provider_contract_version,warnings,partial_evidence,deprecated_endpoint_detected,expires_at,evaluated_at,token_contract) VALUES ('deposit',$1,$2,'deposit','LTC','LTC',ARRAY[$3],ARRAY[$4,$3],$5,'didit',$6,$7,ARRAY[$8],$9,$10,$11,$11,$12,$13,2800000,$4,$14,$15,'didit-ltc-kyt-2026-12-22','didit-managed-crypto-screening-2026-12-17',ARRAY[]::text[],false,false,now()+interval '5 minutes',now(),NULL)",
          [id,userA,ltcSource,ltcAddress,txHash,decision,outcome,reasonCode,'didit-screen-'+suffix,'didit-tx-'+suffix,riskScore,riskLevel,transactionDecision,blockHash,'e'.repeat(64)],
        ));
      };

      const diditBlockHash = '3'.repeat(64);
      await insertLtcPending(depositL,txL,diditBlockHash);
      await insertDiditEvidence({
        id:depositL,txHash:txL,blockHash:diditBlockHash,riskScore:12,riskLevel:'low',
        transactionDecision:'allow',decision:'APPROVED',outcome:'APPROVED',reasonCode:'DIDIT_KYT_CLEAR',suffix:'approved',
      });
      await pool.query("UPDATE public.onchain_deposits SET status='CONFIRMED' WHERE id=$1",[depositL]);
      await pool.query("UPDATE public.deposits SET status='confirmed' WHERE id=$1",[depositL]);
      const diditConfirmed = await pool.query("SELECT od.status AS onchain_status, d.status AS deposit_status FROM public.onchain_deposits od JOIN public.deposits d ON d.id=od.id WHERE od.id=$1",[depositL]);
      assert.equal(diditConfirmed.rows[0].onchain_status,'CONFIRMED');
      assert.equal(diditConfirmed.rows[0].deposit_status,'confirmed');

      const reviewBlockHash = '4'.repeat(64);
      await insertLtcPending(depositM,txM,reviewBlockHash);
      await insertDiditEvidence({
        id:depositM,txHash:txM,blockHash:reviewBlockHash,riskScore:55,riskLevel:'medium',
        transactionDecision:'review',decision:'MANUAL_REVIEW',outcome:'REVIEW',reasonCode:'DIDIT_KYT_ELEVATED_RISK',suffix:'review',
      });
      await assert.rejects(
        pool.query("UPDATE public.onchain_deposits SET status='CONFIRMED' WHERE id=$1",[depositM]),
        /STAGE6_KYT_BLOCK_HASH_OR_EXPIRY_GATE_FAILED|ONCHAIN_KYT_APPROVAL_REQUIRED/,
      );

      const signerScreening = await withRole(client, 'service_role', '', () => client.query(
        "INSERT INTO public.onchain_kyt_screenings(operation_type,operation_id,user_id,direction,network_code,asset_code,counterparty_addresses,provider_name,decision,canonical_outcome,screening_reference,raw_response_sha256,policy_version,provider_contract_version,warnings,partial_evidence,deprecated_endpoint_detected,expires_at,evaluated_at) VALUES ('withdrawal',$1,$2,'withdrawal','TRC20','USDT',ARRAY['T-DEST-SIGN'],'publicaml','APPROVED','APPROVED','req-signer-good',$3,'publicaml-policy-test-v1','publicaml-contract-test-v1',ARRAY[]::text[],false,false,now()+interval '5 minutes',now()) RETURNING id",
        ['14141414-1414-4414-8414-141414141414',userA,'c'.repeat(64)],
      ));
      await client.query(
        "INSERT INTO public.custody_signer_operations(operation_id,user_id,network_code,asset_code,operation_type,source_address,destination_address,expires_at,kyt_screening_id) VALUES ('14141414-1414-4414-8414-141414141414',$1,'TRC20','USDT','WITHDRAWAL','T-HOT-SOURCE','T-DEST-SIGN',now()+interval '5 minutes',$2)",
        [userA,signerScreening.rows[0].id],
      );

      const warningSignerScreening = await withRole(client, 'service_role', '', () => client.query(
        "INSERT INTO public.onchain_kyt_screenings(operation_type,operation_id,user_id,direction,network_code,asset_code,counterparty_addresses,provider_name,decision,canonical_outcome,screening_reference,raw_response_sha256,policy_version,provider_contract_version,warnings,partial_evidence,deprecated_endpoint_detected,expires_at,evaluated_at) VALUES ('withdrawal',$1,$2,'withdrawal','TRC20','USDT',ARRAY['T-DEST-SIGN'],'publicaml','APPROVED','APPROVED','req-signer-warning',$3,'publicaml-policy-test-v1','publicaml-contract-test-v1',ARRAY['upstream_graph_partial'],false,false,now()+interval '5 minutes',now()) RETURNING id",
        ['15151515-1515-4515-8515-151515151515',userA,'d'.repeat(64)],
      ));
      await assert.rejects(
        client.query(
          "INSERT INTO public.custody_signer_operations(operation_id,user_id,network_code,asset_code,operation_type,source_address,destination_address,expires_at,kyt_screening_id) VALUES ('15151515-1515-4515-8515-151515151515',$1,'TRC20','USDT','WITHDRAWAL','T-HOT-SOURCE','T-DEST-SIGN',now()+interval '5 minutes',$2)",
          [userA,warningSignerScreening.rows[0].id],
        ),
        /CUSTODY_SIGNER_KYT_GATE_FAILED/,
      );

      // A sweep signer row must map to the exact leased sweep operation and
      // its deposit KYT evidence (not merely any recent approval for the user).
      const sweepId = '16161616-1616-4616-8616-161616161616';
      const sweptDepositId = '17171717-1717-4717-8717-171717171717';
      const sweepBlockHash = '1'.repeat(64);
      await pool.query(
        "INSERT INTO public.sweep_operations(id,deposit_id,deposit_address,network,asset_symbol,status,worker_id,lease_expires_at) VALUES ($1,$2,'T-SWEEP-DEPOSIT','TRC20','USDT','CLAIMED','worker-e2e',now()+interval '5 minutes')",
        [sweepId,sweptDepositId],
      );
      const sweepKyt = await withRole(client, 'service_role', '', () => client.query(
        "INSERT INTO public.onchain_kyt_screenings(operation_type,operation_id,user_id,direction,network_code,asset_code,counterparty_addresses,tx_hash,provider_name,decision,canonical_outcome,screening_reference,transaction_screening_reference,transaction_risk_score,transaction_risk_level,transaction_decision,transaction_block_number,transaction_focus_address,block_hash,raw_response_sha256,policy_version,provider_contract_version,warnings,partial_evidence,deprecated_endpoint_detected,expires_at,evaluated_at) VALUES ('deposit',$1,$2,'deposit','TRC20','USDT',ARRAY['T-SENDER'],'0x' || repeat('6',64),'publicaml','APPROVED','APPROVED','req-sweep-kyt','req-sweep-tx',0,'low','allow',82896096,'T-SWEEP-DEPOSIT',$3,$4,'publicaml-policy-test-v1','publicaml-contract-test-v1',ARRAY[]::text[],false,false,now()+interval '5 minutes',now()) RETURNING id",
        [sweptDepositId,userA,sweepBlockHash,'1'.repeat(64)],
      ));
      await client.query(
        "INSERT INTO public.custody_signer_operations(operation_id,user_id,network_code,asset_code,operation_type,source_address,destination_address,expires_at,kyt_screening_id) VALUES ($1,NULL,'TRC20','USDT','SWEEP','T-SWEEP-DEPOSIT','T-HOT-WALLET',now()+interval '5 minutes',$2)",
        ['sweep-' + sweepId,sweepKyt.rows[0].id],
      );

      // EVM/TRON gas funding binds the exact gas-operation row, wallet, amount
      // and child deposit address; a merely valid deposit KYT cannot authorize
      // a different gas-funding intent.
      await pool.query(
        "INSERT INTO public.gas_funding_operations(sweep_id,deposit_address,network,amount_allocated,status,worker_id,funding_wallet_address) VALUES ($1,'T-SWEEP-DEPOSIT','TRC20',1.234567,'PENDING','worker-e2e',NULL)",
        [sweepId],
      );
      await pool.query(
        "UPDATE public.sweep_operations SET status='GAS_FUNDING' WHERE id=$1",
        [sweepId],
      );
      const gasWalletBind = await withRole(client, 'service_role', '', () => client.query(
        "SELECT public.bind_tron_gas_funding_wallet_identity($1,'worker-e2e','T-SWEEP-DEPOSIT','T-GAS-HOT-WALLET') AS result",
        [sweepId],
      ));
      assert.equal(gasWalletBind.rows[0].result.success, true);
      const boundGasWallet = await pool.query(
        "SELECT funding_wallet_address FROM public.gas_funding_operations WHERE sweep_id=$1",
        [sweepId],
      );
      assert.equal(boundGasWallet.rows[0].funding_wallet_address, 'T-GAS-HOT-WALLET');
      await assert.rejects(
        withRole(client, 'service_role', '', () => client.query(
          "SELECT public.bind_tron_gas_funding_wallet_identity($1,'worker-e2e','T-SWEEP-DEPOSIT','T-ATTACKER-WALLET')",
          [sweepId],
        )),
        /TRON gas-funding wallet identity is already bound to a different address/,
      );
      await assert.rejects(
        withRole(client, 'anon', '', () => client.query(
          "SELECT public.bind_tron_gas_funding_wallet_identity($1,'worker-e2e','T-SWEEP-DEPOSIT','T-ATTACKER-WALLET')",
          [sweepId],
        )),
        /permission denied/,
      );
      await client.query(
        "INSERT INTO public.custody_signer_operations(operation_id,user_id,network_code,asset_code,operation_type,source_address,destination_address,amount_base_units,expires_at,kyt_screening_id) VALUES ($1,NULL,'TRC20','TRX','GAS_FUNDING','T-GAS-HOT-WALLET','T-SWEEP-DEPOSIT','1234567',now()+interval '5 minutes',$2)",
        ['gas-' + sweepId,sweepKyt.rows[0].id],
      );
      await assert.rejects(
        client.query(
          "INSERT INTO public.custody_signer_operations(operation_id,user_id,network_code,asset_code,operation_type,source_address,destination_address,amount_base_units,expires_at,kyt_screening_id) VALUES ($1,NULL,'TRC20','TRX','GAS_FUNDING','T-ATTACKER-WALLET','T-SWEEP-DEPOSIT','1234567',now()+interval '5 minutes',$2)",
          ['gas-tampered-' + sweepId,sweepKyt.rows[0].id],
        ),
        /CUSTODY_SIGNER_KYT_GATE_FAILED/,
      );

      // TRON resource delegation and undelegation are tied to the exact
      // pool/receiver/amount row and its allowed authoritative source state.
      await pool.query(
        "INSERT INTO public.resource_delegation_operations(sweep_id,pool_address,receiver_address,delegated_amount_sun,status) VALUES ($1,'T-TRON-RESOURCE-POOL','T-TRON-RESOURCE-RECEIVER',555000,'PENDING')",
        [sweepId],
      );
      await client.query(
        "INSERT INTO public.custody_signer_operations(operation_id,user_id,network_code,asset_code,operation_type,source_address,destination_address,amount_base_units,expires_at,kyt_screening_id) VALUES ($1,NULL,'TRC20','TRX','RESOURCE_DELEGATION','T-TRON-RESOURCE-POOL','T-TRON-RESOURCE-RECEIVER','555000',now()+interval '5 minutes',$2)",
        ['del-' + sweepId,sweepKyt.rows[0].id],
      );
      await assert.rejects(
        client.query(
          "INSERT INTO public.custody_signer_operations(operation_id,user_id,network_code,asset_code,operation_type,source_address,destination_address,amount_base_units,expires_at,kyt_screening_id) VALUES ($1,NULL,'TRC20','TRX','RESOURCE_DELEGATION','T-TRON-RESOURCE-POOL','T-ATTACKER-RECEIVER','555000',now()+interval '5 minutes',$2)",
          ['del-tampered-' + sweepId,sweepKyt.rows[0].id],
        ),
        /CUSTODY_SIGNER_KYT_GATE_FAILED/,
      );
      await pool.query("UPDATE public.resource_delegation_operations SET status='DELEGATED' WHERE sweep_id=$1",[sweepId]);
      await pool.query("UPDATE public.sweep_operations SET status='BROADCASTED' WHERE id=$1",[sweepId]);
      await client.query(
        "INSERT INTO public.custody_signer_operations(operation_id,user_id,network_code,asset_code,operation_type,source_address,destination_address,amount_base_units,expires_at,kyt_screening_id) VALUES ($1,NULL,'TRC20','TRX','RESOURCE_UNDELEGATION','T-TRON-RESOURCE-POOL','T-TRON-RESOURCE-RECEIVER','555000',now()+interval '5 minutes',$2)",
        ['undel-' + sweepId,sweepKyt.rows[0].id],
      );

      // A crash after the service-role wallet bind but before signing leaves a
      // TRON RECOVERY_REQUIRED row with no nonce/signed bytes/hash. The canonical
      // claim RPC must resume only with the original wallet and immutable amount.
      await pool.query(
        "UPDATE public.sweep_operations SET status='GAS_FUNDING',worker_id='worker-recovery',lease_expires_at=now()+interval '5 minutes' WHERE id=$1",
        [sweepId],
      );
      await pool.query(
        "UPDATE public.gas_funding_operations SET status='RECOVERY_REQUIRED',worker_id='worker-e2e',nonce=NULL,tx_hash=NULL,signed_tx_hex=NULL WHERE sweep_id=$1",
        [sweepId],
      );
      const recoveredGasClaim = await withRole(client, 'service_role', '', () => client.query(
        "SELECT public.claim_gas_funding_operation($1,'T-SWEEP-DEPOSIT','TRC20',1.234567,'worker-recovery') AS result",
        [sweepId],
      ));
      assert.equal(recoveredGasClaim.rows[0].result.success, true);
      assert.equal(recoveredGasClaim.rows[0].result.status, 'PENDING');
      const recoveredGasIdentity = await pool.query(
        "SELECT status,worker_id,funding_wallet_address,amount_allocated,nonce,tx_hash,signed_tx_hex FROM public.gas_funding_operations WHERE sweep_id=$1",
        [sweepId],
      );
      assert.deepEqual(recoveredGasIdentity.rows[0], {
        status: 'PENDING',
        worker_id: 'worker-recovery',
        funding_wallet_address: 'T-GAS-HOT-WALLET',
        amount_allocated: '1.234567',
        nonce: null,
        tx_hash: null,
        signed_tx_hex: null,
      });
      await assert.rejects(
        withRole(client, 'service_role', '', () => client.query(
          "SELECT public.claim_gas_funding_operation($1,'T-SWEEP-DEPOSIT','TRC20',1.5,'worker-recovery')",
          [sweepId],
        )),
        /Gas-funding amount is immutable after nonce allocation or TRON wallet binding/,
      );

      // A stale sweep lease cannot bind a funding wallet or authorize signing,
      // even when the previously approved deposit KYT record remains fresh.
      await pool.query("UPDATE public.sweep_operations SET status='GAS_FUNDING',lease_expires_at=now()-interval '1 second' WHERE id=$1",[sweepId]);
      await assert.rejects(
        withRole(client, 'service_role', '', () => client.query(
          "SELECT public.bind_tron_gas_funding_wallet_identity($1,'worker-e2e','T-SWEEP-DEPOSIT','T-GAS-HOT-WALLET')",
          [sweepId],
        )),
        /Active TRON gas-funding sweep lease and exact deposit address are required/,
      );
      await assert.rejects(
        client.query(
          "INSERT INTO public.custody_signer_operations(operation_id,user_id,network_code,asset_code,operation_type,source_address,destination_address,amount_base_units,expires_at,kyt_screening_id) VALUES ($1,NULL,'TRC20','TRX','GAS_FUNDING','T-GAS-HOT-WALLET','T-SWEEP-DEPOSIT','1234567',now()+interval '5 minutes',$2)",
          ['gas-' + sweepId,sweepKyt.rows[0].id],
        ),
        /CUSTODY_SIGNER_KYT_GATE_FAILED/,
      );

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
      const blockHashB = 'b'.repeat(64);
      await withRole(client, 'service_role', '', () => client.query(
        "INSERT INTO public.onchain_kyt_screenings(operation_type,operation_id,user_id,direction,network_code,asset_code,counterparty_addresses,tx_hash,provider_name,decision,canonical_outcome,screening_reference,transaction_screening_reference,transaction_risk_score,transaction_risk_level,transaction_decision,transaction_block_number,transaction_focus_address,block_hash,raw_response_sha256,policy_version,provider_contract_version,warnings,partial_evidence,deprecated_endpoint_detected,expires_at,evaluated_at) VALUES ('deposit',$1,$2,'deposit','TRC20','USDT',ARRAY[$3],$4,'publicaml','APPROVED','APPROVED','req-tx-b','req-tx-b',0,'low','allow',82896095,'T-DEST-B',$5,$6,'publicaml-policy-test-v1','publicaml-contract-test-v1',ARRAY[]::text[],false,false,now()+interval '5 minutes',now())",
        [depositB,userA,'TWrongSender1111111111111111111111111111',txB,blockHashB,'b'.repeat(64)],
      ));
      await pool.query("UPDATE public.onchain_deposits SET confirmation_worker_id='worker-lease-b',confirmation_lease_expires_at=now()+interval '5 minutes' WHERE id=$1",[depositB]);
      await withRole(client, 'service_role', '', () => client.query(
        "SELECT public.bind_pending_deposit_block_identity($1,'worker-lease-b',$2,'TRC20',0,82896095,$3)",
        [depositB,txB,blockHashB],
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
      const blockHashE = 'e'.repeat(64);
      await withRole(client, 'service_role', '', () => client.query(
        "INSERT INTO public.onchain_kyt_screenings(operation_type,operation_id,user_id,direction,network_code,asset_code,counterparty_addresses,tx_hash,provider_name,decision,canonical_outcome,screening_reference,transaction_screening_reference,transaction_risk_score,transaction_risk_level,transaction_decision,transaction_block_number,transaction_focus_address,block_hash,raw_response_sha256,policy_version,provider_contract_version,warnings,partial_evidence,deprecated_endpoint_detected,expires_at,evaluated_at) VALUES ('deposit',$1,$2,'deposit','TRC20','USDT',ARRAY[$3],$4,'publicaml','APPROVED','APPROVED','req-tx-e','req-tx-e',0,'low','allow',82896095,'T-DEST-E',$5,$6,'publicaml-policy-test-v1','publicaml-contract-test-v1',ARRAY[]::text[],false,false,now()+interval '5 minutes',now())",
        [depositE,userA,sourceA,'0x' + 'e'.repeat(64),blockHashE,'e'.repeat(64)],
      ));
      await pool.query("UPDATE public.onchain_deposits SET confirmation_worker_id='worker-lease-e',confirmation_lease_expires_at=now()+interval '5 minutes' WHERE id=$1",[depositE]);
      await withRole(client, 'service_role', '', () => client.query(
        "SELECT public.bind_pending_deposit_block_identity($1,'worker-lease-e',$2,'TRC20',0,82896095,$3)",
        [depositE,'0x' + 'e'.repeat(64),blockHashE],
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
      const blockHashG = '9'.repeat(64);
      await withRole(client, 'service_role', '', () => client.query(
        "INSERT INTO public.onchain_kyt_screenings(operation_type,operation_id,user_id,direction,network_code,asset_code,counterparty_addresses,tx_hash,provider_name,decision,canonical_outcome,screening_reference,transaction_screening_reference,transaction_risk_score,transaction_risk_level,transaction_decision,transaction_block_number,transaction_focus_address,block_hash,raw_response_sha256,policy_version,provider_contract_version,warnings,partial_evidence,deprecated_endpoint_detected,expires_at,evaluated_at) VALUES ('deposit',$1,$2,'deposit','TRC20','USDT',ARRAY[$3],$4,'publicaml','APPROVED','APPROVED','req-tx-g','req-tx-g',0,'low','allow',82896095,'T-DEST-G',$5,$6,'publicaml-policy-test-v1','publicaml-contract-test-v1',ARRAY[]::text[],false,false,now()+interval '5 minutes',now())",
        [depositG,userA,sourceA,txG,blockHashG,'9'.repeat(64)],
      ));
      await pool.query("UPDATE public.onchain_deposits SET confirmation_worker_id='worker-lease-g',confirmation_lease_expires_at=now()+interval '5 minutes' WHERE id=$1",[depositG]);
      await withRole(client, 'service_role', '', () => client.query(
        "SELECT public.bind_pending_deposit_block_identity($1,'worker-lease-g',$2,'TRC20',0,82896095,$3)",
        [depositG,txG,blockHashG],
      ));
      await assert.rejects(
        client.query("UPDATE public.onchain_deposits SET status='CONFIRMED' WHERE id=$1", [depositG]),
        /ONCHAIN_KYT_APPROVAL_REQUIRED/,
      );

      // Warning-bearing evidence is never a clean approval, even when the
      // provider's risk fields say low and its transaction verdict says allow.
      const blockHashH = '8'.repeat(64);
      await withRole(client, 'service_role', '', () => client.query(
        "INSERT INTO public.onchain_kyt_screenings(operation_type,operation_id,user_id,direction,network_code,asset_code,counterparty_addresses,tx_hash,provider_name,decision,canonical_outcome,screening_reference,transaction_screening_reference,transaction_risk_score,transaction_risk_level,transaction_decision,transaction_block_number,transaction_focus_address,block_hash,raw_response_sha256,policy_version,provider_contract_version,warnings,partial_evidence,deprecated_endpoint_detected,expires_at,evaluated_at) VALUES ('deposit',$1,$2,'deposit','TRC20','USDT',ARRAY[$3],$4,'publicaml','APPROVED','APPROVED','req-warning-h','req-tx-warning-h',0,'low','allow',82896095,'T-DEST-H',$5,$6,'publicaml-policy-test-v1','publicaml-contract-test-v1',ARRAY['upstream_graph_partial'],false,false,now()+interval '5 minutes',now())",
        [depositH,userA,sourceA,txH,blockHashH,'8'.repeat(64)],
      ));
      await pool.query(
        "UPDATE public.onchain_deposits SET confirmation_worker_id='worker-lease-h',confirmation_lease_expires_at=now()+interval '5 minutes' WHERE id=$1",
        [depositH],
      );
      const bindH = await withRole(client, 'service_role', '', () => client.query(
        "SELECT public.bind_pending_deposit_block_identity($1,'worker-lease-h',$2,'TRC20',0,82896095,$3) AS result",
        [depositH,txH,blockHashH],
      ));
      assert.equal(bindH.rows[0].result.success, true);
      await assert.rejects(
        client.query("UPDATE public.onchain_deposits SET status='CONFIRMED' WHERE id=$1", [depositH]),
        /ONCHAIN_KYT_APPROVAL_REQUIRED/,
      );

      // Partial provider graphs are rejected independently of the warnings array.
      const blockHashI = '7'.repeat(64);
      await withRole(client, 'service_role', '', () => client.query(
        "INSERT INTO public.onchain_kyt_screenings(operation_type,operation_id,user_id,direction,network_code,asset_code,counterparty_addresses,tx_hash,provider_name,decision,canonical_outcome,screening_reference,transaction_screening_reference,transaction_risk_score,transaction_risk_level,transaction_decision,transaction_block_number,transaction_focus_address,block_hash,raw_response_sha256,policy_version,provider_contract_version,warnings,partial_evidence,deprecated_endpoint_detected,expires_at,evaluated_at) VALUES ('deposit',$1,$2,'deposit','TRC20','USDT',ARRAY[$3],$4,'publicaml','APPROVED','APPROVED','req-partial-i','req-tx-partial-i',0,'low','allow',82896095,'T-DEST-I',$5,$6,'publicaml-policy-test-v1','publicaml-contract-test-v1',ARRAY[]::text[],true,false,now()+interval '5 minutes',now())",
        [depositI,userA,sourceA,txI,blockHashI,'7'.repeat(64)],
      ));
      await pool.query(
        "UPDATE public.onchain_deposits SET confirmation_worker_id='worker-lease-i',confirmation_lease_expires_at=now()+interval '5 minutes' WHERE id=$1",
        [depositI],
      );
      const bindI = await withRole(client, 'service_role', '', () => client.query(
        "SELECT public.bind_pending_deposit_block_identity($1,'worker-lease-i',$2,'TRC20',0,82896095,$3) AS result",
        [depositI,txI,blockHashI],
      ));
      assert.equal(bindI.rows[0].result.success, true);
      await assert.rejects(
        client.query("UPDATE public.onchain_deposits SET status='CONFIRMED' WHERE id=$1", [depositI]),
        /ONCHAIN_KYT_APPROVAL_REQUIRED/,
      );

      // The exact, recent, complete, warning-free approval permits this pending
      // deposit only after its verified canonical block hash has been bound.
      const blockHashA = 'a'.repeat(64);
      await withRole(client, 'service_role', '', () => client.query(
        "INSERT INTO public.onchain_kyt_screenings(operation_type,operation_id,user_id,direction,network_code,asset_code,counterparty_addresses,tx_hash,provider_name,decision,reason_codes,screening_reference,transaction_screening_reference,transaction_risk_score,transaction_risk_level,transaction_decision,transaction_block_number,transaction_focus_address,block_hash,raw_response_sha256,policy_version,provider_contract_version,warnings,partial_evidence,deprecated_endpoint_detected,expires_at,evaluated_at) VALUES ('deposit',$1,$2,'deposit','TRC20','USDT',ARRAY[$3],$4,'publicaml','APPROVED',ARRAY['KYT_CLEAR'],'req-test-1','req-tx-1',0,'low','allow',82896095,'T-DEST-A',$5,$6,'publicaml-policy-test-v1','publicaml-contract-test-v1',ARRAY[]::text[],false,false,now()+interval '5 minutes',now())",
        [depositA,userA,sourceA,txA,blockHashA,'a'.repeat(64)],
      ));
      await pool.query(
        "UPDATE public.onchain_deposits SET confirmation_worker_id='worker-lease-a',confirmation_lease_expires_at=now()+interval '5 minutes' WHERE id=$1",
        [depositA],
      );
      const bindA = await withRole(client, 'service_role', '', () => client.query(
        "SELECT public.bind_pending_deposit_block_identity($1,'worker-lease-a',$2,'TRC20',0,82896095,$3) AS result",
        [depositA,txA,blockHashA],
      ));
      assert.equal(bindA.rows[0].result.success, true);
      await assert.rejects(
        withRole(client, 'service_role', '', () => client.query(
          "SELECT public.bind_pending_deposit_block_identity($1,'worker-lease-a',$2,'TRC20',0,82896095,$3)",
          [depositA,txA,'b'.repeat(64)],
        )),
        /DEPOSIT_BLOCK_IDENTITY_CONFLICT/,
      );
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
      const blockHashF = 'f'.repeat(64);
      await withRole(client, 'service_role', '', () => client.query(
        "INSERT INTO public.onchain_kyt_screenings(operation_type,operation_id,user_id,direction,network_code,asset_code,counterparty_addresses,tx_hash,provider_name,decision,transaction_screening_reference,transaction_risk_score,transaction_risk_level,transaction_decision,transaction_block_number,transaction_focus_address,block_hash,raw_response_sha256,policy_version,provider_contract_version,warnings,partial_evidence,deprecated_endpoint_detected,expires_at,evaluated_at) VALUES ('deposit',$1,$2,'deposit','BTC','BTC',ARRAY[$3,$4],$5,'publicaml','APPROVED','req-tx-btc',0,'low','allow',900000,'bc1qdestination000000000000000000000000000',$6,$7,'publicaml-policy-test-v1','publicaml-contract-test-v1',ARRAY[]::text[],false,false,now()+interval '5 minutes',now())",
        [depositF,userA,'bc1qsource1111111111111111111111111111111111',sourceB,txF,blockHashF,'f'.repeat(64)],
      ));
      await pool.query(
        "UPDATE public.onchain_deposits SET confirmation_worker_id='worker-lease-f',confirmation_lease_expires_at=now()+interval '5 minutes' WHERE id=$1",
        [depositF],
      );
      const bindF = await withRole(client, 'service_role', '', () => client.query(
        "SELECT public.bind_pending_deposit_block_identity($1,'worker-lease-f',$2,'BTC',0,900000,$3) AS result",
        [depositF,txF,blockHashF],
      ));
      assert.equal(bindF.rows[0].result.success, true);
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
