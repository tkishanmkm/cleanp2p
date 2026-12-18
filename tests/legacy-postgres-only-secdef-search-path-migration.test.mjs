import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const sql=readFileSync('docs/production/legacy-postgres-only-secdef-search-path-hardening.sql','utf8');
const signatures=[
'public.acquire_withdrawal_worker_lock()',
'public.credit_confirmed_deposit(character varying,integer,character varying,uuid,character varying,numeric)',
'public.execute_wallet_transfer(uuid,uuid,text,numeric,numeric,text)',
'public.ingest_and_credit_deposit(text,integer,text,text,numeric,text,integer)',
'public.process_user_deposit(uuid,text,numeric,text,text,text,text)',
'public.process_user_deposit(uuid,text,text,text,numeric,text)',
'public.release_withdrawal_worker_lock()',
'public.reserve_utxos_for_sweep(uuid,text,jsonb,integer)',
];

test('legacy search-path migration pins all eight exact function signatures',()=>{
  for(const signature of signatures) assert.ok(sql.includes("'" + signature + "'"),'Missing '+signature);
  assert.equal((sql.match(/SET search_path = pg_catalog;/g)||[]).length,8);
});

test('legacy search-path migration guards owner, source fingerprint, and service-only ACL invariants',()=>{
  assert.match(sql,/pg_get_userbyid\(p\.proowner\)/);
  assert.match(sql,/p\.prosecdef/);
  assert.match(sql,/md5\(p\.prosrc\)/);
  assert.match(sql,/v_expected_hash/);
  assert.match(sql,/v_acl IS DISTINCT FROM '\{postgres=X\/postgres\}'/);
  assert.match(sql,/has_function_privilege\('anon'/);
  assert.match(sql,/has_function_privilege\('authenticated'/);
  assert.match(sql,/has_function_privilege\('service_role'/);
  assert.match(sql,/a\.grantee=0 AND a\.privilege_type='EXECUTE'/);
  assert.match(sql,/v_config IS DISTINCT FROM ARRAY\['search_path=pg_catalog'\]::text\[\]/);
});
