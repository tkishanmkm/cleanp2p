/**
 * Retired direct hot-wallet transfer helper.
 *
 * Direct sends bypass the durable signed-payload record, payout-intent binding,
 * worker lease, nonce incident tracking and canonical settlement proof. Use the
 * canonical lease-fenced worker only.
 */
export async function executeHotWalletWithdrawal(
  _toAddress: string,
  _amountUnits: string,
  _tokenContractAddress: string,
  _decimals: number = 6
): Promise<string> {
  throw new Error('DIRECT_HOT_WALLET_TRANSFER_DISABLED: use the canonical lease-fenced payout workflow.');
}
