import { getOwnRecordValue } from '@/lib/security/own-record-value';

/**
 * Production financial capability release interlocks.
 *
 * These values are source-controlled release attestations, not operator
 * environment flags. They remain false until the corresponding integration
 * ships with independent verification. Development/test keeps mocked flows
 * available; a production process cannot override these release blockers by
 * setting an environment variable.
 */
export type ProductionFundsCapability = 'nonExportableSigner' | 'onchainScreening';

export const PRODUCTION_FUNDS_CAPABILITIES: Readonly<Record<ProductionFundsCapability, boolean>> =
  Object.freeze({
    nonExportableSigner: false,
    onchainScreening: false,
  });

export function isProductionCapabilityReleased(
  capability: ProductionFundsCapability,
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  const released = getOwnRecordValue(PRODUCTION_FUNDS_CAPABILITIES, capability) === true;
  return env.NODE_ENV !== 'production' || released;
}

export function isProductionFundsMovementReleased(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return (
    env.NODE_ENV !== 'production' ||
    (PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner &&
      PRODUCTION_FUNDS_CAPABILITIES.onchainScreening)
  );
}
