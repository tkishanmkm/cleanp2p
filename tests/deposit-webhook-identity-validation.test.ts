import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  isSuppliedTokenContractValid,
  isValidDestinationForNetwork,
  parsePositiveBlockNumber,
} from '../src/lib/deposit-webhook-validation';

const depositWebhook = readFileSync('src/app/api/webhooks/deposit/route.ts', 'utf8');
const alchemyWebhook = readFileSync('src/app/api/webhooks/alchemy/route.ts', 'utf8');
const blockcypherWebhook = readFileSync('src/app/api/webhooks/blockcypher/route.ts', 'utf8');
const litecoinWebhook = readFileSync('src/app/api/webhooks/litecoin/route.ts', 'utf8');
const walletDepositApi = readFileSync('src/app/api/wallet/deposit/route.ts', 'utf8');

test('parsePositiveBlockNumber accepts valid decimal and hex heights and rejects zero or malformed values', () => {
  assert.equal(parsePositiveBlockNumber(19000001), 19000001);
  assert.equal(parsePositiveBlockNumber('19000001'), 19000001);
  assert.equal(parsePositiveBlockNumber('0x10'), 16);
  assert.equal(parsePositiveBlockNumber(0), undefined);
  assert.equal(parsePositiveBlockNumber('0x0'), undefined);
  assert.equal(parsePositiveBlockNumber(-5), undefined);
  assert.equal(parsePositiveBlockNumber('not-a-number'), undefined);
  assert.equal(parsePositiveBlockNumber('123abc'), undefined);
});

test('isValidDestinationForNetwork enforces EVM and TRON address formats', () => {
  assert.equal(
    isValidDestinationForNetwork('ERC20', '0x1111111111111111111111111111111111111111'),
    true,
  );
  assert.equal(
    isValidDestinationForNetwork('ETH', '0x1111111111111111111111111111111111111111'),
    true,
  );
  assert.equal(isValidDestinationForNetwork('ERC20', 'not-an-evm-address'), false);
  assert.equal(
    isValidDestinationForNetwork('TRC20', 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'),
    true,
  );
  assert.equal(
    isValidDestinationForNetwork('TRC20', '0x1111111111111111111111111111111111111111'),
    false,
  );
});

test('isSuppliedTokenContractValid rejects mismatched contracts and any contract on native ETH', () => {
  const erc20Usdt = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
  const trc20Usdt = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';

  assert.equal(isSuppliedTokenContractValid('ERC20', erc20Usdt, undefined), true);
  assert.equal(isSuppliedTokenContractValid('ERC20', erc20Usdt, erc20Usdt.toLowerCase()), true);
  assert.equal(
    isSuppliedTokenContractValid('ERC20', erc20Usdt, '0x000000000000000000000000000000000000dead'),
    false,
  );
  assert.equal(isSuppliedTokenContractValid('TRC20', trc20Usdt, trc20Usdt), true);
  assert.equal(isSuppliedTokenContractValid('TRC20', trc20Usdt, trc20Usdt.toLowerCase()), false);
  assert.equal(isSuppliedTokenContractValid('ETH', null, erc20Usdt), false);
  assert.equal(isSuppliedTokenContractValid('ETH', null, null), true);
});

test('deposit and alchemy webhook routes enforce destination, block height, and token contract validation', () => {
  assert.match(depositWebhook, /isValidDestinationForNetwork\(normNet,\s*destinationAddress\)/);
  assert.match(depositWebhook, /isSuppliedTokenContractValid\(normNet,\s*tokenContract,\s*item\.tokenContract\)/);
  assert.match(depositWebhook, /parsePositiveBlockNumber\(/);
  assert.match(alchemyWebhook, /isValidDestinationForNetwork\('ETH',\s*toAddress\)/);
  assert.match(alchemyWebhook, /isSuppliedTokenContractValid\(normNet,\s*tokenContract,\s*rawContractAddress\)/);
  assert.match(alchemyWebhook, /parsePositiveBlockNumber\(activity\?\.blockNum\)/);
});


test('Alchemy webhook never exposes raw service-role RPC data or exception contents', () => {
  assert.match(alchemyWebhook, /import \{ safeErrorLabel \} from '@\/lib\/security\/safe-log';/);
  assert.match(alchemyWebhook, /errorCode: safeErrorLabel\(err\)/);
  assert.match(alchemyWebhook, /\[Alchemy Webhook\] Processing failed safely\./);
  assert.doesNotMatch(alchemyWebhook, /console\.error\(['"]Webhook processing error:\s*['"],\s*err\)/);
  assert.doesNotMatch(alchemyWebhook, /data:\s*parsedResult\.raw/);
  assert.doesNotMatch(alchemyWebhook, /error:\s*parsedResult\.(?:code|message)/);
  assert.match(alchemyWebhook, /status:\s*parsedResult\.alreadyCredited \? 'already_processed' : 'pending'/);
});

test('all deposit webhooks expose only minimal RPC outcomes and safe failure labels', () => {
  const ingressRoutes = [depositWebhook, alchemyWebhook, blockcypherWebhook, litecoinWebhook];

  for (const source of ingressRoutes) {
    assert.doesNotMatch(source, /(?:result|data):\s*parsedResult\.raw/);
    assert.doesNotMatch(source, /error:\s*parsedResult\.(?:code|message)/);
  }

  assert.match(alchemyWebhook, /errorCode: safeErrorLabel\(err\)/);
  assert.match(depositWebhook, /errorCode: safeErrorLabel\(error\)/);
  assert.match(litecoinWebhook, /errorCode: safeErrorLabel\(err\)/);
  assert.doesNotMatch(alchemyWebhook, /console\.error\(['"]Webhook processing error:/);
  assert.doesNotMatch(litecoinWebhook, /err\.message/);
});


test('authenticated wallet deposit API returns a minimal pending receipt and never echoes raw RPC rows', () => {
  assert.doesNotMatch(walletDepositApi, /return NextResponse\.json\(parsedResult\.raw/);
  assert.doesNotMatch(walletDepositApi, /result:\s*parsedResult\.raw/);
  assert.doesNotMatch(walletDepositApi, /message:\s*parsedResult\.message/);
  assert.doesNotMatch(walletDepositApi, /error:\s*parsedResult\.code/);
  assert.match(walletDepositApi, /status:\s*parsedResult\.alreadyCredited \? 'already_processed' : 'pending'/);
  assert.match(walletDepositApi, /credited:\s*parsedResult\.credited/);
  assert.match(walletDepositApi, /alreadyProcessed:\s*parsedResult\.alreadyCredited/);
  assert.match(walletDepositApi, /errorCode:\s*safeErrorLabel\(err\)/);
  assert.doesNotMatch(walletDepositApi, /console\.error\([^\n]*,\s*err\s*\)/);
});
