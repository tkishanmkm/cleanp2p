export type UtxoIntegrityNetwork = 'BTC' | 'LTC';

export type UtxoBlockLookupFormat = 'esplora-text' | 'ccnodes-json';

export interface UtxoBlockLookupEndpoint {
  url: string;
  format: UtxoBlockLookupFormat;
}

export interface UtxoBlockHashResult {
  blockHash: string | null;
  reason?: string;
}

const CANONICAL_HASH_PATTERN = /^[a-fA-F0-9]{64}$/;

/**
 * Build a read-only block-hash endpoint for the configured explorer.
 * CCNodes uses a distinct Litecoin JSON route; the default Esplora route
 * remains unchanged for mempool.space, Blockstream and LitecoinSpace APIs.
 */
export function buildUtxoBlockLookupEndpoint(
  base: string,
  height: number,
  network: UtxoIntegrityNetwork
): UtxoBlockLookupEndpoint {
  if (!Number.isSafeInteger(height) || height < 0) {
    throw new Error('invalid_block_height');
  }

  const url = new URL(base);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error('invalid_explorer_base_url');
  }

  const pathname = url.pathname.replace(/\/+$/, '');

  if (network === 'LTC' && url.hostname.toLowerCase() === 'ccnodes.net') {
    const apiPath = pathname === '/explorer/v1'
      ? '/explorer/v1/litecoin'
      : pathname;

    if (apiPath !== '/explorer/v1/litecoin') {
      throw new Error('unsupported_ccnodes_api_base_path');
    }

    url.pathname = `${apiPath}/block/height/${height}`;
    return { url: url.toString(), format: 'ccnodes-json' };
  }

  url.pathname = `${pathname}/block-height/${height}`;
  return { url: url.toString(), format: 'esplora-text' };
}

/**
 * Fetch only a canonical block identity. Redirects are rejected so the
 * provider origin counted by the caller cannot silently redirect elsewhere.
 */
export async function fetchUtxoBlockHash(
  base: string,
  height: number,
  network: UtxoIntegrityNetwork,
  fetcher: typeof fetch = fetch
): Promise<UtxoBlockHashResult> {
  let endpoint: UtxoBlockLookupEndpoint;
  try {
    endpoint = buildUtxoBlockLookupEndpoint(base, height, network);
  } catch {
    return { blockHash: null, reason: 'explorer_provider_url_invalid' };
  }

  let response: Response;
  try {
    response = await fetcher(endpoint.url, {
      headers: {
        accept: endpoint.format === 'ccnodes-json'
          ? 'application/json'
          : 'text/plain',
      },
      signal: AbortSignal.timeout(10000),
      cache: 'no-store',
      redirect: 'error',
    });
  } catch {
    return { blockHash: null, reason: 'explorer_request_failed' };
  }

  if (!response.ok) {
    return { blockHash: null, reason: `explorer_http_${response.status}` };
  }

  let candidate: unknown;
  if (endpoint.format === 'ccnodes-json') {
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      return { blockHash: null, reason: 'canonical_json_invalid' };
    }

    if (
      !payload ||
      typeof payload !== 'object' ||
      !('height' in payload) ||
      !('id' in payload)
    ) {
      return { blockHash: null, reason: 'canonical_block_identity_invalid' };
    }

    const block = payload as { height: unknown; id: unknown };
    if (block.height !== height) {
      return { blockHash: null, reason: 'canonical_block_height_mismatch' };
    }
    candidate = block.id;
  } else {
    try {
      candidate = (await response.text()).trim();
    } catch {
      return { blockHash: null, reason: 'canonical_hash_unavailable' };
    }
  }

  if (typeof candidate !== 'string' || !CANONICAL_HASH_PATTERN.test(candidate)) {
    return { blockHash: null, reason: 'canonical_hash_invalid' };
  }

  return { blockHash: candidate };
}
