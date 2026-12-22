import { ethers } from 'ethers';
import { parsePlainDecimalParts } from '@/lib/security/bounded-amount';

export interface TronTransferEvent {
  event_name?: string;
  transaction_id?: string;
  event_index?: number | string;
  block_number?: number | string;
  contract_address?: string;
  result?: { to?: string; from?: string; value?: string | number };
}

function strictNonNegativeInteger(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }
  if (typeof value !== 'string' || value.length === 0 || value.length > 16) return null;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 48 || code > 57) return null;
  }
  if (value.length > 1 && value.charCodeAt(0) === 48) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function amountUnits(value: string | number): bigint | null {
  const text = String(value).trim();
  const parts = parsePlainDecimalParts(text, { maxLength: 128, maxDecimals: 6 });
  if (!parts || (text.includes('.') && parts.fraction.length === 0)) return null;
  try {
    const units = ethers.parseUnits(text, 6);
    return units > 0n ? units : null;
  } catch {
    return null;
  }
}

/** Match one exact confirmed TRC20 Transfer event to the pending deposit identity. */
export function verifyTronTransferEvent(input: {
  txHash: string;
  destinationAddress: string;
  expectedAmount: string | number;
  outputIndex: number;
  tokenContract: string;
  blockNumber: number;
  events: unknown;
}): { fromAddress?: string } | null {
  const { txHash, destinationAddress, expectedAmount, outputIndex, tokenContract, blockNumber, events } = input;
  const expected = amountUnits(expectedAmount);
  if (!/^[a-fA-F0-9]{64}$/.test(txHash) ||
      !destinationAddress || !tokenContract ||
      !Number.isSafeInteger(outputIndex) || outputIndex < 0 ||
      !Number.isSafeInteger(blockNumber) || blockNumber <= 0 ||
      expected === null || !events || typeof events !== 'object' ||
      !Array.isArray((events as any).data)) return null;

  const matches = ((events as any).data as TronTransferEvent[]).filter((event) => {
    if (!event || event.event_name !== 'Transfer' ||
        typeof event.transaction_id !== 'string' ||
        event.transaction_id.toLowerCase() !== txHash.toLowerCase() ||
        strictNonNegativeInteger(event.event_index) !== outputIndex ||
        strictNonNegativeInteger(event.block_number) !== blockNumber ||
        event.contract_address !== tokenContract ||
        event.result?.to !== destinationAddress ||
        typeof event.result?.value !== 'string' ||
        event.result.value.length === 0 || event.result.value.length > 78) return false;
    for (let index = 0; index < event.result.value.length; index += 1) {
      const code = event.result.value.charCodeAt(index);
      if (code < 48 || code > 57) return false;
    }
    try { return BigInt(event.result.value) === expected; } catch { return false; }
  });
  if (matches.length !== 1) return null;
  return { fromAddress: matches[0].result?.from };
}
