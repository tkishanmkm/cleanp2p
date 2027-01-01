import { getOwnRecordValue } from '@/lib/security/own-record-value';

/**
 * Production financial capability release interlocks.
 *
 * These values are source-controlled release attestations, not operator
 * environment flags. Each network capability is released only after independent
 * production verification. PublicAML composite code has local coverage for BTC/ETH/BSC/TRON, but provider credentials, quota and live evidence are unverified; all production KYT remains blocked.
 * Development/test keeps mocked flows available; production cannot override
 * these release interlocks with environment variables.
 */
export type ProductionFundsCapability =
  | 'nonExportableSigner'
  | 'singleServerSigner'
  | 'onchainScreening'
  | 'ltcOnchainScreening';

export const PRODUCTION_FUNDS_CAPABILITIES: Readonly<Record<ProductionFundsCapability, boolean>> =
  Object.freeze({
    nonExportableSigner: false,
    singleServerSigner: false,
    // Provider credentials, quota and real production screening evidence are not independently verified.
    onchainScreening: false,
    // No verified no-cost Litecoin transaction-risk provider is available; LTC stays blocked.
    ltcOnchainScreening: false,
  });

/** Legacy helpers which sign with exportable local keys are never valid production paths.
 * Keep these blocked even after a remote signer is provisioned; production signing
 * must be performed by the separately reviewed remote signer integration.
 */
export function assertLegacyExportableSigningDisabled(
  env: Readonly<Record<string, string | undefined>> = process.env,
): void {
  if (env.NODE_ENV === 'production') {
    throw new Error('LEGACY_EXPORTABLE_SIGNING_DISABLED: Production signing must use the explicitly released remote signer boundary.');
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
    ((PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner || PRODUCTION_FUNDS_CAPABILITIES.singleServerSigner) &&
      PRODUCTION_FUNDS_CAPABILITIES.onchainScreening &&
      PRODUCTION_FUNDS_CAPABILITIES.ltcOnchainScreening)
  );
}
