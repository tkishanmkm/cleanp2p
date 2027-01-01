/**
 * Validate the identity and uniqueness of provider-supplied UTXO outpoints.
 * Duplicate outpoints are rejected rather than silently deduplicated: provider
 * inconsistencies must not alter the value or input count used for signing.
 */
export function assertUniqueUtxoOutpoints<T extends { txid: string; vout: number }>(
  items: readonly T[],
  providerName: string,
): void {
  const seen = new Set<string>();
  for (const item of items) {
    if (
      typeof item.txid !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(item.txid) ||
      !Number.isSafeInteger(item.vout) ||
      item.vout < 0 ||
      item.vout > 0xffffffff
    ) {
      throw new Error(providerName + ' returned an invalid UTXO outpoint.');
    }

    const key = item.txid.toLowerCase() + ':' + item.vout;
    if (seen.has(key)) {
      throw new Error(providerName + ' returned duplicate UTXO outpoint ' + key + '.');
    }
    seen.add(key);
  }
}
