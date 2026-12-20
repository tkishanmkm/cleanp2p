import { PG17_BIN_DIR, pg17Binary } from "./pg17-runtime.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

const INITDB_BIN = pg17Binary('initdb');
const POSTGRES_BIN = pg17Binary('postgres');
const PG_ISREADY_BIN = pg17Binary('pg_isready');
const HAS_PG17 = existsSync(INITDB_BIN) && existsSync(PG_ISREADY_BIN);
const IS_ADMINISTRATOR = process.platform === 'win32' && (() => {
  try {
    const groups = execFileSync('whoami.exe', ['/groups', '/fo', 'csv'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    return groups.split(/\r?\n/).some((line) => /S-1-5-32-544/i.test(line) && !/deny only/i.test(line) && /Enabled group/i.test(line));
  } catch { return false; }
})();
const SKIP_REASON = !HAS_PG17 ? `PostgreSQL 17 local binaries are unavailable at ${PG17_BIN_DIR}.` : IS_ADMINISTRATOR ? 'Run under a standard non-admin Windows identity.' : false;

async function withRole(client, role, fn) {
  await client.query('BEGIN');
  try {
    await client.query("SELECT set_config('request.jwt.claim.role', $1, true)", [role]);
    await client.query(`SET LOCAL ROLE ${role}`);
    const result = await fn();
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

test('disposable PostgreSQL 17 denies exportable signer values through the exposed custody RPC while preserving Supabase-managed Vault grants', { skip: SKIP_REASON }, async () => {
  const clusterDir = mkdtempSync(join(tmpdir(), 'wayones-vault-deny-pg17-'));
  const port = 62500 + (process.pid % 500);
  const host = '127.0.0.1';
  let pgProc = null;
  let startupError = '';
  let pool = new pg.Pool({ host, port, user: 'bootstrap', database: 'postgres' });
  const migrationPath = join(process.cwd(), 'supabase/migrations/20261218122211_deny_exportable_custody_vault_secret_reads.sql');
  try {
    execFileSync(INITDB_BIN, ['-D', clusterDir, '-U', 'bootstrap', '-A', 'trust', '--encoding=UTF8', '--locale=C'], { stdio: 'ignore' });
    pgProc = spawn(POSTGRES_BIN, ['-D', clusterDir, '-p', String(port), '-h', host, ...(process.platform === 'win32' ? [] : ['-k', clusterDir])], { stdio: ['ignore', 'ignore', 'pipe'] });
    pgProc.stderr?.setEncoding('utf8');
    pgProc.stderr?.on('data', (chunk) => { startupError += chunk; });
    let ready = false;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (pgProc.exitCode !== null) break;
      try { execFileSync(PG_ISREADY_BIN, ['-h', host, '-p', String(port), '-U', 'bootstrap'], { stdio: 'ignore' }); ready = true; break; }
      catch { await new Promise((resolve) => setTimeout(resolve, 250)); }
    }
    assert.ok(ready, 'Disposable PostgreSQL did not start: ' + startupError);

    await pool.query([
      'CREATE ROLE anon NOLOGIN;',
      'CREATE ROLE authenticated NOLOGIN;',
      'CREATE ROLE service_role NOLOGIN BYPASSRLS;',
      'CREATE ROLE supabase_admin NOLOGIN;',
      'GRANT CREATE ON DATABASE postgres TO supabase_admin;',
      'CREATE ROLE postgres LOGIN CREATEDB CREATEROLE BYPASSRLS;',
      'GRANT CREATE ON SCHEMA public TO postgres;',
      'CREATE SCHEMA auth;',
      'GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role, postgres;',
      "CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT current_setting('request.jwt.claim.role', true) $$;",
      'SET ROLE supabase_admin;',
      'CREATE SCHEMA vault;',
      'GRANT USAGE ON SCHEMA vault TO service_role;',
      'GRANT USAGE ON SCHEMA vault TO postgres WITH GRANT OPTION;',
      'CREATE TABLE vault.secrets (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, secret text);',
      'CREATE TABLE vault.decrypted_secrets (name text PRIMARY KEY, decrypted_secret text);',
      'GRANT SELECT, DELETE ON vault.secrets, vault.decrypted_secrets TO service_role;',
      'GRANT SELECT, DELETE ON vault.secrets, vault.decrypted_secrets TO postgres WITH GRANT OPTION;',
      "CREATE FUNCTION vault._crypto_aead_det_decrypt(bytea,bytea,bigint,bytea,bytea) RETURNS bytea LANGUAGE sql AS $$ SELECT NULL::bytea $$;",
      "CREATE FUNCTION vault.create_secret(text,text,text,uuid) RETURNS uuid LANGUAGE sql AS $$ SELECT '00000000-0000-0000-0000-000000000001'::uuid $$;",
      "CREATE FUNCTION vault.update_secret(uuid,text,text,text,uuid) RETURNS void LANGUAGE plpgsql AS $$ BEGIN RETURN; END $$;",
      'REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA vault FROM PUBLIC;',
      'GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA vault TO service_role;',
      'GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA vault TO postgres WITH GRANT OPTION;',
      "INSERT INTO vault.decrypted_secrets(name,decrypted_secret) VALUES ('wayones_deposit_hd_mnemonic','TEST_ONLY_MOCK_MNEMONIC_NOT_A_REAL_SECRET'),('wayones_evm_hot_wallet_private_key','TEST_ONLY_MOCK_EVM_KEY'),('wayones_tron_hot_wallet_private_key','TEST_ONLY_MOCK_TRON_KEY'),('wayones_btc_hot_wallet_private_key','TEST_ONLY_MOCK_BTC_KEY'),('wayones_ltc_hot_wallet_private_key','TEST_ONLY_MOCK_LTC_KEY'),('wayones_evm_hot_wallet_address','0x1111111111111111111111111111111111111111'),('wayones_tron_hot_wallet_address','TTestOnlyPublicAddress1234567890'),('wayones_btc_hot_wallet_address','bc1qtestonlypublicaddress'),('wayones_ltc_hot_wallet_address','ltc1qtestonlypublicaddress'),('wayones_tron_api_key','TEST_ONLY_PUBLIC_API_CREDENTIAL');",
      'RESET ROLE;',
      'SET ROLE postgres;',
      'CREATE OR REPLACE FUNCTION public.get_wallet_custody_vault_secret(p_secret_name text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO \'\' AS $function$ DECLARE v_secret_name text; v_match_count bigint; v_secret_value text; BEGIN IF auth.role() IS DISTINCT FROM \'service_role\' AND current_setting(\'role\', true) IS DISTINCT FROM \'service_role\' THEN RAISE EXCEPTION \'Service role required\' USING ERRCODE = \'42501\'; END IF; v_secret_name := NULLIF(pg_catalog.btrim(p_secret_name), \'\'); IF v_secret_name IS NULL OR v_secret_name NOT IN (\'wayones_deposit_hd_mnemonic\',\'wayones_evm_hot_wallet_private_key\',\'wayones_tron_hot_wallet_private_key\',\'wayones_btc_hot_wallet_private_key\',\'wayones_ltc_hot_wallet_private_key\',\'wayones_evm_hot_wallet_address\',\'wayones_tron_hot_wallet_address\',\'wayones_btc_hot_wallet_address\',\'wayones_ltc_hot_wallet_address\',\'wayones_tron_api_key\') THEN RAISE EXCEPTION \'Secret name is not on the wallet custody allowlist\' USING ERRCODE = \'42501\'; END IF; SELECT count(*) INTO v_match_count FROM vault.decrypted_secrets AS ds WHERE ds.name=v_secret_name; IF v_match_count>1 THEN RAISE EXCEPTION \'Ambiguous duplicate custody secret record detected\' USING ERRCODE = \'42501\'; END IF; SELECT NULLIF(pg_catalog.btrim(ds.decrypted_secret), \'\') INTO v_secret_value FROM vault.decrypted_secrets AS ds WHERE ds.name=v_secret_name LIMIT 1; RETURN v_secret_value; END; $function$;',
      'REVOKE ALL ON FUNCTION public.get_wallet_custody_vault_secret(text) FROM PUBLIC, anon, authenticated, service_role;',
      'GRANT EXECUTE ON FUNCTION public.get_wallet_custody_vault_secret(text) TO service_role;',
      'RESET ROLE;',
    ].join('\n'));

    const baselineClient = await pool.connect();
    try {
      const baseline = await withRole(
        baselineClient,
        'service_role',
        () => baselineClient.query("SELECT public.get_wallet_custody_vault_secret('wayones_evm_hot_wallet_private_key') AS secret_value"),
      );
      assert.equal(baseline.rows[0].secret_value, 'TEST_ONLY_MOCK_EVM_KEY');

      const directRead = await withRole(
        baselineClient,
        'service_role',
        () => baselineClient.query(
          "SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='wayones_evm_hot_wallet_private_key'",
        ),
      );
      assert.equal(directRead.rows[0].decrypted_secret, 'TEST_ONLY_MOCK_EVM_KEY');

      const directDelete = await withRole(
        baselineClient,
        'service_role',
        () => baselineClient.query('DELETE FROM vault.secrets WHERE false'),
      );
      assert.equal(directDelete.rowCount, 0);
      const baselineFunctionPrivileges = await baselineClient.query(
        "SELECT has_function_privilege('service_role','vault._crypto_aead_det_decrypt(bytea,bytea,bigint,bytea,bytea)','EXECUTE') AS decrypt_exec, has_function_privilege('service_role','vault.create_secret(text,text,text,uuid)','EXECUTE') AS create_exec, has_function_privilege('service_role','vault.update_secret(uuid,text,text,text,uuid)','EXECUTE') AS update_exec"
      );
      assert.deepEqual(baselineFunctionPrivileges.rows[0], { decrypt_exec: true, create_exec: true, update_exec: true });
    } finally {
      baselineClient.release();
    }
    const before = await pool.query("SELECT p.prosecdef, p.proconfig, pg_get_userbyid(p.proowner) AS owner FROM pg_proc p WHERE p.oid='public.get_wallet_custody_vault_secret(text)'::regprocedure");
    assert.equal(before.rows[0].owner, 'postgres');
    assert.equal(before.rows[0].prosecdef, true);
    assert.ok(before.rows[0].proconfig.includes('search_path=""'));

    const vaultOwners = await pool.query(
      "SELECT pg_get_userbyid(n.nspowner) AS schema_owner, (SELECT pg_get_userbyid(c.relowner) FROM pg_class c JOIN pg_namespace cn ON cn.oid=c.relnamespace WHERE cn.nspname='vault' AND c.relname='secrets') AS secrets_owner FROM pg_namespace n WHERE n.nspname='vault'"
    );
    assert.deepEqual(vaultOwners.rows[0], { schema_owner: 'supabase_admin', secrets_owner: 'supabase_admin' });

    // The production migration connection is postgres, not the bootstrap superuser.
    await pool.end();
    pool = new pg.Pool({ host, port, user: 'postgres', database: 'postgres' });
    const migrationRole = await pool.query(
      "SELECT rolsuper, rolbypassrls, rolcreaterole FROM pg_roles WHERE rolname='postgres'",
    );
    assert.equal(migrationRole.rows[0].rolsuper, false);
    assert.equal(migrationRole.rows[0].rolbypassrls, true);
    assert.equal(migrationRole.rows[0].rolcreaterole, true);

    const migration = readFileSync(migrationPath, 'utf8');
    await pool.query(migration);
    await pool.query(migration); // exact idempotent re-application

    // Use the disposable bootstrap superuser only to emulate PostgREST role switching.
    await pool.end();
    pool = new pg.Pool({ host, port, user: 'bootstrap', database: 'postgres' });

    const privateNames = [
      'wayones_deposit_hd_mnemonic',
      'wayones_evm_hot_wallet_private_key',
      'wayones_tron_hot_wallet_private_key',
      'wayones_btc_hot_wallet_private_key',
      'wayones_ltc_hot_wallet_private_key',
    ];
    const client = await pool.connect();
    try {
      for (const name of privateNames) {
        await assert.rejects(
          () => withRole(client, 'service_role', () => client.query('SELECT public.get_wallet_custody_vault_secret($1)', [name])),
          (error) => error?.code === '42501' && String(error.message).includes('CUSTODY_EXPORTABLE_SIGNING_DISABLED'),
          `service_role must not retrieve ${name}`,
        );
      }

      // Supabase-managed Vault grants are issued by supabase_admin and cannot
      // be revoked by the project postgres role. Assert they remain as documented;
      // the only Data API exposure to custody values is the guarded public RPC.
      const managedGrantFlags = await client.query(
        "SELECT has_schema_privilege('service_role','vault','USAGE') AS vault_usage, has_table_privilege('service_role','vault.decrypted_secrets','SELECT') AS decrypted_select, has_table_privilege('service_role','vault.secrets','DELETE') AS secrets_delete"
      );
      assert.deepEqual(managedGrantFlags.rows[0], {
        vault_usage: true,
        decrypted_select: true,
        secrets_delete: true,
      });

      const allowed = await withRole(client, 'service_role', async () => client.query(
        "SELECT public.get_wallet_custody_vault_secret('wayones_evm_hot_wallet_address') AS address, public.get_wallet_custody_vault_secret('wayones_tron_api_key') AS api_key"
      ));
      assert.equal(allowed.rows[0].address, '0x1111111111111111111111111111111111111111');
      assert.equal(allowed.rows[0].api_key, 'TEST_ONLY_PUBLIC_API_CREDENTIAL');
      await assert.rejects(() => withRole(client, 'anon', () => client.query("SELECT public.get_wallet_custody_vault_secret('wayones_evm_hot_wallet_address')")), /permission denied/i);
      await assert.rejects(() => withRole(client, 'authenticated', () => client.query("SELECT public.get_wallet_custody_vault_secret('wayones_evm_hot_wallet_address')")), /permission denied/i);
    } finally { client.release(); }

    const after = await pool.query(
      "SELECT p.prosecdef, p.proconfig, pg_get_userbyid(p.proowner) AS owner, pg_get_functiondef(p.oid) AS definition, has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_exec, has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec, has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_exec, has_schema_privilege('service_role','vault','USAGE') AS vault_usage, has_table_privilege('service_role','vault.secrets','SELECT') AS secrets_select, has_table_privilege('service_role','vault.secrets','DELETE') AS secrets_delete, has_table_privilege('service_role','vault.decrypted_secrets','SELECT') AS decrypted_select, has_table_privilege('service_role','vault.decrypted_secrets','DELETE') AS decrypted_delete, has_function_privilege('service_role','vault._crypto_aead_det_decrypt(bytea,bytea,bigint,bytea,bytea)','EXECUTE') AS decrypt_exec, has_function_privilege('service_role','vault.create_secret(text,text,text,uuid)','EXECUTE') AS create_exec, has_function_privilege('service_role','vault.update_secret(uuid,text,text,text,uuid)','EXECUTE') AS update_exec FROM pg_proc p WHERE p.oid='public.get_wallet_custody_vault_secret(text)'::regprocedure"
    );
    assert.equal(after.rows[0].owner, 'postgres');
    assert.equal(after.rows[0].prosecdef, true);
    assert.ok(after.rows[0].proconfig.includes('search_path=""'));
    assert.equal(after.rows[0].service_exec, true);
    assert.equal(after.rows[0].anon_exec, false);
    assert.equal(after.rows[0].authenticated_exec, false);
    // Supabase-managed grants are intentionally preserved; revoking them as
    // postgres is a no-op because supabase_admin is their original grantor.
    assert.equal(after.rows[0].vault_usage, true);
    assert.equal(after.rows[0].secrets_select, true);
    assert.equal(after.rows[0].secrets_delete, true);
    assert.equal(after.rows[0].decrypted_select, true);
    assert.equal(after.rows[0].decrypted_delete, true);
    assert.equal(after.rows[0].decrypt_exec, true);
    assert.equal(after.rows[0].create_exec, true);
    assert.equal(after.rows[0].update_exec, true);
    assert.match(after.rows[0].definition, /CUSTODY_EXPORTABLE_SIGNING_DISABLED/);
    assert.match(after.rows[0].definition, /wayones_tron_api_key/);
  } finally {
    await pool.end();
    if (pgProc && pgProc.exitCode === null) {
      pgProc.kill();
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    rmSync(clusterDir, { recursive: true, force: true });
  }
});
