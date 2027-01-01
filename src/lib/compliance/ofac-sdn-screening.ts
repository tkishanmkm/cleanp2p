import 'server-only';

export type OfacSdnNetworkCode =
  | 'BTC'
  | 'LTC'
  | 'ETH'
  | 'ERC20'
  | 'BEP20'
  | 'BSC'
  | 'TRC20'
  | 'TRON';

export type OfacSdnDecision = 'APPROVED' | 'REJECTED' | 'SCREENING_UNAVAILABLE';
export type OfacSdnOutcome = 'APPROVED' | 'BLOCKED' | 'UNAVAILABLE';

export interface OfacSdnScreeningEvaluation {
  decision: OfacSdnDecision;
  outcome: OfacSdnOutcome;
  providerName: 'ofac_sdn';
  reasonCodes: string[];
  feedVersionId: string | null;
  feedAgeSeconds: number | null;
  networkCode: string | null;
  evaluatedAtIso: string;
}

export type OfacSdnRpcInvoker = (
  fn: 'screen_ofac_sdn_crypto_addresses',
  args: { p_network_code: string; p_addresses: string[] },
) => PromiseLike<{ data: unknown; error: { code?: string | null; message?: string | null } | null }>;

const SUPPORTED_OFAC_NETWORKS = new Set<string>([
  'BTC',
  'LTC',
  'ETH',
  'ERC20',
  'BEP20',
  'BSC',
  'TRC20',
  'TRON',
]);

function unavailable(reason: string, networkCode: string | null = null): OfacSdnScreeningEvaluation {
  return {
    decision: 'SCREENING_UNAVAILABLE',
    outcome: 'UNAVAILABLE',
    providerName: 'ofac_sdn',
    reasonCodes: [reason],
    feedVersionId: null,
    feedAgeSeconds: null,
    networkCode,
    evaluatedAtIso: new Date().toISOString(),
  };
}

/**
 * Evaluates addresses against the authoritative Postgres OFAC SDN feed via
 * `public.screen_ofac_sdn_crypto_addresses`. Fails closed on stale (>36h),
 * missing, or malformed responses so sanctions checks never silently pass.
 */
export async function screenOfacSdnAddresses(
  request: { networkCode: string; addresses: string[] },
  invokeRpc: OfacSdnRpcInvoker,
): Promise<OfacSdnScreeningEvaluation> {
  const network = typeof request.networkCode === 'string'
    ? request.networkCode.trim().toUpperCase()
    : '';
  if (!SUPPORTED_OFAC_NETWORKS.has(network)) {
    return unavailable('OFAC_SDN_UNSUPPORTED_NETWORK', network || null);
  }

  const normalizedAddresses = Array.from(
    new Set(
      (Array.isArray(request.addresses) ? request.addresses : [])
        .filter((addr): addr is string => typeof addr === 'string')
        .map((addr) => addr.trim())
        .filter((addr) => addr.length >= 20 && addr.length <= 256),
    ),
  );

  if (normalizedAddresses.length === 0 || normalizedAddresses.length > 100) {
    return unavailable('OFAC_SDN_INVALID_ADDRESS_BATCH', network);
  }

  let rpcResponse: { data: unknown; error: { code?: string | null; message?: string | null } | null };
  try {
    rpcResponse = await invokeRpc('screen_ofac_sdn_crypto_addresses', {
      p_network_code: network,
      p_addresses: normalizedAddresses,
    });
  } catch {
    return unavailable('OFAC_SDN_RPC_ERROR', network);
  }

  if (rpcResponse.error || !rpcResponse.data || typeof rpcResponse.data !== 'object' || Array.isArray(rpcResponse.data)) {
    return unavailable('OFAC_SDN_RPC_UNAVAILABLE', network);
  }

  const payload = rpcResponse.data as Record<string, unknown>;
  if (payload.available !== true) {
    const reason = typeof payload.reason === 'string' && /^[A-Z0-9_]{3,64}$/.test(payload.reason)
      ? `OFAC_SDN_${payload.reason}`
      : 'OFAC_SDN_FEED_UNAVAILABLE';
    return unavailable(reason, network);
  }

  if (typeof payload.matched !== 'boolean') {
    return unavailable('OFAC_SDN_MALFORMED_RESULT', network);
  }

  const feedVersionId = typeof payload.feed_version_id === 'string' && payload.feed_version_id.trim()
    ? payload.feed_version_id.trim()
    : null;
  const feedAgeSeconds = typeof payload.feed_age_seconds === 'number' && Number.isFinite(payload.feed_age_seconds)
    ? payload.feed_age_seconds
    : null;
  const resolvedNetwork = typeof payload.network_code === 'string' ? payload.network_code : network;

  if (payload.matched === true) {
    return {
      decision: 'REJECTED',
      outcome: 'BLOCKED',
      providerName: 'ofac_sdn',
      reasonCodes: ['OFAC_SDN_SANCTIONS_MATCH'],
      feedVersionId,
      feedAgeSeconds,
      networkCode: resolvedNetwork,
      evaluatedAtIso: new Date().toISOString(),
    };
  }

  return {
    decision: 'APPROVED',
    outcome: 'APPROVED',
    providerName: 'ofac_sdn',
    reasonCodes: ['OFAC_SDN_CLEAR'],
    feedVersionId,
    feedAgeSeconds,
    networkCode: resolvedNetwork,
    evaluatedAtIso: new Date().toISOString(),
  };
}

/** Convenience wrapper binding a Supabase service-role client to `screenOfacSdnAddresses`. */
export function createSupabaseOfacSdnScreener(adminClient: {
  rpc: (
    fn: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { code?: string | null; message?: string | null } | null }>;
}) {
  return (request: { networkCode: string; addresses: string[] }) =>
    screenOfacSdnAddresses(request, (fn, args) => adminClient.rpc(fn, args));
}
