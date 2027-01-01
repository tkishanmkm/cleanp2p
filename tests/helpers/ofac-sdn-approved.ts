import type { KytScreeningExecutionOptions } from '../../src/lib/compliance/onchain-kyt-screening';
import type { OfacSdnScreeningEvaluation } from '../../src/lib/compliance/ofac-sdn-screening';

/**
 * Explicit clear OFAC fixture for local tests only. Production code must use
 * createSupabaseOfacSdnScreener(supabaseAdmin) and never import this helper.
 */
export const approvedOfacSdnTestScreening = async ({
  networkCode,
}: {
  networkCode: string;
  addresses: string[];
}): Promise<OfacSdnScreeningEvaluation> => ({
  decision: 'APPROVED',
  outcome: 'APPROVED',
  providerName: 'ofac_sdn',
  reasonCodes: ['OFAC_SDN_CLEAR_TEST_FIXTURE'],
  feedVersionId: 'test-ofac-sdn-feed',
  feedAgeSeconds: 1,
  networkCode,
  evaluatedAtIso: new Date().toISOString(),
});

export function withApprovedOfacSdnTestFixture(
  options: Omit<KytScreeningExecutionOptions, 'ofacScreening'> = {},
): KytScreeningExecutionOptions {
  return { ...options, ofacScreening: approvedOfacSdnTestScreening };
}
