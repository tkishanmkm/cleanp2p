/**
 * Resolve the deposit-address derivation mode without importing server-only
 * wallet code. Production must use account-level public xpubs; mnemonic
 * derivation is reserved for isolated custody tooling and offline tests.
 */
export function resolvePublicXpubDerivationMode(
  nodeEnv: string | undefined,
  configuredFlag: string | undefined,
): boolean {
  const enabled = configuredFlag === 'true';
  if (nodeEnv === 'production' && !enabled) {
    throw new Error(
      'Production deposit provisioning requires PUBLIC_XPUB_DERIVATION_ENABLED=true; mnemonic-based address derivation is disabled.',
    );
  }
  return enabled;
}
