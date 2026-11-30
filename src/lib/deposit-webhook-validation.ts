import { ethers } from 'ethers';

export function parsePositiveBlockNumber(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : undefined;
  }
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (/^0x[0-9a-f]+$/i.test(text)) {
    const parsed = Number.parseInt(text, 16);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
  }
  if (/^\d{1,16}$/.test(text)) {
    const parsed = Number(text);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
  }
  return undefined;
}

export function isValidDestinationForNetwork(network: string, address: string): boolean {
  if (network === 'ETH' || network === 'ERC20' || network === 'BEP20') {
    return ethers.isAddress(address);
  }
  if (network === 'TRC20') {
    return /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(address);
  }
  return false;
}

export function isSuppliedTokenContractValid(
  network: string,
  expectedContract: string | null,
  suppliedContract: unknown
): boolean {
  if (suppliedContract === undefined || suppliedContract === null) return true;
  if (typeof suppliedContract !== 'string') return false;
  const trimmed = suppliedContract.trim();
  if (!trimmed) return true;
  if (!expectedContract) return false;
  if (network === 'TRC20') {
    return trimmed === expectedContract;
  }
  return trimmed.toLowerCase() === expectedContract.toLowerCase();
}
