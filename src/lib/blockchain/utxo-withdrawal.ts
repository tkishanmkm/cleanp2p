import 'server-only';

import { assertLegacyExportableSigningDisabled } from '@/lib/security/production-funds-readiness';

import { parsePlainDecimalParts } from '@/lib/security/bounded-amount';
import { isValidHexBytes, MAX_UTXO_TRANSACTION_HEX_LENGTH, readBoundedResponseText } from '@/lib/security/bounded-hex';
import { createHash } from 'node:crypto';
import * as bitcoin from 'bitcoinjs-lib';
import { ECPairFactory } from 'ecpair';
import * as ecc from 'tiny-secp256k1';
import {
  verifyBitcoinLikeSignedIntent,
  type SignedUtxoIntent,
  type UtxoNetwork,
} from '@/lib/blockchain/utxo-withdrawal-validation';
import {
  getUtxoHotWalletAddress,
  getUtxoHotWalletCredentials,
} from '@/lib/security/custody-vault';
import { findLowWasteNoChangeSelection } from '@/lib/blockchain/utxo-coin-selection';
import { assertUniqueUtxoOutpoints } from '@/lib/blockchain/utxo-outpoint-validation';

bitcoin.initEccLib(ecc);

const ECPair = ECPairFactory(ecc);
const MAX_INPUTS = 10;
const MIN_INPUT_CONFIRMATIONS = 2;
const DUST_THRESHOLD_SAT = 294n;
const MAX_FEE_RATE_SAT_VB = 1000;
const MIN_FEE_RATE_SAT_VB = 1;
const MAX_UTXO_VALUE_SAT = 8_400_000_000_000_000n;

const LITECOIN_MAINNET: bitcoin.Network = {
  messagePrefix: '\x19Litecoin Signed Message:\n',
  bech32: 'ltc',
  bip32: { public: 0x019da462, private: 0x019d9cfe },
  pubKeyHash: 0x30,
  scriptHash: 0x32,
  wif: 0xb0,
};

const BTC_PRIMARY_HOSTS = new Set(['mempool.space']);
const BTC_SECONDARY_HOSTS = new Set(['blockstream.info']);
const LTC_PRIMARY_HOSTS = new Set(['litecoinspace.org']);
const LTC_SECONDARY_HOSTS = new Set(['api.blockcypher.com']);

type UtxoProvider = {
  source: 'mempool' | 'blockcypher';
  baseUrl: string;
};

type ProviderUtxo = {
  txid: string;
  vout: number;
  valueSat: bigint;
  confirmations: number;
};

export type WithdrawalUtxoReservation = {
  txid: string;
  vout: number;
  value_sat: string;
};

type VerifiedPrevout = WithdrawalUtxoReservation & {
  scriptHex: string;
  rawTransactionHex: string;
};

export type UtxoWithdrawalPlan = {
  network: UtxoNetwork;
  destinationAddress: string;
  hotWalletAddress: string;
  amountSat: string;
  feeRateSatPerVbyte: number;
  feeSat: string;
  inputTotalSat: string;
  outputTotalSat: string;
  changeSat: string;
  inputs: VerifiedPrevout[];
};

export type SignedUtxoWithdrawal = {
  network: UtxoNetwork;
  txid: string;
  rawTransactionHex: string;
  intent: SignedUtxoIntent;
  feeSat: string;
};

export type UtxoFeeQuote = {
  network: UtxoNetwork;
  feeRateSatPerVbyte: number;
  estimatedVbytes: number;
  feeSat: string;
  feeNative: string;
  nativeAsset: UtxoNetwork;
};

function networkConfig(network: UtxoNetwork): bitcoin.Network {
  return network === 'BTC' ? bitcoin.networks.bitcoin : LITECOIN_MAINNET;
}

function safeBaseUrl(
  raw: string | undefined,
  fallback: string,
  allowedHosts: ReadonlySet<string>,
): string {
  const value = (raw?.trim() || fallback).replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('UTXO provider URL is malformed.');
  }
  if (
    parsed.protocol !== 'https:' ||
    !allowedHosts.has(parsed.hostname.toLowerCase()) ||
    parsed.username ||
    parsed.password ||
    parsed.port && parsed.port !== '443' ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error('UTXO provider URL is not on the approved HTTPS host allowlist.');
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, '');
}

function getProviders(network: UtxoNetwork): [UtxoProvider, UtxoProvider] {
  if (network === 'BTC') {
    return [
      {
        source: 'mempool',
        baseUrl: safeBaseUrl(
          process.env.BTC_MEMPOOL_API,
          'https://mempool.space/api',
          BTC_PRIMARY_HOSTS,
        ),
      },
      {
        source: 'mempool',
        baseUrl: safeBaseUrl(
          process.env.BTC_SECONDARY_UTXO_API,
          'https://blockstream.info/api',
          BTC_SECONDARY_HOSTS,
        ),
      },
    ];
  }

  return [
    {
      source: 'mempool',
      baseUrl: safeBaseUrl(
        process.env.LTC_MEMPOOL_API,
        'https://litecoinspace.org/api',
        LTC_PRIMARY_HOSTS,
      ),
    },
    {
      source: 'blockcypher',
      baseUrl: safeBaseUrl(
        process.env.LTC_SECONDARY_UTXO_API,
        'https://api.blockcypher.com/v1/ltc/main',
        LTC_SECONDARY_HOSTS,
      ),
    },
  ];
}

async function fetchWithTimeout(url: string, init: RequestInit = {}): Promise<Response> {
  return fetch(url, {
    ...init,
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  });
}

async function readJson(response: Response, maxBytes = 1_000_000): Promise<unknown> {
  if (!response.ok) throw new Error('UTXO provider returned HTTP ' + response.status + '.');
  const declared = Number(response.headers.get('content-length') || '0');
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error('UTXO provider response exceeds the configured size limit.');
  }
  let raw: string;
  try {
    raw = await readBoundedResponseText(response, maxBytes);
  } catch {
    throw new Error('UTXO provider response exceeds the configured size limit.');
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new Error('UTXO provider returned invalid JSON.');
  }
}

function normalizeMempoolUtxos(raw: unknown, tipHeight: number): ProviderUtxo[] {
  if (!Array.isArray(raw) || !Number.isSafeInteger(tipHeight) || tipHeight <= 0) {
    throw new Error('UTXO provider returned an invalid list or chain tip.');
  }
  const result: ProviderUtxo[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const status = record.status && typeof record.status === 'object'
      ? record.status as Record<string, unknown>
      : {};
    const valueSat = typeof record.value === 'number' && Number.isSafeInteger(record.value)
      ? BigInt(record.value)
      : -1n;
    const blockHeight = status.block_height;
    const confirmations = Number.isSafeInteger(blockHeight) && Number(blockHeight) > 0
      && Number(blockHeight) <= tipHeight
      ? tipHeight - Number(blockHeight) + 1
      : 0;
    if (
      typeof record.txid !== 'string' ||
      !/^[0-9a-f]{64}$/i.test(record.txid) ||
      !Number.isSafeInteger(record.vout) ||
      Number(record.vout) < 0 ||
      Number(record.vout) > 0xffffffff ||
      status.confirmed !== true ||
      confirmations < MIN_INPUT_CONFIRMATIONS ||
      valueSat <= 0n ||
      valueSat > MAX_UTXO_VALUE_SAT
    ) continue;
    result.push({
      txid: record.txid.toLowerCase(),
      vout: Number(record.vout),
      valueSat,
      confirmations,
    });
  }
  assertUniqueUtxoOutpoints(result, 'Mempool');
  return result;
}

function normalizeBlockCypherUtxos(raw: unknown): ProviderUtxo[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('BlockCypher returned an invalid address response.');
  }
  const record = raw as Record<string, unknown>;
  if (!Array.isArray(record.txrefs)) throw new Error('BlockCypher did not return confirmed UTXO references.');
  const result: ProviderUtxo[] = [];
  for (const item of record.txrefs) {
    if (!item || typeof item !== 'object') continue;
    const ref = item as Record<string, unknown>;
    const valueSat = typeof ref.value === 'number' && Number.isSafeInteger(ref.value)
      ? BigInt(ref.value)
      : -1n;
    if (
      typeof ref.tx_hash !== 'string' ||
      !/^[0-9a-f]{64}$/i.test(ref.tx_hash) ||
      !Number.isSafeInteger(ref.tx_output_n) ||
      Number(ref.tx_output_n) < 0 ||
      Number(ref.tx_output_n) > 0xffffffff ||
      !Number.isSafeInteger(ref.confirmations) ||
      Number(ref.confirmations) < MIN_INPUT_CONFIRMATIONS ||
      valueSat <= 0n ||
      valueSat > MAX_UTXO_VALUE_SAT
    ) continue;
    result.push({
      txid: ref.tx_hash.toLowerCase(),
      vout: Number(ref.tx_output_n),
      valueSat,
      confirmations: Number(ref.confirmations),
    });
  }
  assertUniqueUtxoOutpoints(result, 'BlockCypher');
  return result;
}

async function fetchProviderUtxos(
  provider: UtxoProvider,
  address: string,
): Promise<ProviderUtxo[]> {
  if (provider.source === 'blockcypher') {
    const response = await fetchWithTimeout(
      provider.baseUrl + '/addrs/' + encodeURIComponent(address) + '?unspentOnly=true&includeScript=true',
      { headers: { accept: 'application/json' } },
    );
    return normalizeBlockCypherUtxos(await readJson(response));
  }

  const [response, tipResponse] = await Promise.all([
    fetchWithTimeout(
      provider.baseUrl + '/address/' + encodeURIComponent(address) + '/utxo',
      { headers: { accept: 'application/json' } },
    ),
    fetchWithTimeout(provider.baseUrl + '/blocks/tip/height', {
      headers: { accept: 'text/plain' },
    }),
  ]);
  if (!tipResponse.ok) throw new Error('UTXO provider tip-height lookup failed.');
  const tipText = (await readBoundedResponseText(tipResponse, 32)).trim();
  if (!/^\d+$/.test(tipText)) throw new Error('UTXO provider returned an invalid tip height.');
  return normalizeMempoolUtxos(await readJson(response), Number(tipText));
}

async function fetchRawTransaction(
  provider: UtxoProvider,
  txid: string,
): Promise<string> {
  if (provider.source === 'blockcypher') {
    const response = await fetchWithTimeout(
      provider.baseUrl + '/txs/' + encodeURIComponent(txid) + '?includeHex=true',
      { headers: { accept: 'application/json' } },
    );
    const payload = await readJson(response, 8_500_000);
    if (!payload || typeof payload !== 'object') throw new Error('BlockCypher raw transaction response is invalid.');
    const raw = (payload as Record<string, unknown>).hex;
    if (typeof raw !== 'string') throw new Error('BlockCypher did not return raw transaction hex.');
    return raw.toLowerCase();
  }

  const response = await fetchWithTimeout(
    provider.baseUrl + '/tx/' + encodeURIComponent(txid) + '/hex',
    { headers: { accept: 'text/plain' } },
  );
  if (!response.ok) throw new Error('UTXO parent transaction lookup failed with HTTP ' + response.status + '.');
  const raw = (await readBoundedResponseText(response, MAX_UTXO_TRANSACTION_HEX_LENGTH)).trim().toLowerCase();
  if (!isValidHexBytes(raw, MAX_UTXO_TRANSACTION_HEX_LENGTH)) throw new Error('UTXO parent transaction exceeds the configured size limit.');
  return raw;
}

async function fetchFeeRate(provider: UtxoProvider): Promise<number> {
  const response = await fetchWithTimeout(
    provider.baseUrl + '/v1/fees/recommended',
    { headers: { accept: 'application/json' } },
  );
  const payload = await readJson(response);
  if (!payload || typeof payload !== 'object') throw new Error('UTXO fee-rate response is invalid.');
  const record = payload as Record<string, unknown>;
  const candidates = [record.fastestFee, record.halfHourFee, record.hourFee]
    .map(Number)
    .filter((value) => Number.isFinite(value) && value > 0);
  if (candidates.length === 0) throw new Error('Fresh UTXO fee-rate data is unavailable.');
  const rate = Math.max(...candidates);
  if (rate < MIN_FEE_RATE_SAT_VB || rate > MAX_FEE_RATE_SAT_VB) {
    throw new Error('UTXO fee rate is outside the configured safe range.');
  }
  return rate;
}

export function decimalToSatoshis(value: string): bigint {
  if (typeof value !== 'string' || value !== value.trim()) {
    throw new Error('BTC/LTC amount must be an exact decimal string with at most eight places.');
  }
  const parts = parsePlainDecimalParts(value, { maxLength: 128, maxDecimals: 8, canonicalWhole: true });
  if (!parts) throw new Error('BTC/LTC amount must be an exact decimal string with at most eight places.');
  const satoshis = BigInt(parts.whole) * 100_000_000n + BigInt(parts.fraction.padEnd(8, '0'));
  if (satoshis <= 0n) throw new Error('BTC/LTC amount must be positive.');
  return satoshis;
}

export function formatSatoshis(value: bigint): string {
  if (value < 0n) throw new Error('Satoshi value cannot be negative.');
  const whole = value / 100_000_000n;
  const fraction = (value % 100_000_000n).toString().padStart(8, '0');
  return whole.toString() + '.' + fraction;
}

function estimateVbytes(inputCount: number, outputCount: number): number {
  // Conservative P2WPKH estimate: tx overhead + 68 vB per input + 31 vB/output.
  return 10 + inputCount * 68 + outputCount * 31;
}

function assertSafeSatoshiNumber(value: bigint): number {
  const numeric = Number(value);
  if (!Number.isSafeInteger(numeric) || numeric < 0) {
    throw new Error('UTXO amount exceeds JavaScript safe integer bounds.');
  }
  return numeric;
}

async function getHotWallet(network: UtxoNetwork): Promise<{
  keyPair: ReturnType<typeof ECPair.fromWIF>;
  address: string;
  script: Buffer;
}> {
  const { address, wif } = await getUtxoHotWalletCredentials(network);
  const selectedNetwork = networkConfig(network);
  const keyPair = ECPair.fromWIF(wif, selectedNetwork);
  if (!keyPair.compressed || !keyPair.publicKey) {
    throw new Error(network + ' hot-wallet key must be a compressed WIF key.');
  }
  const payment = bitcoin.payments.p2wpkh({
    pubkey: Buffer.from(keyPair.publicKey),
    network: selectedNetwork,
  });
  if (!payment.address || payment.address !== address || !payment.output) {
    keyPair.privateKey?.fill(0);
    throw new Error(network + ' hot-wallet WIF does not match the configured native-SegWit address.');
  }
  return { keyPair, address: payment.address, script: payment.output };
}

function verifyParentOutput(
  input: ProviderUtxo,
  rawTransactionHex: string,
  expectedScript: Buffer,
): VerifiedPrevout {
  if (
    typeof rawTransactionHex !== 'string' ||
    rawTransactionHex.length < 20 ||
    !isValidHexBytes(rawTransactionHex, MAX_UTXO_TRANSACTION_HEX_LENGTH)
  ) {
    throw new Error('UTXO parent transaction bytes are malformed.');
  }
  const parent = bitcoin.Transaction.fromHex(rawTransactionHex);
  if (parent.toHex() !== rawTransactionHex || parent.getId().toLowerCase() !== input.txid) {
    throw new Error('UTXO parent transaction hash or serialization mismatch.');
  }
  const output = parent.outs[input.vout];
  if (
    !output ||
    BigInt(output.value) !== input.valueSat ||
    !output.script.equals(expectedScript)
  ) {
    throw new Error('UTXO provider value/script does not match the verified hot-wallet parent output.');
  }
  return {
    txid: input.txid,
    vout: input.vout,
    value_sat: input.valueSat.toString(),
    scriptHex: output.script.toString('hex'),
    rawTransactionHex,
  };
}

export async function estimateUtxoWithdrawalFee(network: UtxoNetwork): Promise<UtxoFeeQuote> {
  const [primary] = getProviders(network);
  const feeRateSatPerVbyte = await fetchFeeRate(primary);
  const estimatedVbytes = estimateVbytes(MAX_INPUTS, 2);
  const feeSat = BigInt(Math.ceil(feeRateSatPerVbyte * estimatedVbytes));
  if (feeSat <= 0n || feeSat > MAX_UTXO_VALUE_SAT) throw new Error('UTXO network fee estimate is invalid.');
  return {
    network,
    feeRateSatPerVbyte,
    estimatedVbytes,
    feeSat: feeSat.toString(),
    feeNative: formatSatoshis(feeSat),
    nativeAsset: network,
  };
}

export async function prepareUtxoWithdrawalPlan(params: {
  network: UtxoNetwork;
  destinationAddress: string;
  amount: string;
  maximumFee: string;
  existingReservations?: Array<{ txid: string; vout: number; value_sat: string }>;
}): Promise<UtxoWithdrawalPlan> {
  const { network, destinationAddress, amount, maximumFee } = params;
  const selectedNetwork = networkConfig(network);
  bitcoin.address.toOutputScript(destinationAddress, selectedNetwork);
  const amountSat = decimalToSatoshis(amount);
  const maximumFeeSat = decimalToSatoshis(maximumFee);
  const hotWalletAddress = await getUtxoHotWalletAddress(network);
  const hotWalletScript = Buffer.from(bitcoin.address.toOutputScript(hotWalletAddress, selectedNetwork));
  const [primary, secondary] = getProviders(network);
  const [primaryUtxos, secondaryUtxos, feeRateSatPerVbyte] = await Promise.all([
    fetchProviderUtxos(primary, hotWalletAddress),
    fetchProviderUtxos(secondary, hotWalletAddress),
    fetchFeeRate(primary),
  ]);

  const secondaryByOutpoint = new Map(
    secondaryUtxos.map((item) => [item.txid + ':' + item.vout, item]),
  );
  const primaryByOutpoint = new Map(
    primaryUtxos.map((item) => [item.txid + ':' + item.vout, item]),
  );

  let candidateInputs: ProviderUtxo[];
  if (params.existingReservations?.length) {
    candidateInputs = params.existingReservations.map((reservation) => {
      const key = reservation.txid.toLowerCase() + ':' + reservation.vout;
      const first = primaryByOutpoint.get(key);
      const second = secondaryByOutpoint.get(key);
      const value = BigInt(reservation.value_sat);
      if (
        !first || !second ||
        first.valueSat !== value ||
        second.valueSat !== value ||
        first.confirmations < MIN_INPUT_CONFIRMATIONS ||
        second.confirmations < MIN_INPUT_CONFIRMATIONS
      ) {
        throw new Error('Previously reserved UTXO is not present and confirmed with matching value at both providers.');
      }
      return first;
    });
  } else {
    candidateInputs = primaryUtxos.filter((item) => {
      const other = secondaryByOutpoint.get(item.txid + ':' + item.vout);
      return Boolean(
        other &&
        item.confirmations >= MIN_INPUT_CONFIRMATIONS &&
        other.confirmations >= MIN_INPUT_CONFIRMATIONS &&
        item.valueSat === other.valueSat,
      );
    });
    candidateInputs.sort((a, b) => {
      if (a.valueSat === b.valueSat) {
        return a.txid.localeCompare(b.txid) || a.vout - b.vout;
      }
      return a.valueSat > b.valueSat ? -1 : 1;
    });

    // Use the bounded MG Custody-inspired no-change optimizer only for new
    // withdrawals. Existing persisted reservations remain immutable and are
    // still checked against both independent providers below.
    const optimized = findLowWasteNoChangeSelection({
      candidates: candidateInputs,
      amountSat,
      feeRateSatPerVbyte,
      maximumFeeSat,
      maxInputs: MAX_INPUTS,
      dustThresholdSat: DUST_THRESHOLD_SAT,
      estimateVbytes,
    });
    if (optimized) candidateInputs = optimized.inputs;
  }

  if (candidateInputs.length === 0) throw new Error('No independently confirmed, matching hot-wallet UTXOs are available.');
  if (candidateInputs.length > MAX_INPUTS && params.existingReservations?.length) {
    throw new Error('Existing reserved UTXO input count exceeds the configured signing limit.');
  }

  const chosen: ProviderUtxo[] = [];
  let inputTotalSat = 0n;
  let feeSat = 0n;
  let changeSat = 0n;

  for (const candidate of candidateInputs) {
    if (chosen.length >= MAX_INPUTS) break;
    chosen.push(candidate);
    inputTotalSat += candidate.valueSat;

    const twoOutputFee = BigInt(Math.ceil(feeRateSatPerVbyte * estimateVbytes(chosen.length, 2)));
    const minimumOneOutputFee = BigInt(Math.ceil(feeRateSatPerVbyte * estimateVbytes(chosen.length, 1)));
    if (inputTotalSat < amountSat + minimumOneOutputFee) continue;

    const prospectiveChange = inputTotalSat - amountSat - twoOutputFee;
    if (prospectiveChange >= DUST_THRESHOLD_SAT) {
      feeSat = twoOutputFee;
      changeSat = prospectiveChange;
    } else {
      const oneOutputFee = inputTotalSat - amountSat;
      if (oneOutputFee < minimumOneOutputFee) continue;
      feeSat = oneOutputFee;
      changeSat = 0n;
    }
    break;
  }

  if (feeSat <= 0n || inputTotalSat < amountSat + feeSat) {
    throw new Error('Confirmed UTXO balance is insufficient for the payout and current miner fee.');
  }
  if (feeSat > maximumFeeSat) {
    throw new Error('Current miner fee exceeds the already-reserved user fee; withdrawal signing was not attempted.');
  }
  if (params.existingReservations?.length && chosen.length !== params.existingReservations.length) {
    throw new Error('Existing withdrawal reservation manifest differs from the selected input set.');
  }

  // Compare exact parent transaction bytes from two independent APIs and verify
  // each outpoint/value/script before any database reservation or signing.
  const prevouts = await Promise.all(chosen.map(async (input) => {
    const [primaryHex, secondaryHex] = await Promise.all([
      fetchRawTransaction(primary, input.txid),
      fetchRawTransaction(secondary, input.txid),
    ]);
    if (primaryHex !== secondaryHex) {
      throw new Error('Independent providers disagree on a selected UTXO parent transaction.');
    }
    const verified = verifyParentOutput(input, primaryHex, hotWalletScript);
    return {
      txid: verified.txid,
      vout: verified.vout,
      value_sat: verified.value_sat,
      scriptHex: verified.scriptHex,
      rawTransactionHex: verified.rawTransactionHex,
    };
  }));

  if (prevouts.reduce((total, input) => total + BigInt(input.value_sat), 0n) !== inputTotalSat) {
    throw new Error('Verified UTXO parent values do not match the planned input total.');
  }
  const outputTotalSat = inputTotalSat - feeSat;
  if (outputTotalSat < amountSat) throw new Error('UTXO transaction output total is below the requested payout.');

  return {
    network,
    destinationAddress,
    hotWalletAddress,
    amountSat: amountSat.toString(),
    feeRateSatPerVbyte,
    feeSat: feeSat.toString(),
    inputTotalSat: inputTotalSat.toString(),
    outputTotalSat: outputTotalSat.toString(),
    changeSat: changeSat.toString(),
    inputs: prevouts,
  };
}

export async function signUtxoWithdrawalPlan(plan: UtxoWithdrawalPlan): Promise<SignedUtxoWithdrawal> {
  assertLegacyExportableSigningDisabled();
  const { network, destinationAddress, hotWalletAddress } = plan;
  const selectedNetwork = networkConfig(network);
  const wallet = await getHotWallet(network);
  try {
    if (wallet.address !== hotWalletAddress) {
      throw new Error('Hot-wallet address changed after UTXO selection.');
    }
    const amountSat = BigInt(plan.amountSat);
    const feeSat = BigInt(plan.feeSat);
    const inputTotalSat = BigInt(plan.inputTotalSat);
    const changeSat = BigInt(plan.changeSat);
    const minimumFeeSat = BigInt(Math.ceil(
      plan.feeRateSatPerVbyte * estimateVbytes(plan.inputs.length, changeSat > 0n ? 2 : 1),
    ));
    if (
      plan.inputs.length < 1 ||
      plan.inputs.length > MAX_INPUTS ||
      inputTotalSat <= amountSat ||
      feeSat < minimumFeeSat ||
      feeSat <= 0n ||
      inputTotalSat !== amountSat + changeSat + feeSat
    ) {
      throw new Error('Persisted UTXO plan amounts or fee do not reconcile with the selected fee rate.');
    }

    const psbt = new bitcoin.Psbt({ network: selectedNetwork });
    psbt.setVersion(2);
    psbt.setLocktime(0);
    for (const input of plan.inputs) {
      const rawParent = bitcoin.Transaction.fromHex(input.rawTransactionHex);
      if (
        rawParent.getId().toLowerCase() !== input.txid ||
        rawParent.toHex() !== input.rawTransactionHex
      ) {
        throw new Error('UTXO parent transaction changed between selection and signing.');
      }
      const previousOutput = rawParent.outs[input.vout];
      if (
        !previousOutput ||
        previousOutput.value.toString() !== input.value_sat ||
        previousOutput.script.toString('hex') !== input.scriptHex ||
        !previousOutput.script.equals(wallet.script)
      ) {
        throw new Error('UTXO previous-output script/value identity changed before signing.');
      }
      psbt.addInput({
        hash: input.txid,
        index: input.vout,
        sequence: 0xfffffffd,
        witnessUtxo: {
          script: Buffer.from(input.scriptHex, 'hex'),
          value: assertSafeSatoshiNumber(BigInt(input.value_sat)),
        },
      });
    }

    psbt.addOutput({
      address: destinationAddress,
      value: assertSafeSatoshiNumber(amountSat),
    });
    if (changeSat > 0n) {
      if (changeSat < DUST_THRESHOLD_SAT) throw new Error('UTXO change output is below the P2WPKH dust threshold.');
      psbt.addOutput({
        address: hotWalletAddress,
        value: assertSafeSatoshiNumber(changeSat),
      });
    }

    // ECPair v3's Buffer generic types differ from bitcoinjs-lib v6's
    // Signer declaration even though the runtime interface is compatible.
    // Adapt explicitly and normalize both byte arrays to Node Buffers.
    const signer: bitcoin.Signer = {
      publicKey: Buffer.from(wallet.keyPair.publicKey),
      sign: (hash: Buffer) => Buffer.from(wallet.keyPair.sign(hash)),
    };
    psbt.signAllInputs(signer);
    if (!psbt.validateSignaturesOfAllInputs((publicKey, messageHash, signature) =>
      ecc.verify(messageHash, publicKey, signature))) {
      throw new Error('UTXO transaction signature validation failed.');
    }
    psbt.finalizeAllInputs();
    const tx = psbt.extractTransaction();
    const rawTransactionHex = tx.toHex().toLowerCase();
    const txid = tx.getId().toLowerCase();

    const outputs = tx.outs.map((output, index) => {
      const address = bitcoin.address.fromOutputScript(output.script, selectedNetwork);
      return {
        role: index === 0 ? 'payout' as const : 'change' as const,
        index,
        address,
        script_hex: output.script.toString('hex'),
        value_sat: BigInt(output.value).toString(),
      };
    });
    const outputTotalSat = outputs.reduce((total, output) => total + BigInt(output.value_sat), 0n);
    const intent: SignedUtxoIntent = {
      format_version: 1,
      network,
      destination_address: destinationAddress,
      input_total_sat: inputTotalSat.toString(),
      output_total_sat: outputTotalSat.toString(),
      fee_sat: feeSat.toString(),
      inputs: plan.inputs.map((input) => ({
        txid: input.txid,
        vout: input.vout,
        value_sat: input.value_sat,
      })),
      outputs,
    };
    const evidence = verifyBitcoinLikeSignedIntent({
      rawTransactionHex,
      expectedTxHash: txid,
      intent,
      expectedChangeAddress: changeSat > 0n ? hotWalletAddress : null,
    });
    if (!evidence.verified || evidence.feeSat !== feeSat.toString()) {
      throw new Error('Signed UTXO transaction failed independent intent verification: ' +
        (evidence.verified ? 'fee mismatch' : evidence.reason));
    }

    return { network, txid, rawTransactionHex, intent, feeSat: feeSat.toString() };
  } finally {
    wallet.keyPair.privateKey?.fill(0);
  }
}

export async function broadcastSignedUtxoWithdrawal(params: {
  network: UtxoNetwork;
  rawTransactionHex: string;
  expectedTxid: string;
}): Promise<{ txid: string; provider: string }> {
  if (!isValidHexBytes(params.rawTransactionHex, MAX_UTXO_TRANSACTION_HEX_LENGTH) ||
      !/^[0-9a-f]{64}$/.test(params.expectedTxid)) {
    throw new Error('Durable signed UTXO bytes or expected txid are malformed.');
  }
  const tx = bitcoin.Transaction.fromHex(params.rawTransactionHex);
  if (tx.getId().toLowerCase() !== params.expectedTxid ||
      tx.toHex().toLowerCase() !== params.rawTransactionHex) {
    throw new Error('Durable UTXO bytes do not match the expected transaction identity.');
  }

  const [primary, secondary] = getProviders(params.network);
  const providers = [primary, secondary];
  const failures: string[] = [];
  for (const provider of providers) {
    try {
      let returnedTxid = '';
      if (provider.source === 'blockcypher') {
        const response = await fetchWithTimeout(provider.baseUrl + '/txs/push', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ tx: params.rawTransactionHex }),
        });
        const payload = await readJson(response, 64_000);
        const record = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
        returnedTxid = typeof record.hash === 'string'
          ? record.hash.toLowerCase()
          : typeof (record.tx as Record<string, unknown> | undefined)?.hash === 'string'
            ? String((record.tx as Record<string, unknown>).hash).toLowerCase()
            : '';
      } else {
        const response = await fetchWithTimeout(provider.baseUrl + '/tx', {
          method: 'POST',
          headers: { 'content-type': 'text/plain', accept: 'text/plain' },
          body: params.rawTransactionHex,
        });
        if (!response.ok) throw new Error('UTXO broadcast returned HTTP ' + response.status + '.');
        returnedTxid = (await readBoundedResponseText(response, 128)).trim().toLowerCase();
      }
      if (returnedTxid !== params.expectedTxid) {
        throw new Error('UTXO provider returned a different transaction ID.');
      }
      return { txid: returnedTxid, provider: provider.baseUrl };
    } catch (error) {
      failures.push(error instanceof Error ? error.message : 'unknown broadcast error');
    }
  }
  throw new Error('The exact durable UTXO transaction could not be acknowledged by either provider: ' +
    failures.join('; ').slice(0, 600));
}

/** Hash bytes, not the hexadecimal representation; matches the database trigger. */
export function hashSignedUtxoBytes(rawTransactionHex: string): string {
  if (!isValidHexBytes(rawTransactionHex, MAX_UTXO_TRANSACTION_HEX_LENGTH)) {
    throw new Error('Signed UTXO byte representation is malformed.');
  }
  return createHash('sha256').update(Buffer.from(rawTransactionHex, 'hex')).digest('hex');
}

export async function getUtxoWithdrawalHotWalletAddress(network: UtxoNetwork): Promise<string> {
  return getUtxoHotWalletAddress(network);
}
