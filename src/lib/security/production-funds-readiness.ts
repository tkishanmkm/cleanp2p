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

/** Legacy helpers which sign with exportable local keys are never valid production paths.
 * Keep these blocked even after a remote signer is provisioned; production signing
 * must be performed by the separately reviewed non-exportable signer integration.
 */
export function assertLegacyExportableSigningDisabled(
  env: Readonly<Record<string, string | undefined>> = process.env,
): void {
  if (env.NODE_ENV === 'production') {
    throw new Error('LEGACY_EXPORTABLE_SIGNING_DISABLED: Production signing must use the approved non-exportable signer boundary.');
  }
}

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
