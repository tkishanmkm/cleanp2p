export interface DepositAddressOwnerRow {
  user_id: string | null;
  address: string | null;
  is_active?: boolean | null;
  status?: string | null;
}

export interface NormalizedDepositAddress {
  value: string;
  caseInsensitive: boolean;
}

export class DepositAddressOwnershipConflictError extends Error {
  readonly code = 'DEPOSIT_ADDRESS_OWNER_CONFLICT';

  constructor() {
    super('The address is associated with more than one account. Support review is required.');
    this.name = 'DepositAddressOwnershipConflictError';
  }
}

/**
 * EVM hex and valid-case Bech32 addresses are canonicalized case-insensitively.
 * TRON Base58 and other Base58-style addresses retain exact case. This checks
 * Bech32's alphabet/case rules, not its checksum; chain ingestion must validate
 * the checksum before treating an address as a deposit destination.
 */
export function normalizeDepositAddressForLookup(
  input: unknown
): NormalizedDepositAddress | null {
  if (typeof input !== 'string') return null;

  const value = input.trim();
  if (value.length > 128) return null;

  if (/^0x[0-9a-fA-F]{40}$/.test(value)) {
    return { value: value.toLowerCase(), caseInsensitive: true };
  }

  const bech32Hrp = /^(bc1|tb1|bcrt1|ltc1)/i;
  if (bech32Hrp.test(value)) {
    const hasLower = /[a-z]/.test(value);
    const hasUpper = /[A-Z]/.test(value);
    if (hasLower && hasUpper) return null;

    // BIP-173 data alphabet excludes b, i, o and 1. Requiring a plausible
    // payload prevents malformed HRP-prefixed strings falling through as Base58.
    if (!/^(bc1|tb1|bcrt1|ltc1)[023456789acdefghjklmnpqrstuvwxyz]{11,}$/i.test(value)) {
      return null;
    }
    return { value: value.toLowerCase(), caseInsensitive: true };
  }

  if (/^[A-Za-z0-9]{20,128}$/.test(value)) {
    return { value, caseInsensitive: false };
  }

  return null;
}

/**
 * Combines candidate ownership rows from both address registries.
 * Returns null only when no exact address match exists; ambiguous ownership
 * fails closed instead of selecting an arbitrary account.
 */
export function resolveDepositAddressOwnerFromRows(
  input: unknown,
  rows: readonly DepositAddressOwnerRow[]
): string | null {
  const normalized = normalizeDepositAddressForLookup(input);
  if (!normalized) return null;

  const owners = new Set<string>();

  for (const row of rows) {
    if (
      row.is_active === false ||
      String(row.status || '').trim().toLowerCase() === 'orphaned' ||
      typeof row.address !== 'string' ||
      typeof row.user_id !== 'string' ||
      !row.user_id
    ) {
      continue;
    }

    const stored = row.address.trim();
    const matches = normalized.caseInsensitive
      ? stored.toLowerCase() === normalized.value
      : stored === normalized.value;

    if (matches) owners.add(row.user_id);
  }

  if (owners.size > 1) {
    throw new DepositAddressOwnershipConflictError();
  }

  return owners.values().next().value ?? null;
}
