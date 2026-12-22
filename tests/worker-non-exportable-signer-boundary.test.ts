import assert from 'node:assert/strict';
import Module from 'node:module';
import test from 'node:test';
import * as bitcoin from 'bitcoinjs-lib';
import { ECPairFactory } from 'ecpair';
import { ethers } from 'ethers';
import * as ecc from 'tiny-secp256k1';

bitcoin.initEccLib(ecc);
const ECPair = ECPairFactory(ecc);

// Track every RPC / DB table call made by workers or Vault helpers in isolated tests.
type RpcHandler = (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
type TableQueryResult = { data: unknown; error: unknown };
type FromHandler = (table: string, filters: Array<{ op: string; col: string; val: unknown }>) => TableQueryResult;

let currentRpcHandler: RpcHandler = async (fn) => ({
  data: null,
  error: { message: `UNMOCKED_RPC:${fn}` },
});
let currentFromHandler: FromHandler = (table) => ({
  data: null,
  error: { message: `UNMOCKED_TABLE:${table}` },
});
const rpcAuditLog: Array<{ fn: string; args: Record<string, unknown> }> = [];

function createSupabaseAdminMock() {
  const client = {
    async rpc(fn: string, args: Record<string, unknown> = {}) {
      rpcAuditLog.push({ fn, args });
      return currentRpcHandler(fn, args);
    },
    from(table: string) {
      const filters: Array<{ op: string; col: string; val: unknown }> = [];
      const builder: any = {
        select: () => builder,
        eq: (col: string, val: unknown) => {
          filters.push({ op: 'eq', col, val });
          return builder;
        },
        ilike: (col: string, val: unknown) => {
          filters.push({ op: 'ilike', col, val });
          return builder;
        },
        order: () => builder,
        limit: () => builder,
        insert: async () => currentFromHandler(table, filters),
        maybeSingle: async () => currentFromHandler(table, filters),
        single: async () => currentFromHandler(table, filters),
      };
      return builder;
    },
  };
  return client;
}

const supabaseMock = createSupabaseAdminMock();
const origLoad = (Module as any)._load;
(Module as any)._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'server-only') return {};
  if (
    request === '@/lib/supabase/service-role' ||
    request.endsWith('/lib/supabase/service-role') ||
    request.endsWith('\\lib\\supabase\\service-role')
  ) {
    return {
      supabaseService: supabaseMock,
      getSupabaseServiceClient: () => supabaseMock,
      hasSupabaseServiceConfig: () => true,
    };
  }
  return origLoad.call(this, request, parent, isMain);
};

async function withEnv<T>(overrides: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const previous = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(overrides)) {
    previous.set(k, process.env[k]);
    if (v === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = v;
    }
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of previous.entries()) {
      if (v === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = v;
      }
    }
  }
}

test('fail-closed production custody boundary rejects every signing entrypoint without reading exportable Vault keys', async () => {
  const { processWithdrawalQueue } = await import('../src/jobs/withdrawalWorker');
  const {
    delegateEnergyFromPool,
    fundGasForAddress,
    fundTronGasForAddress,
    runAutomatedSweeperJob,
    sweepBtcDepositAddress,
    sweepLtcDepositAddress,
    sweepTronDepositAddress,
    sweepUserDepositAddress,
    undelegateEnergyToPool,
  } = await import('../src/jobs/sweeperWorker');

  rpcAuditLog.length = 0;
  currentRpcHandler = async (fn, args) => {
    if (fn === 'get_wallet_custody_vault_secret') {
      throw new Error(`FORBIDDEN_EXPORTABLE_SECRET_READ:${String(args.p_secret_name)}`);
    }
    if (fn === 'verify_sweep_ownership') {
      return { data: { valid: true }, error: null };
    }
    return { data: null, error: null };
  };

  await withEnv(
    {
      NODE_ENV: 'production',
      CUSTODY_SIGNER_ENDPOINT: undefined,
      CUSTODY_SIGNER_HMAC_SECRET: undefined,
      CUSTODY_SIGNER_KEY_ID: undefined,
      CUSTODY_ENABLE_NON_EXPORTABLE_SIGNER: undefined,
      ENABLE_WITHDRAWALS: 'true',
      WAYONES_WORKER_ENABLE_WITHDRAWALS: 'true',
      WAYONES_WORKER_ALLOW_BROADCAST: 'true',
      WAYONES_WORKER_ALLOW_SETTLEMENT: 'true',
      WAYONES_WORKER_ENABLE_DEPOSIT_SWEEPER: 'true',
      WAYONES_WORKER_ALLOW_GAS_FUNDING: 'true',
      WAYONES_WORKER_ALLOW_SWEEP_BROADCAST: 'true',
    },
    async () => {
      // Queue/batch entrypoints fail closed at worker/capability gate in production without touching queue or Vault.
      const wdRes = await processWithdrawalQueue('test-worker-prod-1');
      assert.equal(wdRes.processed, false);
      assert.match(String(wdRes.error || ''), /WITHDRAWAL_WORKER_NOT_APPROVED|CUSTODY_SIGNER_NOT_PROVISIONED/);

      const sweepJobRes = await runAutomatedSweeperJob();
      assert.deepEqual(sweepJobRes, []);

      // Even if a caller invokes ANY underlying signing function directly in production,
      // the non-exportable signer gate rejects every path with zero Vault private-key reads.

      const dummyProvider = new ethers.JsonRpcProvider('http://127.0.0.1:8545');
      await assert.rejects(
        () =>
          fundGasForAddress(
            '0x000000000000000000000000000000000000dEaD',
            1_000_000_000_000_000n,
            dummyProvider,
            'sweep-id-prod-1',
            'worker-prod-1',
            'ERC20',
          ),
        /CUSTODY_SIGNER_NOT_PROVISIONED/,
      );

      await assert.rejects(
        () =>
          fundTronGasForAddress(
            'TLa2f6VPqDgRE67v1736s7bJ8Ray5wYjU7',
            1_000_000,
            'sweep-id-prod-2',
            'worker-prod-1',
          ),
        /CUSTODY_SIGNER_NOT_PROVISIONED/,
      );

      await assert.rejects(
        () => delegateEnergyFromPool('sweep-id-prod-3', 'worker-prod-1', 'TLa2f6VPqDgRE67v1736s7bJ8Ray5wYjU7', 65_000),
        /CUSTODY_SIGNER_NOT_PROVISIONED/,
      );

      await assert.rejects(
        () => undelegateEnergyToPool('sweep-id-prod-4', 'worker-prod-1'),
        /CUSTODY_SIGNER_NOT_PROVISIONED/,
      );

      const tronRes = await sweepTronDepositAddress('TLa2f6VPqDgRE67v1736s7bJ8Ray5wYjU7', 1, 'sweep-id-prod-5', 'worker-prod-1');
      assert.equal(tronRes.status, 'FAILED');
      assert.match(String(tronRes.error || ''), /CUSTODY_SIGNER_NOT_PROVISIONED/);

      const btcRes = await sweepBtcDepositAddress('bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', 1, 'sweep-id-prod-6', 'worker-prod-1');
      assert.equal(btcRes.status, 'FAILED');
      assert.match(String(btcRes.error || ''), /CUSTODY_SIGNER_NOT_PROVISIONED/);

      const ltcRes = await sweepLtcDepositAddress('ltc1qw508d6qejxtdg4y5r3zarvary0c5xw7kgmn4n9', 1, 'sweep-id-prod-7', 'worker-prod-1');
      assert.equal(ltcRes.status, 'FAILED');
      assert.match(String(ltcRes.error || ''), /CUSTODY_SIGNER_NOT_PROVISIONED/);

      await assert.rejects(
        () =>
          sweepUserDepositAddress(
            '0x000000000000000000000000000000000000dEaD',
            'ERC20',
            1,
            'USDT',
            'sweep-id-prod-8',
            'worker-prod-1',
          ),
        /CUSTODY_SIGNER_NOT_PROVISIONED/,
      );

      // No Vault secret read should have occurred at all.
      const vaultCalls = rpcAuditLog.filter((c) => c.fn === 'get_wallet_custody_vault_secret');
      assert.equal(vaultCalls.length, 0);
    },
  );
});

test('injected NonExportableSignerProvider executes EVM gas funding and BTC PSBT sweep with zero private-key reads and rejects tampered envelopes (mocked RPC & signer)', async () => {
  const { fundGasForAddress, sweepBtcDepositAddress } = await import('../src/jobs/sweeperWorker');
  const typeImport = await import('../src/lib/custody/non-exportable-signer');

  // Ephemeral test keys live ONLY inside the mocked isolated signer service, never Vault/env.
  const isolatedEvmWallet = ethers.Wallet.createRandom();
  const recipientEvm = ethers.Wallet.createRandom().address;

  const btcChildKeyPair = ECPair.makeRandom({ network: bitcoin.networks.bitcoin });
  const btcChildP2wpkh = bitcoin.payments.p2wpkh({
    pubkey: Buffer.from(btcChildKeyPair.publicKey),
    network: bitcoin.networks.bitcoin,
  });
  const btcChildAddress = btcChildP2wpkh.address!;

  const btcHotKeyPair = ECPair.makeRandom({ network: bitcoin.networks.bitcoin });
  const btcHotAddress = bitcoin.payments.p2wpkh({
    pubkey: Buffer.from(btcHotKeyPair.publicKey),
    network: bitcoin.networks.bitcoin,
  }).address!;

  // Build an authentic confirmed previous BTC transaction paying 250,000 sat to btcChildAddress
  const prevTx = new bitcoin.Transaction();
  prevTx.version = 2;
  prevTx.addInput(Buffer.alloc(32, 0xab), 0);
  prevTx.addOutput(btcChildP2wpkh.output!, 250_000);
  const prevTxHex = prevTx.toHex();
  const prevTxId = prevTx.getId();

  rpcAuditLog.length = 0;
  const capturedIntents: Array<import('../src/lib/custody/non-exportable-signer').SigningIntentContract> = [];
  let broadcastedEvmRaw: string | null = null;
  let broadcastedBtcRaw: string | null = null;

  currentRpcHandler = async (fn, args) => {
    if (fn === 'get_wallet_custody_vault_secret') {
      const secretName = String(args.p_secret_name || '');
      if (secretName === 'wayones_evm_hot_wallet_address') {
        return { data: isolatedEvmWallet.address, error: null };
      }
      if (secretName === 'wayones_btc_hot_wallet_address') {
        return { data: btcHotAddress, error: null };
      }
      throw new Error(`FORBIDDEN_PRIVATE_SECRET_READ:${secretName}`);
    }
    if (fn === 'verify_sweep_ownership' || fn === 'update_sweep_heartbeat' || fn === 'transition_sweep_status') {
      return { data: { valid: true, success: true }, error: null };
    }
    if (fn === 'claim_gas_funding_operation') {
      return { data: { already_funded: false, status: 'PENDING' }, error: null };
    }
    if (fn === 'check_gas_funding_eligibility') {
      return { data: { eligible: true }, error: null };
    }
    if (fn === 'allocate_gas_funding_nonce') {
      return { data: 5, error: null };
    }
    if (
      fn === 'persist_signed_gas_funding' ||
      fn === 'update_gas_funding_operation_status' ||
      fn === 'record_evm_gas_funding_receipt' ||
      fn === 'reserve_utxos_for_sweep' ||
      fn === 'persist_signed_btc_ltc_transaction' ||
      fn === 'update_sweep_operation_status' ||
      fn === 'record_sweep_broadcast_attempt' ||
      fn === 'update_sweep_gas_used'
    ) {
      return { data: { success: true }, error: null };
    }
    return { data: null, error: null };
  };

  currentFromHandler = (table, filters) => {
    if (table === 'gas_funding_operations') return { data: null, error: null };
    if (table === 'crypto_market_prices') return { data: { price_in_fiat: 95000, updated_at: new Date().toISOString() }, error: null };
    const filterValue = (column: string) => filters.find((filter) => filter.col === column)?.val;
    if (table === 'sweep_operations') {
      const sweepId = String(filterValue('id') || '');
      return { data: { deposit_id: sweepId.includes('btc') ? 'deposit-btc-1' : 'deposit-evm-gas-1' }, error: null };
    }
    if (table === 'onchain_deposits') {
      const isBtc = String(filterValue('id') || '').includes('btc');
      return { data: {
        id: isBtc ? 'deposit-btc-1' : 'deposit-evm-gas-1', user_id: 'isolated-test-user',
        network: isBtc ? 'BTC' : 'ERC20', asset_symbol: isBtc ? 'BTC' : 'USDT',
        tx_hash: isBtc ? prevTxId : '0x' + 'ab'.repeat(32), block_number: isBtc ? 850000 : 21000000,
        to_address: isBtc ? btcChildAddress : recipientEvm, block_hash: isBtc ? 'aa'.repeat(32) : '11'.repeat(32),
      }, error: null };
    }
    if (table === 'onchain_kyt_screenings') {
      const isBtc = String(filterValue('operation_id') || '').includes('btc');
      const now = Date.now(); const address = isBtc ? btcChildAddress : recipientEvm;
      const network = isBtc ? 'BTC' : 'ERC20'; const txHash = isBtc ? prevTxId : '0x' + 'ab'.repeat(32);
      const blockNumber = isBtc ? 850000 : 21000000; const blockHash = isBtc ? 'aa'.repeat(32) : '11'.repeat(32);
      return { data: {
        id: isBtc ? 'kyt-deposit-btc-1' : 'kyt-deposit-evm-gas-1', screening_reference: 'provider-screening-reference',
        decision: 'APPROVED', canonical_outcome: 'APPROVED', evaluated_at: new Date(now).toISOString(),
        expires_at: new Date(now + 5 * 60_000).toISOString(), policy_version: 'isolated-test-kyt-v1',
        user_id: 'isolated-test-user', network_code: network, asset_code: isBtc ? 'BTC' : 'USDT', tx_hash: txHash,
        transaction_screening_reference: 'provider-transaction-reference', transaction_risk_score: 0,
        transaction_decision: 'allow', transaction_block_number: blockNumber, transaction_focus_address: address,
        block_hash: blockHash, raw_response_sha256: 'a'.repeat(64), warnings: [], partial_evidence: false,
        deprecated_endpoint_detected: false, participant_addresses: [address],
        sanitized_evidence: { sweepAddressRiskRefresh: true, transactionEvidenceParticipantsComplete: true,
          transactionEvidenceDigest: 'b'.repeat(64), transactionVerificationMethod: isBtc
            ? 'UTXO_CANONICAL_TRANSACTION_AND_OUTPUT' : 'EVM_CANONICAL_RECEIPT_AND_TRANSFER' },
      }, error: null };
    }
    return { data: null, error: null };
  };

  // Build lightweight mocked ethers Provider without requiring a live Ethereum node
  const mockedEvmProvider = {
    async getNetwork() {
      return { chainId: 1n };
    },
    async getBalance(address: string) {
      return address.toLowerCase() === isolatedEvmWallet.address.toLowerCase()
        ? ethers.parseEther('2.0')
        : 0n;
    },
    async getFeeData() {
      return {
        maxFeePerGas: 20_000_000_000n,
        maxPriorityFeePerGas: 2_000_000_000n,
        gasPrice: 20_000_000_000n,
      };
    },
    async getTransactionCount() {
      return 5;
    },
    async broadcastTransaction(rawHex: string) {
      broadcastedEvmRaw = rawHex;
      return { hash: ethers.keccak256(rawHex) };
    },
    async waitForTransaction(txHash: string) {
      return {
        hash: txHash,
        status: 1,
        blockNumber: 21000000,
        blockHash: '0x' + '11'.repeat(32),
        gasUsed: 21000n,
        gasPrice: 20_000_000_000n,
      };
    },
    async getTransactionReceipt(txHash: string) {
      return {
        hash: txHash,
        status: 1,
        blockNumber: 21000000,
        blockHash: '0x' + '11'.repeat(32),
        gasUsed: 21000n,
        gasPrice: 20_000_000_000n,
      };
    },
    async getBlock() {
      return { hash: '0x' + '11'.repeat(32), number: 21000000 };
    },
    async getBlockNumber() {
      return 21000015;
    },
  } as unknown as ethers.Provider;

  const mockRemoteSigner: import('../src/lib/custody/non-exportable-signer').NonExportableSignerProvider = {
    providerName: 'isolated-test-kms-provider',
    async signCanonicalIntent(intent, expectedIntentDigest) {
      capturedIntents.push(intent);
      assert.equal(typeImport.computeCanonicalSigningIntentDigest(intent), expectedIntentDigest);

      if (intent.networkCode === 'ERC20') {
        const signed = await isolatedEvmWallet.signTransaction({
          to: intent.destinationAddress,
          value: BigInt(intent.amountBaseUnits),
          nonce: 5,
          chainId: intent.chainId,
          gasLimit: 21000n,
          maxFeePerGas: 40_000_000_000n,
          maxPriorityFeePerGas: 4_000_000_000n,
          type: 2,
        });
        return {
          signerProvider: 'isolated-test-kms-provider',
          keyId: 'test-evm-key',
          intentDigest: expectedIntentDigest,
          rawSignedTxHex: signed,
          txHash: ethers.keccak256(signed),
          attestedAtIso: new Date().toISOString(),
        };
      }

      if (intent.networkCode === 'BTC') {
        const utxos = intent.policyContext?.utxoInputs || [];
        const outputs = intent.policyContext?.utxoOutputs || [];
        const psbt = new bitcoin.Psbt({ network: bitcoin.networks.bitcoin });
        psbt.setVersion(2);
        psbt.setLocktime(0);
        for (const inp of utxos) {
          psbt.addInput({
            hash: inp.txid,
            index: inp.vout,
            sequence: 0xfffffffd,
            witnessUtxo: {
              script: btcChildP2wpkh.output!,
              value: Number(inp.valueSat),
            },
          });
        }
        for (const out of outputs) {
          psbt.addOutput({ address: out.address, value: Number(out.valueSat) });
        }
        const signer: bitcoin.Signer = {
          publicKey: Buffer.from(btcChildKeyPair.publicKey),
          sign: (hash: Buffer) => Buffer.from(btcChildKeyPair.sign(hash)),
        };
        psbt.signAllInputs(signer);
        psbt.finalizeAllInputs();
        const tx = psbt.extractTransaction();
        return {
          signerProvider: 'isolated-test-kms-provider',
          keyId: 'test-btc-key',
          intentDigest: expectedIntentDigest,
          rawSignedTxHex: tx.toHex(),
          txHash: tx.getId(),
          attestedAtIso: new Date().toISOString(),
        };
      }

      throw new Error(`Unsupported mock network ${intent.networkCode}`);
    },
  };

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes(`/address/${btcChildAddress}/utxo`)) {
      return new Response(
        JSON.stringify([{ txid: prevTxId, vout: 0, value: 250_000, status: { confirmed: true } }]),
        { status: 200 },
      );
    }
    if (url.endsWith(`/tx/${prevTxId}/hex`)) {
      return new Response(prevTxHex, { status: 200 });
    }
    if (url.endsWith(`/tx/${prevTxId}`)) {
      return new Response(
        JSON.stringify({ txid: prevTxId, status: { confirmed: true, block_height: 850000, block_hash: 'aa'.repeat(32) } }),
        { status: 200 },
      );
    }
    if (url.endsWith('/v1/fees/recommended')) {
      return new Response(JSON.stringify({ fastestFee: 20, halfHourFee: 15 }), { status: 200 });
    }
    if (url.endsWith('/tx') && init?.method === 'POST') {
      broadcastedBtcRaw = String(init.body || '');
      return new Response(bitcoin.Transaction.fromHex(broadcastedBtcRaw).getId(), { status: 200 });
    }
    throw new Error(`UNEXPECTED_FETCH_IN_ISOLATED_SIGNER_TEST:${url}`);
  }) as typeof fetch;

  try {
    // 1) Execute EVM gas funding via injected NonExportableSignerProvider
    await fundGasForAddress(
      recipientEvm,
      2_000_000_000_000_000n,
      mockedEvmProvider,
      'sweep-evm-gas-1',
      'worker-evm-1',
      'ERC20',
      undefined,
      { signerProvider: mockRemoteSigner, kytScreeningId: 'kyt-evm-gas-1' },
    );
    assert.ok(broadcastedEvmRaw, 'Expected signed EVM gas-funding transaction to be broadcast');
    const gasIntent = capturedIntents.find((i) => i.operationId === 'gas-sweep-evm-gas-1');
    assert.ok(gasIntent);
    assert.equal(gasIntent.operationType, 'GAS_FUNDING');
    assert.equal(gasIntent.asset, 'ETH');
    assert.equal(gasIntent.chainId, 1);
    assert.equal(gasIntent.policyContext?.kytScreeningId, 'kyt-deposit-evm-gas-1');
    assert.equal(gasIntent.policyContext?.calldataHex, '0x');

    // 2) Execute BTC child sweep via injected NonExportableSignerProvider
    const btcResult = await sweepBtcDepositAddress(
      btcChildAddress,
      7,
      'sweep-btc-1',
      'worker-btc-1',
      { signerProvider: mockRemoteSigner, kytScreeningId: 'kyt-btc-sweep-1' },
    );
    assert.equal(btcResult.status, 'SUCCESS');
    assert.ok(broadcastedBtcRaw);
    const btcIntent = capturedIntents.find((i) => i.operationId === 'sweep-sweep-btc-1');
    assert.ok(btcIntent);
    assert.equal(btcIntent.operationType, 'SWEEP');
    assert.equal(btcIntent.policyContext?.derivationIndex, 7);
    assert.equal(btcIntent.policyContext?.derivationPath, "m/84'/0'/0'/0/7");
    assert.equal(btcIntent.policyContext?.kytScreeningId, 'kyt-deposit-btc-1');

    // 3) Malicious/tampered signer returning wrong recipient must be rejected before persistence or broadcast
    const persistedBeforeTamper = rpcAuditLog.filter((c) => c.fn === 'persist_signed_btc_ltc_transaction').length;
    const tamperedSigner: import('../src/lib/custody/non-exportable-signer').NonExportableSignerProvider = {
      providerName: 'tampered-kms-provider',
      async signCanonicalIntent(intent, expectedIntentDigest) {
        const attackerAddress = ECPair.makeRandom({ network: bitcoin.networks.bitcoin });
        const attackerOut = bitcoin.payments.p2wpkh({
          pubkey: Buffer.from(attackerAddress.publicKey),
          network: bitcoin.networks.bitcoin,
        }).address!;
        const utxos = intent.policyContext?.utxoInputs || [];
        const psbt = new bitcoin.Psbt({ network: bitcoin.networks.bitcoin });
        for (const inp of utxos) {
          psbt.addInput({
            hash: inp.txid,
            index: inp.vout,
            witnessUtxo: { script: btcChildP2wpkh.output!, value: Number(inp.valueSat) },
          });
        }
        psbt.addOutput({ address: attackerOut, value: Number(intent.amountBaseUnits) });
        const s: bitcoin.Signer = {
          publicKey: Buffer.from(btcChildKeyPair.publicKey),
          sign: (hash: Buffer) => Buffer.from(btcChildKeyPair.sign(hash)),
        };
        psbt.signAllInputs(s);
        psbt.finalizeAllInputs();
        const tx = psbt.extractTransaction();
        return {
          signerProvider: 'tampered-kms-provider',
          keyId: 'test-btc-key',
          intentDigest: expectedIntentDigest,
          rawSignedTxHex: tx.toHex(),
          txHash: tx.getId(),
          attestedAtIso: new Date().toISOString(),
        };
      },
    };
    const tamperedRes = await sweepBtcDepositAddress(
      btcChildAddress,
      7,
      'sweep-btc-tampered-2',
      'worker-btc-2',
      { signerProvider: tamperedSigner, kytScreeningId: 'kyt-btc-sweep-2' },
    );
    assert.equal(tamperedRes.status, 'FAILED');
    assert.match(String(tamperedRes.error || ''), /CUSTODY_SIGNER_ENVELOPE_REJECTED:ENVELOPE_UTXO_OUTPUT_OR_CHANGE_MISMATCH|ENVELOPE_UTXO_OUTPUT_OR_CHANGE_MISMATCH/);
    const persistedAfterTamper = rpcAuditLog.filter((c) => c.fn === 'persist_signed_btc_ltc_transaction').length;
    assert.equal(persistedAfterTamper, persistedBeforeTamper, 'Tampered signed envelope must never be persisted to DB');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('prepareUtxoWithdrawalPlan accepts ASCII integer block tip heights after regex fix (mocked UTXO providers)', async () => {
  const { prepareUtxoWithdrawalPlan } = await import('../src/lib/blockchain/utxo-withdrawal');

  const hotKey = ECPair.makeRandom({ network: bitcoin.networks.bitcoin });
  const hotP2wpkh = bitcoin.payments.p2wpkh({
    pubkey: Buffer.from(hotKey.publicKey),
    network: bitcoin.networks.bitcoin,
  });
  const hotAddress = hotP2wpkh.address!;
  const destKey = ECPair.makeRandom({ network: bitcoin.networks.bitcoin });
  const destAddress = bitcoin.payments.p2wpkh({
    pubkey: Buffer.from(destKey.publicKey),
    network: bitcoin.networks.bitcoin,
  }).address!;

  const prevTx = new bitcoin.Transaction();
  prevTx.version = 2;
  prevTx.addInput(Buffer.alloc(32, 0x12), 0);
  prevTx.addOutput(hotP2wpkh.output!, 500_000);
  const prevTxHex = prevTx.toHex();
  const confirmedUtxoTxid = prevTx.getId();
  currentRpcHandler = async (fn, args) => {
    if (fn === 'get_wallet_custody_vault_secret' && args.p_secret_name === 'wayones_btc_hot_wallet_address') {
      return { data: hotAddress, error: null };
    }
    return { data: null, error: null };
  };

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith('/blocks/tip/height')) {
      return new Response('875000', { status: 200 });
    }
    if (url.includes(`/address/${hotAddress}/utxo`)) {
      return new Response(
        JSON.stringify([{ txid: confirmedUtxoTxid, vout: 0, value: 500_000, status: { confirmed: true, block_height: 874990 } }]),
        { status: 200 },
      );
    }
    if (url.endsWith(`/tx/${confirmedUtxoTxid}/hex`)) {
      return new Response(prevTxHex, { status: 200 });
    }
    if (url.includes('blockstream.info') || url.includes('mempool.space')) {
      if (url.endsWith('/v1/fees/recommended')) {
        return new Response(JSON.stringify({ fastestFee: 10, halfHourFee: 8 }), { status: 200 });
      }
      if (url.endsWith('/fee-estimates')) {
        return new Response(JSON.stringify({ '2': 10, '6': 8 }), { status: 200 });
      }
    }
    throw new Error(`UNEXPECTED_UTXO_FETCH:${url}`);
  }) as typeof fetch;

  try {
    await withEnv(
      {
        BTC_MEMPOOL_API: 'https://mempool.space/api',
        BTC_SECONDARY_UTXO_API: 'https://blockstream.info/api',
      },
      async () => {
        const plan = await prepareUtxoWithdrawalPlan({
          network: 'BTC',
          destinationAddress: destAddress,
          amount: '0.00200000',
          maximumFee: '0.00050000',
        });
        assert.equal(plan.network, 'BTC');
        assert.equal(plan.destinationAddress, destAddress);
        assert.equal(plan.inputs.length, 1);
      },
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});
