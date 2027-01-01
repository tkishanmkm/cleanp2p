import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const profileMigration = readFileSync('supabase/migrations/20261108190000_empty_profile_trigger_search_paths.sql', 'utf8');
const profilePreflight = readFileSync('supabase/tests/profile_trigger_search_path_preflight.sql', 'utf8');
const financeMigration = readFileSync('supabase/migrations/20261107160000_restrict_legacy_financial_mutation_helpers.sql', 'utf8');
const financePreflight = readFileSync('supabase/tests/legacy_financial_mutation_helper_acl_preflight.sql', 'utf8');
const tradeMigration = readFileSync('supabase/migrations/20261107180000_restrict_legacy_trade_kyc_helper_execution.sql', 'utf8');
const tradePreflight = readFileSync('supabase/tests/legacy_trade_kyc_helper_acl_preflight.sql', 'utf8');
const diditMigration = readFileSync('supabase/migrations/20261108001000_retire_legacy_didit_kyc_status_writer.sql', 'utf8');
const depositPreflight = readFileSync('supabase/tests/deposit_credit_rpc_acl_preflight.sql', 'utf8');
const tradeDepsPreflight = readFileSync('supabase/tests/trade_dependency_search_path_preflight.sql', 'utf8');
const diditRoute = readFileSync('src/app/api/webhooks/didit/route.ts', 'utf8');

test('profile/KYC/trigger search paths are emptied without changing bodies, owners, SECURITY DEFINER or ACLs', () => {
  assert.match(profileMigration, /ALTER FUNCTION %s SET search_path TO %L/);
  assert.match(profileMigration, /v_owner_after IS DISTINCT FROM v_owner_before/);
  assert.match(profileMigration, /v_acl_after IS DISTINCT FROM v_acl_before/);
  assert.match(profileMigration, /v_source_after IS DISTINCT FROM v_source_before/);
  assert.match(profileMigration, /'public\.check_kyc_review_timeout\(uuid\)'/);
  assert.match(profileMigration, /'public\.handle_new_user\(\)'/);
  assert.match(profileMigration, /v_config_after IS DISTINCT FROM ARRAY\['search_path=""'\]/);
  assert.match(profilePreflight, /public\.get_user_remaining_buy_allowance\(uuid\)', false/);
  assert.match(profilePreflight, /public\.handle_new_user_wallets\(\)', false/);
  assert.match(profilePreflight, /ARRAY\['search_path=""'\]/);
});

test('legacy financial helper ACL retirement retains the historical two-caller preflight and current four-caller postflight', () => {
  for (const helper of ['admin_adjust_balance', 'ensure_user_balance_wallet', 'mark_gas_funded', 'mark_swept', 'record_platform_ledger_entry']) {
    assert.ok(financeMigration.includes("'" + helper + "'"), 'historical migration must retire ' + helper);
    assert.ok(financePreflight.includes("'" + helper + "'"), 'current preflight must inspect ' + helper);
  }
  assert.match(financeMigration, /v_caller_count <> 2/);
  assert.match(financeMigration, /REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role/);
  assert.match(financeMigration, /execute_internal_transfer\(uuid,text,text,numeric,text\)/);
  assert.match(financePreflight, /admin_settle_support_dispute_split_atomic/);
  assert.match(financePreflight, /complete_onchain_withdrawal/);
  assert.match(financePreflight, /process_failed_withdrawal/);
  assert.match(financePreflight, /release_trade_escrow/);
  assert.match(financePreflight, /v_callers IS DISTINCT FROM ARRAY/);
  assert.match(financePreflight, /caller\.prosecdef IS NOT TRUE/);
  assert.match(financePreflight, /caller\.proconfig/);
  assert.match(financePreflight, /Only the reviewed postgres-owned SECURITY DEFINER settlement callers/);
  assert.match(financePreflight, /has_function_privilege\('service_role',v_ledger,'EXECUTE'\)/);
  assert.match(financePreflight, /execute_internal_transfer\(uuid,text,text,numeric,text\)/);
});

test('legacy trade/KYC helper execution is retired while canonical escrow creation remains available', () => {
  assert.match(tradeMigration, /v_primary_trade regprocedure/);
  assert.match(tradeMigration, /public\.initiate_trade_with_escrow/);
  assert.match(tradeMigration, /public\.execute_internal_transfer/);
  assert.match(tradeMigration, /public\.get_user_kyc_tier\(uuid\)/);
  assert.match(tradeMigration, /public\.get_user_cumulative_buy_volume\(uuid\)/);
  assert.match(tradeMigration, /REVOKE ALL ON FUNCTION public\.initiate_p2p_trade/);
  assert.match(tradeMigration, /REVOKE ALL ON FUNCTION public\.get_user_kyc_tier/);
  assert.match(tradeMigration, /GRANT EXECUTE ON FUNCTION public\.initiate_trade_with_escrow[\s\S]*TO authenticated, service_role, postgres/);
  assert.match(tradePreflight, /initiate_p2p_trade/);
  assert.match(tradePreflight, /get_user_kyc_tier/);
});

test('legacy Didit writer is retired and the signed-event webhook chain remains the application entry point', () => {
  assert.match(diditMigration, /claim_didit_webhook_event/);
  assert.match(diditMigration, /apply_didit_webhook_state/);
  assert.match(diditMigration, /finish_didit_webhook_event/);
  assert.match(diditMigration, /REVOKE ALL ON FUNCTION public\.sync_didit_kyc_status[\s\S]*FROM PUBLIC, anon, authenticated, service_role/);
  assert.match(diditRoute, /claim_didit_webhook_event/);
  assert.match(diditRoute, /apply_didit_webhook_state/);
  assert.match(diditRoute, /finish_didit_webhook_event/);
  assert.doesNotMatch(diditRoute, /sync_didit_kyc_status/);
});

test('trade dependency and raw deposit-credit preflights preserve postgres/service-role boundaries', () => {
  assert.match(tradeDepsPreflight, /search_path=""'/);
  assert.match(tradeDepsPreflight, /public\.get_user_kyc_tier\(uuid\)', false/);
  assert.match(tradeDepsPreflight, /public\.get_user_cumulative_buy_volume\(uuid\)', false/);
  assert.match(depositPreflight, /process_deposit_atomic/);
  assert.match(depositPreflight, /process_deposit_atomic_with_lease/);
  assert.match(depositPreflight, /has_function_privilege\('service_role'/);
});
