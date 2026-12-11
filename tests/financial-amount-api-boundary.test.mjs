import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (name) => readFileSync(name, 'utf8');
const transfer = read('src/app/api/wallet/transfer/route.ts');
const tradeInitiate = read('src/app/api/trades/initiate/route.ts');
const tradeCreate = read('src/app/api/trades/create/route.ts');
const tradeRoute = read('src/app/api/trades/route.ts');
const p2pOrderCreate = read('src/app/api/p2p/orders/create/route.ts');
const transferDialog = read('src/components/wallets/transfer-dialog.tsx');
const withdrawDialog = read('src/components/wallets/withdraw-dialog.tsx');
const tradeModal = read('src/components/p2p/trade-initiation-modal.tsx');
const types = read('src/lib/types.ts');
const bannedWithdrawal = read('src/app/api/user/banned-withdrawal/route.ts');
const adminBalanceRoute = read('src/app/api/admin/users/[userId]/balance/route.ts');
const adminAdjustmentService = read('src/lib/admin-balance-adjustment.ts');
const walletDeposit = read('src/app/api/wallet/deposit/route.ts');
const chainIngest = read('src/app/api/internal/chain-ingest/route.ts');

test('internal transfer API rejects numbers and uses strict decimal strings', () => {
  assert.match(transfer, /parseStrictDecimalAmount\(value,\s*\{\s*maxDecimals:\s*8/);
  assert.doesNotMatch(transfer, /expandNumberToPlainDecimal/);
  assert.doesNotMatch(transfer, /typeof value === 'number'/);
});

test('trade APIs validate decimal strings before sending exact text to numeric RPCs', () => {
  for (const source of [tradeInitiate, tradeCreate, tradeRoute, p2pOrderCreate]) {
    assert.match(source, /parseStrictDecimalAmount/);
    assert.match(source, /INVALID_AMOUNT_PRECISION/);
    assert.match(source, /p_crypto_amount:\s*cryptoDecimal/);
    assert.match(source, /p_fiat_amount:\s*fiatDecimal/);
    assert.doesNotMatch(source, /Number\(rawCrypto\)/);
    assert.doesNotMatch(source, /Number\(crypto_amount\)/);
  }
});

test('browser trade and transfer clients preserve validated decimal text in request payloads', () => {
  assert.match(transferDialog, /amount:\s*exactTransferAmount\.decimal/);
  assert.doesNotMatch(transferDialog, /amount:\s*values\.amount/);
  assert.match(withdrawDialog, /amount:\s*values\.amount/);
  assert.match(tradeModal, /cryptoAmount:\s*exactCryptoAmount\.decimal/);
  assert.match(tradeModal, /fiatAmount:\s*exactFiatAmount\.decimal/);
  assert.doesNotMatch(tradeModal, /cryptoAmount,\s*\n\s*fiatAmount,/);
  assert.match(types, /interface InitiateTradePayload\s*\{[\s\S]*cryptoAmount:\s*string;[\s\S]*fiatAmount:\s*string;/);
});

test('banned-account final withdrawal keeps the exact canonical numeric string', () => {
  assert.match(bannedWithdrawal, /parseStrictDecimalAmount\(rawBalance/);
  assert.match(bannedWithdrawal, /amount:\s*exactBalance\.decimal/);
  assert.doesNotMatch(bannedWithdrawal, /Number\(assetRow\?\.balance/);
  assert.doesNotMatch(bannedWithdrawal, /typeof assetRow\?\.balance === 'number'/);
});

test('administrator balance adjustment accepts only strict decimal strings', () => {
  assert.match(adminBalanceRoute, /parseStrictDecimalAmount\(body\.amount/);
  assert.match(adminBalanceRoute, /amount:\s*parsedAmount\.decimal/);
  assert.match(adminAdjustmentService, /parseStrictDecimalAmount\(input\.amount/);
  assert.match(adminAdjustmentService, /p_amount:\s*exactAmount\.decimal/);
  assert.doesNotMatch(adminBalanceRoute, /typeof body\.amount === 'number'/);
});

test('deposit and internal chain-ingest use exact BigInt decimal validation', () => {
  for (const source of [walletDeposit, chainIngest]) {
    assert.match(source, /parseExactPositiveDecimalString/);
    assert.doesNotMatch(source, /function parsePositiveDecimalAmount/);
    assert.doesNotMatch(source, /const text = value\.trim\(\)/);
    assert.match(source, /rules\.decimals|parseExactPositiveDecimalString\(amount, decimals\)/);
  }
});
