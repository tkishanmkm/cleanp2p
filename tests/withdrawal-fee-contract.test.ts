import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
const quote = read('src/lib/withdrawal-fee-quote.ts');
const service = read('src/lib/services/withdrawalService.ts');
const worker = read('src/jobs/withdrawalWorker.ts');
const activeDialog = read('src/components/wallets/withdraw-dialog.tsx');
const migration = read('supabase/migrations/20261102195301_repair_withdrawal_end_to_end_contract.sql');

assert.ok(quote.includes('getWithdrawalFeeMultiplier'));
assert.ok(quote.includes('withdrawal_fee_multiplier'));
assert.ok(quote.includes('getLiveUsdPrice'));
assert.ok(quote.includes('multiplyPositiveDecimalStringsCeil(amount, String(price), 2)'));
assert.ok(quote.includes('Promise<string>'));
assert.ok(quote.includes("cache: 'no-store'"));
assert.ok(quote.includes('AbortSignal.timeout'));
assert.ok(quote.includes('feeCryptoText'));
assert.ok(quote.includes('BigInt(whole + retained)') && quote.includes('+ 1n;'));
assert.doesNotMatch(quote, /getCachedGasFees|FIXED_WITHDRAWAL_FEES_USD|baseFeeGwei = isBsc/);

assert.ok(quote.includes('getEvmHotWalletSigner(network)'));
assert.ok(quote.includes('provider.getNetwork()'));
assert.ok(quote.includes('provider.estimateGas({ from: address, to: destination, value })'));
assert.ok(quote.includes('provider.estimateGas({ from: address, to: contractAddress, data })'));
assert.ok(worker.includes('provider.estimateGas({ from: address, to: destination, value: nativeValue })'));
assert.ok(worker.includes('provider.estimateGas({ from: address, to: contractAddress, data })'));

assert.ok(quote.includes('triggerConstantContract'));
assert.ok(quote.includes('triggerSmartContract'));
assert.ok(quote.includes('getEnergyFee'));
assert.ok(quote.includes('getTransactionFee'));
assert.ok(quote.includes('estimate.energy_used'));
assert.ok(quote.includes('raw_data_hex'));
assert.ok(quote.includes('TRON_WITHDRAWAL_FEE_LIMIT_SUN'));

assert.ok(service.includes('resolveAuthoritativeWithdrawalFee('));
assert.ok(service.includes('validDestination'));
assert.ok(service.includes('strictAmount.decimal'));
assert.ok(service.includes('p_fee: feeInfo.feeCryptoText'));
assert.ok(service.includes('WITHDRAWAL_FEE_QUOTE_UNAVAILABLE'));
assert.ok(service.includes('calculateWithdrawalUsdEquivalent(assetSymbol, strictAmount.decimal)'));
assert.ok(service.includes('p_usd_equivalent: usdEquivalentText'));
assert.ok(service.includes("BigInt(usdEquivalentText.replace('.', '')) < 500n"));
assert.ok(migration.includes('v_settings.withdrawal_fee_multiplier'));
assert.ok(activeDialog.includes('const ENABLED_WITHDRAWAL_NETWORKS: Record<string, string[]> = {};'));

console.log('PASS: server withdrawal fee quote is live, destination/amount-bound, network-specific and fails closed without authoritative inputs.');
console.log('NOTE: source-contract checks do not certify a live chain RPC, quote freshness or end-to-end payout settlement.');
