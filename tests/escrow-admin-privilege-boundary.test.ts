import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const root = 'supabase/migrations/';
const cancelSql = readFileSync(root + '20261118135344_harden_cancel_trade_admin_identity.sql', 'utf8');
const paidSql = readFileSync(root + '20261118135402_harden_mark_paid_admin_boundary.sql', 'utf8');
const interventionSql = readFileSync(root + '20261118135356_admin_trade_intervention_atomic.sql', 'utf8');
const disputeSql = readFileSync(root + '20261118135340_secure_dispute_resolution_audit.sql', 'utf8');
const actionRoute = readFileSync('src/app/api/trades/[tradeId]/actions/route.ts', 'utf8');
const sellerRelease = readFileSync('src/app/api/p2p/trade/release/route.ts', 'utf8');
const legacyRelease = readFileSync('src/app/api/p2p/trades/[tradeId]/release/route.ts', 'utf8');
const adminTradeRoute = readFileSync('src/app/api/admin/trades/[tradeId]/route.ts', 'utf8');
const adminDisputeRoute = readFileSync('src/app/api/admin/disputes/resolve/route.ts', 'utf8');

test('authenticated cancellation cannot obtain admin override from user-editable metadata', () => {
  assert.doesNotMatch(cancelSql, /raw_user_meta_data|raw_app_meta_data/);
  assert.match(cancelSql, /public\.profiles AS p/);
  assert.match(cancelSql, /public\.app_admins AS a/);
  assert.match(cancelSql, /p\.is_restricted/);
  assert.match(cancelSql, /IF v_is_admin AND auth\.role\(\) IS DISTINCT FROM 'service_role' THEN\s+v_is_admin := FALSE/);
  assert.match(cancelSql, /GRANT EXECUTE ON FUNCTION public\.cancel_p2p_trade\(UUID, UUID, TEXT\) TO authenticated/);
});

test('browser mark-paid RPC is buyer-only; admin override requires an active server-role identity', () => {
  assert.doesNotMatch(paidSql, /raw_user_meta_data|raw_app_meta_data/);
  assert.match(paidSql, /IF auth\.role\(\) = 'service_role' THEN/);
  assert.match(paidSql, /public\.profiles AS p/);
  assert.match(paidSql, /public\.app_admins AS a/);
  assert.match(paidSql, /IF NOT \(v_is_buyer OR v_is_admin\)/);
});

test('admin escrow intervention is service-only and requires a full active administrator', () => {
  assert.match(interventionSql, /auth\.role\(\) IS DISTINCT FROM 'service_role'/);
  assert.match(interventionSql, /ACTIVE_ADMIN_REQUIRED/);
  assert.match(interventionSql, /v_admin_profile ->> 'is_restricted'/);
  assert.match(interventionSql, /a\.role IN \('admin', 'superadmin'\)/);
  assert.match(interventionSql, /public\.resolve_trade_dispute_with_audit/);
  assert.match(interventionSql, /public\.release_trade_escrow/);
  assert.match(interventionSql, /public\.cancel_p2p_trade/);
  assert.match(interventionSql, /public\.mark_p2p_trade_paid/);
  assert.match(interventionSql, /INSERT INTO public\.admin_audit_logs/);
  assert.match(interventionSql, /GRANT EXECUTE ON FUNCTION public\.admin_intervene_trade_escrow[\s\S]*?TO service_role, postgres/);
  assert.doesNotMatch(interventionSql, /TO authenticated/);
});

test('dispute resolver is service-only and atomically inserts the administrative audit row', () => {
  assert.match(disputeSql, /CREATE OR REPLACE FUNCTION public\.resolve_trade_dispute_with_audit/);
  assert.match(disputeSql, /INSERT INTO public\.admin_audit_logs/);
  assert.match(disputeSql, /ALTER FUNCTION public\.resolve_trade_dispute_with_audit[\s\S]*OWNER TO postgres/);
  assert.match(disputeSql, /REVOKE ALL ON FUNCTION public\.resolve_trade_dispute_with_audit[\s\S]*FROM PUBLIC, anon, authenticated/);
  assert.match(disputeSql, /GRANT EXECUTE ON FUNCTION public\.resolve_trade_dispute_with_audit[\s\S]*TO service_role, postgres/);
  assert.match(disputeSql, /REVOKE ALL ON FUNCTION public\.resolve_trade_dispute\(UUID, TEXT, UUID, UUID\) FROM PUBLIC, anon, authenticated/);
});

test('participant payment and cancellation authenticate the user before service-role RPC calls', () => {
  const post = actionRoute.slice(actionRoute.indexOf('export async function POST'));
  assert.match(post, /const supabase = await createClient\(\)/);
  assert.match(post, /const authResult = bearerToken[\s\S]*supabase\.auth\.getUser/);
  assert.match(post, /const user = authResult\.data\?\.user/);
  assert.match(post, /const adminClient = getSupabaseAdminClient\(\)/);
  const paidStart = post.indexOf("if (action === 'MARK_PAID')");
  const paidEnd = post.indexOf("if (action === 'RELEASE_ESCROW')", paidStart);
  const paid = post.slice(paidStart, paidEnd);
  assert.match(paid, /trade\.buyer_id !== user\.id/);
  assert.match(paid, /adminClient\.rpc\('mark_p2p_trade_paid'/);
  assert.match(paid, /p_caller_id: user\.id/);
  const releaseStart = post.indexOf("if (action === 'RELEASE_ESCROW')");
  const releaseEnd = post.indexOf("if (action === 'CANCEL_TRADE')", releaseStart);
  const release = post.slice(releaseStart, releaseEnd);
  assert.match(release, /user\.user_metadata\?\.role === 'admin'/);
  assert.match(release, /user\.app_metadata\?\.role === 'admin'/);
  assert.match(release, /trade\.seller_id !== user\.id/);
  assert.match(release, /adminClient\.rpc\('release_trade_escrow'/);
  assert.match(release, /p_caller_id: user\.id/);
  const cancelStart = post.indexOf("if (action === 'CANCEL_TRADE')");
  const cancelEnd = post.indexOf("if (action === 'EXPIRE_TRADE')", cancelStart);
  const cancel = post.slice(cancelStart, cancelEnd);
  assert.match(cancel, /trade\.buyer_id !== user\.id && trade\.seller_id !== user\.id/);
  assert.match(cancel, /adminClient\.rpc\('cancel_p2p_trade'/);
  assert.match(cancel, /p_caller_id: user\.id/);
  for (const route of [sellerRelease, legacyRelease]) {
    assert.match(route, /user\.id/);
    assert.match(route, /profileError/);
    assert.match(route, /!sellerProfile/);
    assert.match(route, /verifyUserTotpForSensitiveAction/);
    assert.match(route, /TRADE_DISPUTE_REQUIRES_ADMIN_RESOLUTION|Disputed trades must be resolved/);
  }
});

test('admin trade and dispute routes fail closed before alternate escrow release or refund RPCs', () => {
  assert.match(adminTradeRoute, /verifyServerAdmin\(req,/);
  assert.match(adminTradeRoute, /DISPUTE_ATOMIC_SETTLEMENT_UNVERIFIED/);
  const post = adminTradeRoute.slice(adminTradeRoute.indexOf('export async function POST'));
  assert.ok(post.indexOf('DISPUTE_ATOMIC_SETTLEMENT_UNVERIFIED') < post.indexOf('const supabase = getSupabaseAdminClient()'));
  assert.match(adminDisputeRoute, /verifyServerAdmin\(req\)/);
  assert.match(adminDisputeRoute, /resolveDisputeAtomically\(/);
});
console.log('PASS: participant payment, cancellation, release and administrator settlement use separate verified identity boundaries.');
