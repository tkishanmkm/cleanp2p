/**
 * Compare independent UTXO providers at one shared, safely buried block height.
 * The callbacks must perform read-only lookups and must not expose URLs or hashes
 * in the returned summary.
 */
const HASH_PATTERN = /^[0-9a-f]{64}$/i;

/**
 * @param {Array<{source: string, getTip: () => Promise<number>, getBlockHashAtHeight: (height: number) => Promise<string>}>} sources
 * @param {{finalityDepth?: number, maxTipHeightDelta?: number}} [options]
 * @returns {Promise<Record<string, unknown>>}
 */
export async function probeUtxoProviderQuorum(sources, options = {}) {
  const finalityDepth = options.finalityDepth ?? 10;
  const maxTipHeightDelta = options.maxTipHeightDelta ?? 3;
  if (
    !Number.isSafeInteger(finalityDepth) || finalityDepth < 1 ||
    !Number.isSafeInteger(maxTipHeightDelta) || maxTipHeightDelta < 0
  ) {
    throw new TypeError("UTXO quorum options are invalid");
  }

  const configured = Array.isArray(sources)
    ? sources.filter((source) =>
      source &&
      typeof source.source === "string" &&
      typeof source.getTip === "function" &&
      typeof source.getBlockHashAtHeight === "function"
    )
    : [];

  const tipResults = await Promise.allSettled(configured.map(async (source) => {
    const height = await source.getTip();
    if (!Number.isSafeInteger(height) || height <= 0) {
      throw new Error("UTXO_PROVIDER_TIP_HEIGHT_INVALID");
    }
    return { source, height };
  }));

  const tips = tipResults.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : []
  );
  const providersFailed = configured.length - tips.length;
  if (tips.length < 2) {
    return {
      state: tips.length === 1 ? "single_source" : "unavailable",
      providers_configured: configured.length,
      providers_responded: tips.length,
      providers_failed: providersFailed,
      tip_height: tips[0]?.height ?? null,
    };
  }

  const heights = tips.map((tip) => tip.height);
  const minimumHeight = Math.min(...heights);
  const maximumHeight = Math.max(...heights);
  const tipHeightDelta = maximumHeight - minimumHeight;
  if (minimumHeight <= finalityDepth) {
    return {
      state: "insufficient_chain_depth",
      providers_configured: configured.length,
      providers_responded: tips.length,
      providers_failed: providersFailed,
      tip_height_min: minimumHeight,
      tip_height_max: maximumHeight,
      tip_height_delta: tipHeightDelta,
      required_common_height_depth: finalityDepth,
    };
  }

  // Both sources are asked about the exact same historical height. Using
  // min(tips) - finalityDepth avoids false mismatches from blocks arriving
  // between independent tip reads and avoids treating shallow competing tips
  // as proof of a chain disagreement.
  const commonHeight = minimumHeight - finalityDepth;
  const hashResults = await Promise.allSettled(tips.map(async ({ source }) => {
    const hash = await source.getBlockHashAtHeight(commonHeight);
    if (typeof hash !== "string" || !HASH_PATTERN.test(hash)) {
      throw new Error("UTXO_PROVIDER_BLOCK_HASH_INVALID");
    }
    return hash.toLowerCase();
  }));
  const hashes = hashResults.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : []
  );
  const blockHashFailures = tips.length - hashes.length;

  if (hashes.length < 2) {
    return {
      state: "block_lookup_degraded",
      providers_configured: configured.length,
      providers_responded: tips.length,
      providers_failed: providersFailed,
      block_hash_responses: hashes.length,
      block_hash_failures: blockHashFailures,
      tip_height_min: minimumHeight,
      tip_height_max: maximumHeight,
      tip_height_delta: tipHeightDelta,
      common_height: commonHeight,
      common_height_depth: finalityDepth,
    };
  }

  const commonHeightHashesMatch = new Set(hashes).size === 1;
  const state = !commonHeightHashesMatch
    ? "common_height_hash_mismatch"
    : tipHeightDelta > maxTipHeightDelta
    ? "height_mismatch"
    : "provider_quorum";

  return {
    state,
    providers_configured: configured.length,
    providers_responded: tips.length,
    providers_failed: providersFailed,
    block_hash_responses: hashes.length,
    block_hash_failures: blockHashFailures,
    tip_height_min: minimumHeight,
    tip_height_max: maximumHeight,
    tip_height_delta: tipHeightDelta,
    common_height: commonHeight,
    common_height_depth: finalityDepth,
    common_height_hashes_match: commonHeightHashesMatch,
  };
}
