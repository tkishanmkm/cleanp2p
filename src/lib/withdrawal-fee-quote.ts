import 'server-only';

import { ethers } from 'ethers';
import { isValidHexBytes } from '@/lib/security/bounded-hex';
import {
  getEip1559FeeOverrides,
  getEvmHotWalletSigner,
  getTokenContractAddress,
  getTokenDecimals,
  SUPPORTED_EVM_CHAINS,
} from '@/lib/blockchain/providers';
import { getConfiguredTronHotWalletAddress, getTronWeb, parseUnitsTron, TRON_CONFIG } from '@/lib/blockchain/tron';
import { getSupabaseAdminClient } from '@/lib/supabase/server';
import { getWithdrawalAmountDecimals, normalizeWithdrawalNetwork } from '@/lib/withdrawal-validation';
import { isCanonicalDecimalString } from '@/lib/security/decimal-string';
import { multiplyPositiveDecimalStringsCeil } from '@/lib/security/decimal-currency';
import { estimateUtxoWithdrawalFee } from '@/lib/blockchain/utxo-withdrawal';

export async function calculateWithdrawalUsdEquivalent(asset: string, amount: string): Promise<string> {
  if (
    !isCanonicalDecimalString(amount, {
      maxLength: 37,
      maxIntegerDigits: 18,
      maxFractionDigits: 18,
    }) ||
    !Number.isFinite(Number(amount)) ||
    Number(amount) <= 0
  ) {
    throw new Error('A positive exact withdrawal amount is required for USD-limit calculation.');
  }

  const price = await getLiveUsdPrice(asset);
  if (!Number.isFinite(price) || price <= 0) {
    throw new Error('A fresh positive USD price is required for withdrawal-limit calculation.');
  }

  // Keep this as an exact decimal string for PostgreSQL NUMERIC limit checks.
  // Never round a request down at a single-withdrawal or rolling daily boundary.
  const usdEquivalent = multiplyPositiveDecimalStringsCeil(amount, String(price), 2);
  const numericUsdEquivalent = Number(usdEquivalent);
  if (
    !Number.isFinite(numericUsdEquivalent) ||
    numericUsdEquivalent <= 0 ||
    numericUsdEquivalent >= 1e18
  ) {
    throw new Error('A valid live USD equivalent could not be calculated.');
  }
  return usdEquivalent;
}

export interface AuthoritativeWithdrawalFee {
  feeCrypto: number;
  feeCryptoText: string;
  feeUsd: number;
  baseNetworkFeeNative: string;
  nativeAsset: string;
  multiplier: number;
  gasLimit?: string;
  feePerGas?: string;
}

interface NativeNetworkFeeQuote {
  feeNative: string;
  nativeAsset: string;
  gasLimit?: bigint;
  feePerGas?: bigint;
}

const TRON_WITHDRAWAL_FEE_LIMIT_SUN = 100_000_000n;
const EVM_MAX_ESTIMATED_GAS = 300_000n;

function formatAtomicAmount(value: bigint, decimals: number): string {
  const scale = 10n ** BigInt(decimals);
  const whole = value / scale;
  const fraction = (value % scale).toString().padStart(decimals, '0');
  return decimals > 0 ? `${whole.toString()}.${fraction}` : whole.toString();
}

function ceilToDecimalString(value: number, decimals: number): string {
  if (!Number.isFinite(value) || value <= 0 || !Number.isSafeInteger(decimals) || decimals < 0 || decimals > 18) {
    throw new Error('The calculated withdrawal fee is invalid.');
  }
  const text = value.toString().toLowerCase();
  const [mantissa, exponentText] = text.split('e');
  const exponent = exponentText ? Number(exponentText) : 0;
  const [wholePart, fractionPart = ''] = mantissa.split('.');
  const digits = wholePart + fractionPart;
  const decimalPosition = wholePart.length + exponent;
  const expanded = decimalPosition <= 0
    ? `0.${'0'.repeat(-decimalPosition)}${digits}`
    : decimalPosition >= digits.length
      ? `${digits}${'0'.repeat(decimalPosition - digits.length)}`
      : `${digits.slice(0, decimalPosition)}.${digits.slice(decimalPosition)}`;
  const [whole = '0', fraction = ''] = expanded.split('.');
  if (!/^\d+$/.test(whole) || !/^\d*$/.test(fraction)) {
    throw new Error('The calculated withdrawal fee cannot be represented as a decimal.');
  }
  const retained = fraction.slice(0, decimals).padEnd(decimals, '0');
  const discarded = fraction.slice(decimals);
  // Always round upward and add one atomic unit so floating USD-price
  // arithmetic can never shave the fee below the calculated network cost.
  const atoms = BigInt(whole + retained) + (/[^0]/.test(discarded) ? 1n : 0n) + 1n;
  if (atoms <= 0n) throw new Error('The calculated withdrawal fee is zero.');
  return formatAtomicAmount(atoms, decimals);
}

export async function getLiveUsdPrice(asset: string): Promise<number> {
  const normalized = asset.toUpperCase().trim();
  if (normalized === 'USDT') return 1;

  const coinGeckoId: Readonly<Record<string, string>> = Object.freeze(
    Object.assign(Object.create(null) as Record<string, string>, {
      BTC: 'bitcoin',
      ETH: 'ethereum',
      LTC: 'litecoin',
      TRX: 'tron',
      BNB: 'binancecoin',
    }),
  );
  const id = Object.hasOwn(coinGeckoId, normalized) ? coinGeckoId[normalized] : undefined;
  if (!id) throw new Error(`No trusted USD price source is configured for ${normalized}.`);

  const sources = [
    async () => {
      const response = await fetch(
        `https://api.coingecko.com/api/v3/simple/price?ids=${id}&vs_currencies=usd&include_last_updated_at=true`,
        { cache: 'no-store', signal: AbortSignal.timeout(7_000) },
      );
      if (!response.ok) throw new Error('CoinGecko price source unavailable.');
      const payload = await response.json();
      const entry = payload?.[id];
      const updatedAt = Number(entry?.last_updated_at);
      const ageSeconds = Math.floor(Date.now() / 1000) - updatedAt;
      if (!Number.isFinite(updatedAt) || ageSeconds < -300 || ageSeconds > 15 * 60) {
        throw new Error('CoinGecko returned a stale or timestamp-less price.');
      }
      return Number(entry?.usd);
    },
    async () => {
      const response = await fetch(
        `https://api.binance.com/api/v3/ticker/price?symbol=${normalized}USDT`,
        { cache: 'no-store', signal: AbortSignal.timeout(7_000) },
      );
      if (!response.ok) throw new Error('Binance price source unavailable.');
      const payload = await response.json();
      return Number(payload?.price);
    },
  ];

  for (const source of sources) {
    try {
      const price = await source();
      if (Number.isFinite(price) && price > 0) return price;
    } catch {
      // Try the next independent live source; never use stale cached pricing.
    }
  }
  throw new Error(`A fresh USD price is unavailable for ${normalized}; withdrawal fee quote rejected.`);
}

async function getWithdrawalFeeMultiplier(): Promise<number> {
  const admin = getSupabaseAdminClient();
  const { data, error } = await admin
    .from('platform_settings')
    .select('withdrawal_fee_multiplier')
    .eq('id', 1)
    .maybeSingle();

  if (error || !data) {
    throw new Error('Authoritative withdrawal fee multiplier is unavailable.');
  }
  const multiplier = Number(data.withdrawal_fee_multiplier);
  if (!Number.isFinite(multiplier) || multiplier < 1 || multiplier > 10) {
    throw new Error('Configured withdrawal fee multiplier is invalid.');
  }
  return multiplier;
}

async function estimateEvmWithdrawalFee(
  asset: string,
  network: string,
  destination: string,
  amount: string,
): Promise<NativeNetworkFeeQuote> {
  const chainConfig = Object.hasOwn(SUPPORTED_EVM_CHAINS, network)
    ? SUPPORTED_EVM_CHAINS[network]
    : undefined;
  if (!chainConfig) throw new Error(`No supported EVM chain configuration for ${network}.`);

  const { provider, signer, address } = await getEvmHotWalletSigner(network);
  if (!signer || !address || !ethers.isAddress(destination)) {
    throw new Error('Configured EVM withdrawal hot-wallet signer or destination is unavailable.');
  }

  const actualChain = await provider.getNetwork();
  if (Number(actualChain.chainId) !== chainConfig.chainId) {
    throw new Error(`EVM RPC chain mismatch for ${network}; refusing to quote a fee on the wrong chain.`);
  }

  const feeOverrides = await getEip1559FeeOverrides(provider, 1.25);
  const feePerGas = feeOverrides.maxFeePerGas ?? feeOverrides.gasPrice;
  if (feePerGas === undefined || feePerGas <= 0n) {
    throw new Error(`Fresh ${network} gas-price data is unavailable; withdrawal fee quote rejected.`);
  }

  let gasLimit: bigint;
  if (asset === chainConfig.nativeSymbol) {
    if (asset !== 'ETH' || network !== 'ERC20') {
      throw new Error(`Native ${asset} withdrawal is not supported on ${network}.`);
    }
    const value = ethers.parseUnits(amount, chainConfig.nativeDecimals);
    gasLimit = await provider.estimateGas({ from: address, to: destination, value });
  } else {
    const contractAddress = getTokenContractAddress(network, asset);
    if (!contractAddress) throw new Error(`Approved token contract is unavailable for ${asset}/${network}.`);
    const tokenInterface = new ethers.Interface([
      'function transfer(address to, uint256 amount) returns (bool)',
    ]);
    const data = tokenInterface.encodeFunctionData('transfer', [
      destination,
      ethers.parseUnits(amount, getTokenDecimals(network, asset)),
    ]);
    gasLimit = await provider.estimateGas({ from: address, to: contractAddress, data });
  }

  if (gasLimit <= 0n || gasLimit > EVM_MAX_ESTIMATED_GAS) {
    throw new Error(`Live ${network} gas estimate is missing or outside the configured safety envelope.`);
  }

  const feeWei = gasLimit * feePerGas;
  if (feeWei <= 0n) throw new Error('EVM network fee calculation returned zero.');
  return {
    feeNative: ethers.formatEther(feeWei),
    nativeAsset: chainConfig.nativeSymbol,
    gasLimit,
    feePerGas,
  };
}

async function estimateTronWithdrawalFee(
  destination: string,
  amount: string,
): Promise<NativeNetworkFeeQuote> {
  const tronWeb = await getTronWeb(false);
  let sender = '';
  try {
    sender = await getConfiguredTronHotWalletAddress();
  } catch {
    sender = '';
  }
  if (!sender || !tronWeb.isAddress(sender) || !tronWeb.isAddress(destination)) {
    throw new Error('Configured TRON withdrawal signer or destination is unavailable.');
  }

  const rawAmount = parseUnitsTron(amount, TRON_CONFIG.usdtDecimals);

  const estimate = await tronWeb.transactionBuilder.triggerConstantContract(
    TRON_CONFIG.usdtContract,
    'transfer(address,uint256)',
    { callValue: 0 },
    [
      { type: 'address', value: destination },
      { type: 'uint256', value: rawAmount.toString() },
    ],
    tronWeb.address.toHex(sender),
  );

  if (
    estimate?.result?.result !== true ||
    !Number.isSafeInteger(Number(estimate.energy_used)) ||
    Number(estimate.energy_used) <= 0
  ) {
    throw new Error('TRON node did not return a successful live transfer-energy estimate.');
  }

  const parameters = await tronWeb.trx.getChainParameters();
  const energyFee = parameters.find((item: any) => item.key === 'getEnergyFee')?.value;
  const transactionFee = parameters.find((item: any) => item.key === 'getTransactionFee')?.value;
  if (
    !Number.isSafeInteger(Number(energyFee)) || Number(energyFee) <= 0 ||
    !Number.isSafeInteger(Number(transactionFee)) || Number(transactionFee) <= 0
  ) {
    throw new Error('Current TRON energy/bandwidth fee parameters are unavailable.');
  }

  const unsigned = await tronWeb.transactionBuilder.triggerSmartContract(
    TRON_CONFIG.usdtContract,
    'transfer(address,uint256)',
    { feeLimit: Number(TRON_WITHDRAWAL_FEE_LIMIT_SUN), callValue: 0 },
    [
      { type: 'address', value: destination },
      { type: 'uint256', value: rawAmount.toString() },
    ],
    tronWeb.address.toHex(sender),
  );
  const rawDataHex = String(unsigned?.transaction?.raw_data_hex || '').replace(/^0x/i, '');
  if (!unsigned?.result?.result || !isValidHexBytes(rawDataHex, 131_072)) {
    throw new Error('TRON node did not build a valid unsigned transfer for bandwidth estimation.');
  }
  const signedTransactionBytes = BigInt(rawDataHex.length / 2 + 65);

  const totalSun =
    BigInt(Number(estimate.energy_used)) * BigInt(Number(energyFee)) +
    signedTransactionBytes * BigInt(Number(transactionFee));

  if (totalSun <= 0n || totalSun > TRON_WITHDRAWAL_FEE_LIMIT_SUN) {
    throw new Error('Live TRON fee estimate exceeds the configured transaction fee limit.');
  }

  return {
    feeNative: formatAtomicAmount(totalSun, 6),
    nativeAsset: 'TRX',
  };
}

/**
 * Server-only quote matching the active worker's hot-wallet transaction and
 * exact gas estimate. No client fee, cached gas quote, fixed baseline or stale
 * market price can authorize a withdrawal reservation.
 */
export async function resolveAuthoritativeWithdrawalFee(
  assetInput: string,
  networkInput: string,
  destination: string,
  amount: string,
): Promise<AuthoritativeWithdrawalFee> {
  const asset = assetInput.toUpperCase().trim();
  const network = normalizeWithdrawalNetwork(networkInput);
  const amountText = amount.trim();

  if (!asset || !network || !destination || !amountText) {
    throw new Error('Withdrawal fee quote requires an asset, network, destination and exact amount.');
  }
  const isUtxoWithdrawal = (asset === 'BTC' && network === 'BTC') || (asset === 'LTC' && network === 'LTC');
  if (asset !== 'USDT' && asset !== 'ETH' && !isUtxoWithdrawal) {
    throw new Error(`Withdrawal fee is not configured for ${asset}.`);
  }
  if (
    (asset === 'USDT' && !['TRC20', 'ERC20', 'BEP20'].includes(network)) ||
    (asset === 'ETH' && network !== 'ERC20')
  ) {
    throw new Error(`Withdrawal fee is not configured for ${asset}/${network}.`);
  }

  const [multiplier, nativeQuote] = await Promise.all([
    getWithdrawalFeeMultiplier(),
    isUtxoWithdrawal
      ? estimateUtxoWithdrawalFee(network as 'BTC' | 'LTC')
      : network === 'TRC20'
        ? estimateTronWithdrawalFee(destination, amountText)
        : estimateEvmWithdrawalFee(asset, network, destination, amountText),
  ]);

  const [nativePrice, withdrawalAssetPrice] = await Promise.all([
    getLiveUsdPrice(nativeQuote.nativeAsset),
    getLiveUsdPrice(asset),
  ]);

  const baseFeeNative = Number(nativeQuote.feeNative);
  if (!Number.isFinite(baseFeeNative) || baseFeeNative <= 0) {
    throw new Error('Live network fee estimate is invalid.');
  }

  const feeUsdUnrounded = baseFeeNative * nativePrice * multiplier;
  if (!Number.isFinite(feeUsdUnrounded) || feeUsdUnrounded <= 0) {
    throw new Error('Authoritative withdrawal USD fee calculation failed.');
  }

  const feeDecimals = getWithdrawalAmountDecimals(asset, network);
  if (feeDecimals === null) throw new Error('Withdrawal fee precision is not configured.');
  const feeCryptoText = ceilToDecimalString(feeUsdUnrounded / withdrawalAssetPrice, feeDecimals);
  const feeCrypto = Number(feeCryptoText);
  if (!Number.isFinite(feeCrypto) || feeCrypto <= 0) {
    throw new Error('Authoritative withdrawal fee amount is invalid.');
  }

  const feeUsdUnroundedWithMultiplier = feeUsdUnrounded;
  if (
    isUtxoWithdrawal &&
    (feeCrypto >= Number(amountText) ||
      feeUsdUnroundedWithMultiplier > Math.min(Number(amountText) * withdrawalAssetPrice * 0.2, 25))
  ) {
    throw new Error('Estimated BTC/LTC network fee is too large relative to the requested payout.');
  }

  const feeUsd = Number((feeCrypto * withdrawalAssetPrice).toFixed(2));
  return {
    feeCrypto,
    feeCryptoText,
    feeUsd,
    baseNetworkFeeNative: nativeQuote.feeNative,
    nativeAsset: nativeQuote.nativeAsset,
    multiplier,
    gasLimit: 'gasLimit' in nativeQuote ? nativeQuote.gasLimit?.toString() : undefined,
    feePerGas: 'feePerGas' in nativeQuote ? nativeQuote.feePerGas?.toString() : undefined,
  };
}
