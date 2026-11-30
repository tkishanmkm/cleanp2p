import test from 'node:test';
import assert from 'node:assert/strict';
import {
  processTronWithdrawalOnChain,
  processBtcWithdrawalOnChain,
  processLtcWithdrawalOnChain,
  processEvmWithdrawalOnChain,
  signAndBroadcast,
  processPendingWithdrawals,
} from '../src/lib/withdrawal-processor';
import { executeHotWalletWithdrawal } from '../src/lib/wallets/evmWithdrawal';

const task = {
  id: '00000000-0000-4000-8000-000000000001',
  user_id: '00000000-0000-4000-8000-000000000002',
  destination_address: '0x0000000000000000000000000000000000000001',
  amount: '1',
  asset_symbol: 'USDT',
  network: 'ERC20',
};
const record = {
  id: task.id,
  user_id: task.user_id,
  wallet_id: task.id,
  asset_code: 'USDT',
  network_code: 'ERC20',
  destination_address: task.destination_address,
  amount: 1,
  network_fee: 0,
  status: 'approved',
  created_at: new Date(0).toISOString(),
  updated_at: new Date(0).toISOString(),
};

test('all retired chain-specific payout signers reject before accessing keys or networks', async () => {
  await assert.rejects(() => processTronWithdrawalOnChain(task, 'user-supplied-key'), /LEGACY_DIRECT_WITHDRAWAL_DISABLED/);
  await assert.rejects(() => processBtcWithdrawalOnChain(task, 'user-supplied-key'), /LEGACY_DIRECT_WITHDRAWAL_DISABLED/);
  await assert.rejects(() => processLtcWithdrawalOnChain(task, 'user-supplied-key'), /LEGACY_DIRECT_WITHDRAWAL_DISABLED/);
  await assert.rejects(() => processEvmWithdrawalOnChain(task, 'user-supplied-key', 'https://invalid.example'), /LEGACY_DIRECT_WITHDRAWAL_DISABLED/);
});

test('retired withdrawal router and batch queue runner reject without querying pending withdrawals', async () => {
  await assert.rejects(() => signAndBroadcast(record), /LEGACY_DIRECT_WITHDRAWAL_DISABLED/);
  await assert.rejects(() => processPendingWithdrawals(1), /LEGACY_DIRECT_WITHDRAWAL_DISABLED/);
});

test('direct EVM hot-wallet transfer helper rejects before network or key access', async () => {
  await assert.rejects(
    () => executeHotWalletWithdrawal(
      task.destination_address,
      '1',
      '0x0000000000000000000000000000000000000002',
      6,
    ),
    /DIRECT_HOT_WALLET_TRANSFER_DISABLED/,
  );
});
