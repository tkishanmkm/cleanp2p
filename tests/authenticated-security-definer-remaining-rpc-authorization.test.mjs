import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const snapshot = JSON.parse(readFileSync(
  'docs/production/nine-authenticated-rpc-live-snapshot-20261215.json',
  'utf8'
));

const EXPECTED = {
  'create_buy_ad_atomic(text,text,text,numeric,numeric,numeric,text,numeric,text[],integer,text,text,text,text[],text[],text[],integer,boolean,boolean)': {
    hash: '507706cc3b4693699691b4ef595657e3',
    acl: '{postgres=X/postgres,authenticated=X/postgres}',
    service: false,
  },
  'create_sell_ad_atomic(text,text,text,numeric,numeric,numeric,text,numeric,text[],integer,text,text,text,text[],text[],text[],integer,boolean,boolean)': {
    hash: 'd3d589a4d52dbce7259266525e50c0aa',
    acl: '{postgres=X/postgres,authenticated=X/postgres}',
    service: false,
  },
  'enforce_and_list_device_sessions()': {
    hash: 'd0f6a29fb67ef3e77651a5980b14b032',
    acl: '{postgres=X/postgres,authenticated=X/postgres}',
    service: false,
  },
  'is_admin()': {
    hash: 'dfbffe48418ca825bdcd881768f94cb4',
    acl: '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}',
    service: true,
  },
  'raise_trade_dispute(uuid,uuid,text)': {
    hash: '1310502bd67f593c1578b2e8273cbdef',
    acl: '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}',
    service: true,
  },
  'record_ad_offline_open_attempt(text,text)': {
    hash: '6199f9b3c3e7cbe83c2a9238e026938d',
    acl: '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}',
    service: true,
  },
  'revoke_device_session(uuid)': {
    hash: '332242c1dcbf868272ad8ce561b40330',
    acl: '{postgres=X/postgres,authenticated=X/postgres}',
    service: false,
  },
  'set_my_presence(boolean)': {
    hash: '889bb3c4c2b4c56ac357e5a76f47cb93',
    acl: '{postgres=X/postgres,authenticated=X/postgres}',
    service: false,
  },
  'verify_admin_login(uuid,uuid)': {
    hash: '2d81a05ee1d380984d178b677373ddc6',
    acl: '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}',
    service: true,
  },
};

function getFunction(signature) {
  const found = snapshot.functions.find((entry) => entry.signature === signature);
  assert.ok(found, 'missing live production snapshot for ' + signature);
  return found;
}

test('all nine remaining authenticated SECURITY DEFINER RPCs retain their audited identity and grants', () => {
  assert.equal(snapshot.function_count, 9);
  assert.equal(snapshot.functions.length, 9);

  for (const [signature, expected] of Object.entries(EXPECTED)) {
    const fn = getFunction(signature);
    assert.equal(fn.source_md5, expected.hash, signature + ': production source fingerprint');
    assert.equal(fn.owner, 'postgres', signature + ': owner');
    assert.equal(fn.security_definer, true, signature + ': SECURITY DEFINER');
    assert.deepEqual(fn.settings, ['search_path=""'], signature + ': empty search_path');
    assert.equal(fn.acl, expected.acl, signature + ': exact ACL');
    assert.equal(fn.anon_execute, false, signature + ': anon cannot execute');
    assert.equal(fn.public_execute, false, signature + ': PUBLIC cannot execute');
    assert.equal(fn.authenticated_execute, true, signature + ': authenticated permission');
    assert.equal(fn.service_execute, expected.service, signature + ': service-role permission');
  }
});

test('BUY and SELL ad creation are caller-bound and reject held, frozen or inactive profiles', () => {
  for (const name of ['create_buy_ad_atomic(', 'create_sell_ad_atomic(']) {
    const fn = snapshot.functions.find((entry) => entry.signature.startsWith(name));
    assert.ok(fn, 'missing ' + name);
    const sql = fn.definition;

    assert.match(sql, /v_actor UUID := auth\.uid\(\)/i);
    assert.match(sql, /auth\.role\(\) IS DISTINCT FROM 'authenticated'/i);
    assert.match(sql, /public\.is_first_login_ready\(v_actor\)/i);
    assert.match(sql, /p\.status::TEXT AS status/i);
    assert.match(sql, /p\.account_status::TEXT AS account_status/i);
    assert.match(sql, /COALESCE\(p\.is_banned, FALSE\)/i);
    assert.match(sql, /COALESCE\(p\.is_restricted, FALSE\)/i);
    assert.match(sql, /COALESCE\(p\.is_suspended, FALSE\)/i);
    assert.match(sql, /COALESCE\(p\.is_on_hold, FALSE\)/i);
    assert.match(sql, /COALESCE\(p\.is_emergency_frozen, FALSE\)/i);
    assert.match(sql, /COALESCE\(p\.is_minor_restricted, FALSE\)/i);
    assert.match(sql, /status[\s\S]{0,900}IS DISTINCT FROM 'active'/i);
    assert.match(sql, /account_status[\s\S]{0,900}IS DISTINCT FROM 'active'/i);
    assert.match(sql, /WHERE p\.id = v_actor[\s\S]{0,80}FOR UPDATE/i);
    assert.match(sql, /v_active_count >= 10/i);
  }
});

test('device-session RPCs operate only on the authenticated user and current JWT session', () => {
  const enforce = getFunction('enforce_and_list_device_sessions()').definition;
  assert.match(enforce, /v_user_id uuid := auth\.uid\(\)/i);
  assert.match(enforce, /auth\.jwt\(\) ->> 'session_id'/i);
  assert.match(enforce, /WHERE id = v_current_session_id[\s\S]{0,100}user_id = v_user_id/i);
  assert.match(enforce, /Current session is no longer active/i);
  assert.match(enforce, /DELETE FROM auth\.sessions[\s\S]{0,120}WHERE user_id = v_user_id/i);
  assert.match(enforce, /session_rank > 3/i);

  const revoke = getFunction('revoke_device_session(uuid)').definition;
  assert.match(revoke, /v_user_id uuid := auth\.uid\(\)/i);
  assert.match(revoke, /auth\.jwt\(\) ->> 'session_id'/i);
  assert.match(revoke, /p_session_id = v_current_session_id/i);
  assert.match(revoke, /DELETE FROM auth\.sessions[\s\S]{0,180}user_id = v_user_id[\s\S]{0,80}id <> v_current_session_id/i);

  const presence = getFunction('set_my_presence(boolean)').definition;
  assert.match(presence, /auth\.role\(\)[\s\S]{0,80}'authenticated'/i);
  assert.match(presence, /v_user_id uuid := auth\.uid\(\)/i);
  assert.match(presence, /UPDATE public\.profiles[\s\S]{0,180}WHERE id = v_user_id/i);
  assert.match(presence, /IF NOT FOUND THEN/i);
});

test('trade dispute and offline ad-opening calls are bound to the caller and protected by row locks', () => {
  const dispute = getFunction('raise_trade_dispute(uuid,uuid,text)').definition;
  assert.match(dispute, /v_auth_uid UUID := auth\.uid\(\)/i);
  assert.match(dispute, /p_user_id <> v_auth_uid/i);
  assert.match(dispute, /v_is_buyer[\s\S]{0,180}buyer_id/i);
  assert.match(dispute, /v_is_seller[\s\S]{0,180}seller_id/i);
  assert.match(dispute, /public\.is_active_admin_identity\(v_caller_id\)/i);
  assert.match(dispute, /FROM public\.trades[\s\S]{0,120}FOR UPDATE/i);
  assert.match(dispute, /'escrow_locked'[\s\S]{0,80}'paid'/i);
  assert.match(dispute, /multiple open dispute cases/i);
  assert.match(dispute, /Cannot dispute completed\/released trade/i);

  const offline = getFunction('record_ad_offline_open_attempt(text,text)').definition;
  assert.match(offline, /v_buyer_id uuid := auth\.uid\(\)/i);
  assert.match(offline, /public\.is_first_login_ready\(v_buyer_id\)/i);
  assert.match(offline, /v_buyer_is_on_hold/i);
  assert.match(offline, /v_buyer_is_emergency_frozen/i);
  assert.match(offline, /v_buyer_is_minor_restricted/i);
  assert.match(offline, /v_buyer_profile_status[\s\S]{0,500}<> 'active'/i);
  assert.match(offline, /t\.buyer_id = v_buyer_id::text OR t\.seller_id = v_buyer_id::text/i);
  assert.match(offline, /FOR UPDATE/i);
  assert.match(offline, /pg_advisory_xact_lock/i);
});

test('admin helper and admin-login verification use the canonical active-admin identity', () => {
  const isAdmin = getFunction('is_admin()').definition;
  assert.match(isAdmin, /auth\.role\(\) = 'service_role'/i);
  assert.match(isAdmin, /public\.is_active_admin_identity\(auth\.uid\(\)\)/i);

  const verify = getFunction('verify_admin_login(uuid,uuid)').definition;
  assert.match(verify, /auth\.uid\(\)/i);
  assert.match(verify, /p_user_uuid <> v_auth_uid/i);
  assert.match(verify, /user_uuid <> v_auth_uid/i);
  assert.match(verify, /coalesce\(p\.is_on_hold, false\)/i);
  assert.match(verify, /coalesce\(p\.is_emergency_frozen, false\)/i);
  assert.match(verify, /coalesce\(p\.is_minor_restricted, false\)/i);
  assert.match(verify, /lower\(coalesce\(p\.status::text, ''\)\) <> 'active'/i);
  assert.match(verify, /public\.is_active_admin_identity\(v_uid\)/i);
});
