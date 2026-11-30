import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(path, 'utf8');

const helper = read('src/lib/idempotency-client.ts');
const tradeModal = read('src/components/p2p/trade-initiation-modal.tsx');
const legacyTradePage = read('src/app/trade/initiate/[adId]/page.tsx');
const adDetail = read('src/app/ad/[adId]/AdDetailClient.tsx');
const transferDialog = read('src/components/wallets/transfer-dialog.tsx');
const transferPage = read('src/app/(dashboard)/transfer/page.tsx');
const walletTransfer = read('src/lib/wallet.ts');
const walletApi = read('src/lib/wallet-api.ts');
const tradeAction = read('src/app/ad/actions.ts');
const tradeInitiateApi = read('src/app/api/trades/initiate/route.ts');
const tradeCreateApi = read('src/app/api/trades/create/route.ts');
const p2pOrderApi = read('src/app/api/p2p/orders/create/route.ts');
const transferApi = read('src/app/api/wallet/transfer/route.ts');
const transferValidator = read('src/lib/transfer-rpc-validation.ts');
const withdrawalIdempotencyStore = read('src/lib/withdrawal-idempotency-store.ts');
const offlineMigration = read('supabase/migrations/20261128202240_restore_ad_offline_open_attempt_contract.sql');

test('shared browser key helper hashes sensitive intent and rotates only when intent changes', () => {
  assert.match(helper, /crypto\.subtle\.digest\('SHA-256'/);
  assert.match(helper, /sessionStorage\.getItem/);
  assert.match(helper, /fingerprintHash === fingerprintHash/);
  assert.match(helper, /storage\.setItem/);
  assert.match(helper, /stored\.key === expectedKey/);
  assert.doesNotMatch(helper, /localStorage/);
  assert.doesNotMatch(helper, /JSON\.stringify\(\{\s*fingerprint,/);
});

test('all active P2P browser entry points persist and clear fingerprint-bound keys', () => {
  for (const [name, source, namespace] of [
    ['trade modal', tradeModal, 'pax:idem:v1:trade-modal'],
    ['legacy trade page', legacyTradePage, 'pax:idem:v1:trade-init-page'],
    ['ad detail checkout', adDetail, 'pax:idem:v1:ad-detail'],
    ['transfer dialog', transferDialog, 'pax:idem:v1:transfer-dialog'],
    ['transfer page', transferPage, 'pax:idem:v1:transfer-page'],
  ]) {
    assert.ok(source.includes('getOrCreateSessionIdempotencyKey'), name + ' must persist retry key');
    assert.ok(source.includes('clearSessionIdempotencyKey'), name + ' must clear only after success');
    assert.ok(source.includes(namespace), name + ' must use its own operation namespace');
  }
});

test('trade entry points send canonical decimal strings and fingerprint normalized amounts', () => {
  assert.match(tradeModal, /exactCryptoAmount\.value\.toFixed\(8\)/);
  assert.match(tradeModal, /exactFiatAmount\.value\.toFixed\(2\)/);
  assert.match(tradeModal, /cryptoAmount:\s*exactCryptoAmount\.decimal/);
  assert.match(tradeModal, /fiatAmount:\s*exactFiatAmount\.decimal/);

  assert.match(legacyTradePage, /exactFiatAmount\.value\.toFixed\(2\)/);
  assert.match(legacyTradePage, /exactCryptoAmount\.value\.toFixed\(8\)/);
  assert.match(legacyTradePage, /fiat_amount:\s*exactFiatAmount\.decimal/);
  assert.match(legacyTradePage, /crypto_amount:\s*exactCryptoAmount\.decimal/);

  assert.match(adDetail, /Number\(fiatVal\.toFixed\(2\)\)\.toFixed\(2\)/);
  assert.match(adDetail, /idempotencyKey,\s*$/m);
});

test('transfer entry points use exact amount text and a normalized request fingerprint', () => {
  assert.match(transferDialog, /exactTransferAmount\.value\.toFixed\(8\)/);
  assert.match(transferDialog, /amount:\s*exactTransferAmount\.decimal/);
  assert.match(transferPage, /parsedAmount\.value\.toFixed\(8\)/);
  assert.match(transferPage, /parsedAmount\.decimal/);
  assert.match(walletTransfer, /idempotencyKey:\s*string/);
  assert.match(walletTransfer, /persisted transfer idempotency key is required/i);
});

test('legacy trade wrappers cannot initiate without an explicit persisted idempotency key', () => {
  assert.match(walletApi, /payload\.idempotencyKey/);
  assert.match(walletApi, /Idempotency-Key': idempotencyKey/);
  assert.match(walletApi, /persisted trade idempotency key is required/i);
  assert.match(tradeAction, /idempotencyKey:\s*string/);
  assert.match(tradeAction, /input\.idempotencyKey\.trim\(\)/);
  assert.match(tradeAction, /INVALID_IDEMPOTENCY_KEY/);
});

test('server financial routes all require and forward idempotency keys', () => {
  for (const [name, source] of [
    ['trade initiate API', tradeInitiateApi],
    ['trade create API', tradeCreateApi],
    ['P2P order API', p2pOrderApi],
  ]) {
    assert.match(source, /IDEMPOTENCY_KEY_REQUIRED/, name + ' requires a key');
    assert.match(source, /INVALID_IDEMPOTENCY_KEY/, name + ' validates key syntax');
    assert.match(source, /p_idempotency_key:\s*idempotencyKey|p_idempotency_key:\s*resolvedIdempotencyKey/);
  }
  assert.match(transferApi, /IDEMPOTENCY_KEY_REQUIRED/);
  assert.match(transferApi, /p_idempotency_key:\s*idempotencyKey/);
  assert.match(transferApi, /isValidTransferRpcResponse/);
  assert.match(transferValidator, /idempotent_replay/);
  assert.match(transferValidator, /legacy_fee_model/);
});

test('offline availability replay passes only existing participant trades before current ad checks', () => {
  assert.match(offlineMigration, /v_replay_marker text := '[^']*OFFLINE_ATTEMPT_REPLAY_GUARD/);
  assert.match(offlineMigration, /v_definition := replace\(v_definition, v_ad_lock_marker, v_replay_block \|\| v_ad_lock_marker\)/);
  assert.match(offlineMigration, /t\.idempotency_key = BTRIM\(p_idempotency_key\)/);
  assert.match(offlineMigration, /t\.buyer_id = v_buyer_id::text OR t\.seller_id = v_buyer_id::text/);
  assert.match(offlineMigration, /EXECUTE v_definition/);
  assert.match(offlineMigration, /\$profile_select_new\$;/);
  assert.doesNotMatch(offlineMigration, /v_profile_select_new text := \$profile_select\$[\s\S]*?WHERE p\.id = v_buyer_id;\s*\$profile_select_new\$/);
});

test('withdrawal retry storage hashes intent and clears only the matching successful request', () => {
  assert.match(withdrawalIdempotencyStore, /SHA-256/);
  assert.match(withdrawalIdempotencyStore, /getOrCreatePendingWithdrawalKeyDetails/);
  assert.match(withdrawalIdempotencyStore, /navigator\.locks\.request/);
  assert.match(withdrawalIdempotencyStore, /clearPendingWithdrawalKey/);
  assert.match(withdrawalIdempotencyStore, /readRecord\(storage, storageKey\)\?\.key === expectedKey/);
});
