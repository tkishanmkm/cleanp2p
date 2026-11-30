/**
 * Retired legacy withdrawal processor.
 *
 * All payouts must use src/jobs/withdrawalWorker.ts, which requires a current
 * database worker lease, durable signed transaction bytes, payout-intent
 * binding and canonical settlement/refund evidence. These exports remain only
 * to return a safe migration error to any stale internal caller.
 */
function legacyPayoutDisabled(): Error {
  return new Error('LEGACY_DIRECT_WITHDRAWAL_DISABLED: use the lease-fenced withdrawalWorker pipeline.');
}

export interface WithdrawalTask {
  id: string;
  user_id: string;
  destination_address: string;
  amount: string | number;
  asset_symbol: string;
  network: string;
}

export interface WithdrawalRecord {
  id: string;
  user_id: string;
  wallet_id: string;
  asset_code: string;
  network_code: string;
  destination_address: string;
  amount: number;
  network_fee: number;
  status: string;
  txid?: string | null;
  broadcast_attempts?: number;
  broadcast_error?: string | null;
  created_at: string;
  updated_at: string;
}

export interface BroadcastResult {
  id: string;
  assetCode: string;
  networkCode: string;
  destinationAddress: string;
  amount: number;
  success: boolean;
  txid?: string;
  error?: string;
  attempts: number;
}

export interface ProcessWithdrawalsSummary {
  processedCount: number;
  successful: number;
  failed: number;
  details: BroadcastResult[];
}

export async function processTronWithdrawalOnChain(
  _withdrawal: WithdrawalTask,
  _tronPrivateKeyHex?: string
): Promise<string> {
  throw legacyPayoutDisabled();
}

export async function processBtcWithdrawalOnChain(
  _withdrawal: WithdrawalTask,
  _btcPrivateKeyHex?: string
): Promise<string> {
  throw legacyPayoutDisabled();
}

export async function processLtcWithdrawalOnChain(
  _withdrawal: WithdrawalTask,
  _ltcPrivateKeyHex?: string
): Promise<string> {
  throw legacyPayoutDisabled();
}

export async function processEvmWithdrawalOnChain(
  _withdrawal: WithdrawalTask,
  _privateKeyHex: string,
  _rpcUrl: string
): Promise<string> {
  throw legacyPayoutDisabled();
}

export async function signAndBroadcast(
  _withdrawal: WithdrawalRecord
): Promise<string> {
  throw legacyPayoutDisabled();
}

export async function processPendingWithdrawals(
  _limit: number = 20
): Promise<ProcessWithdrawalsSummary> {
  throw legacyPayoutDisabled();
}
