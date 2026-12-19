/**
 * Bounded no-change coin selection adapted from MG Custody's MIT-licensed
 * Branch-and-Bound approach (MG-Trading-Terminal/mg-custody, crates/utxo).
 *
 * WAYONES-specific safety adaptations:
 * - BigInt-only arithmetic; bounded candidate count, search nodes and inputs.
 * - Uses WAYONES P2WPKH vbyte estimator and configured maximum fee.
 * - Does not fetch, reserve, sign, or broadcast UTXOs; callers retain the
 *   independent-provider, prevout/script verification and reservation gates.
 */
export type CoinCandidate = {
  txid: string;
  vout: number;
  valueSat: bigint;
};

export type NoChangeSelection<T extends CoinCandidate> = {
  inputs: T[];
  totalInputSat: bigint;
  feeSat: bigint;
};

const MAX_BNB_CANDIDATES = 24;
const MAX_BNB_NODES = 50_000;

/**
 * Finds a bounded no-change combination whose excess miner fee is no greater
 * than the cost of adding a change output. Returns null to let the caller use
 * its existing conservative selection path.
 */
export function findLowWasteNoChangeSelection<T extends CoinCandidate>(params: {
  candidates: readonly T[];
  amountSat: bigint;
  feeRateSatPerVbyte: number;
  maximumFeeSat: bigint;
  maxInputs: number;
  dustThresholdSat: bigint;
  estimateVbytes: (inputCount: number, outputCount: number) => number;
}): NoChangeSelection<T> | null {
  const {
    candidates, amountSat, feeRateSatPerVbyte, maximumFeeSat,
    maxInputs, dustThresholdSat, estimateVbytes,
  } = params;
  if (
    amountSat <= 0n || maximumFeeSat <= 0n ||
    !Number.isSafeInteger(feeRateSatPerVbyte) || feeRateSatPerVbyte <= 0 ||
    !Number.isSafeInteger(maxInputs) || maxInputs < 1 ||
    candidates.length === 0 || candidates.length > MAX_BNB_CANDIDATES ||
    candidates.some((item) => item.valueSat < dustThresholdSat || item.valueSat <= 0n)
  ) return null;

  const ordered = [...candidates].sort((a, b) =>
    a.valueSat === b.valueSat
      ? a.txid.localeCompare(b.txid) || a.vout - b.vout
      : a.valueSat > b.valueSat ? -1 : 1,
  );
  let visited = 0;
  let best: { inputs: T[]; total: bigint; waste: bigint; fee: bigint } | null = null;
  const chosen: T[] = [];

  const visit = (start: number, total: bigint): void => {
    if (++visited > MAX_BNB_NODES || chosen.length > maxInputs) return;
    if (chosen.length > 0 && total >= amountSat) {
      const oneOutputFee = BigInt(Math.ceil(
        feeRateSatPerVbyte * estimateVbytes(chosen.length, 1),
      ));
      const actualFee = total - amountSat;
      const changeOutputCost = BigInt(Math.ceil(
        feeRateSatPerVbyte *
        (estimateVbytes(chosen.length, 2) - estimateVbytes(chosen.length, 1)),
      ));
      if (
        actualFee >= oneOutputFee &&
        actualFee <= maximumFeeSat &&
        actualFee - oneOutputFee <= changeOutputCost &&
        (!best || actualFee - oneOutputFee < best.waste)
      ) {
        const waste = actualFee - oneOutputFee;
        best = { inputs: [...chosen], total, waste, fee: actualFee };
        if (waste === 0n) return;
      }
    }
    if (
      start >= ordered.length ||
      chosen.length >= maxInputs ||
      total > amountSat + maximumFeeSat ||
      (best !== null && best.waste === 0n)
    ) return;

    for (const [offset, candidate] of ordered.slice(start).entries()) {
      if (visited > MAX_BNB_NODES) break;
      chosen.push(candidate);
      visit(start + offset + 1, total + candidate.valueSat);
      chosen.pop();
    }
  };

  visit(0, 0n);
  // TypeScript does not track assignments performed by the recursive closure.
  const finalBest = best as unknown as { inputs: T[]; total: bigint; waste: bigint; fee: bigint } | null;
  if (!finalBest) return null;
  return {
    inputs: finalBest.inputs,
    totalInputSat: finalBest.total,
    feeSat: finalBest.fee,
  };
}
