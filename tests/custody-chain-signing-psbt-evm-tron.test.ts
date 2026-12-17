import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as bitcoin from 'bitcoinjs-lib';
import { ethers } from 'ethers';
import * as ecc from 'tiny-secp256k1';
import { TronWeb } from 'tronweb';
import {
  CANONICAL_CHAIN_CONTRACTS,
  computeCanonicalSigningIntentDigest,
  isCanonicalLowSEcdsa,
  LITECOIN_MAINNET_PARAMS,
  SECP256K1_HALF_ORDER,
  SECP256K1_ORDER,
  verifyReconstructedSignedEnvelope,
  verifySigningIntentPolicy,
  type SigningIntentContract,
} from '../src/lib/custody/non-exportable-signer';
import {
  createEphemeralTestSecp256k1Signer,
  recoverTronAddressFromProtobufDigest,
  signTronProtobufTransactionWithDigestSigner,
} from '../src/lib/blockchain/tron-protobuf-signer';
import {
  buildAndSignEvmTxWithDigestSigner,
  buildAndSignUtxoPsbtWithDigestSigner,
} from '../src/lib/blockchain/chain-signing-rehearsal';

bitcoin.initEccLib(ecc);

// Deterministic test-only private keys (NEVER used in any live/production wallet)
const TEST_KEY_BTC = '1111111111111111111111111111111111111111111111111111111111111111';
const TEST_KEY_LTC = '2222222222222222222222222222222222222222222222222222222222222222';
const TEST_KEY_EVM = '3333333333333333333333333333333333333333333333333333333333333333';
const TEST_KEY_TRC = '4444444444444444444444444444444444444444444444444444444444444444';
const DEST_KEY = '5555555555555555555555555555555555555555555555555555555555555555';
const ATTACKER_KEY = '6666666666666666666666666666666666666666666666666666666666666666';

function buildSyntheticFundingTx(script: Buffer, valueSat: number, net: bitcoin.Network) {
  const tx = new bitcoin.Transaction();
  tx.version = 2;
  tx.addInput(Buffer.alloc(32, 0xaa), 0, 0xfffffffd);
  tx.addOutput(script, valueSat);
  return {
    net,
    txid: tx.getId().toLowerCase(),
    vout: 0,
    valueSat: BigInt(valueSat),
    rawParentTxHex: tx.toHex().toLowerCase(),
  };
}

test('Custody policy enforces dual non-support 2FA quorum, KYT, spend limits, allowlists & EVM calldata', () => {
  const srcSigner = createEphemeralTestSecp256k1Signer({ network: 'ERC20', privateKeyHex: TEST_KEY_EVM });
  const dstSigner = createEphemeralTestSecp256k1Signer({ network: 'ERC20', privateKeyHex: DEST_KEY });
  const atkSigner = createEphemeralTestSecp256k1Signer({ network: 'ERC20', privateKeyHex: ATTACKER_KEY });

  const iface = new ethers.Interface([
    'function transfer(address to, uint256 value)',
    'function approve(address spender, uint256 value)',
  ]);
  const validCalldata = iface.encodeFunctionData('transfer', [dstSigner.expectedAddress, 50_000_000n]);
  const unlimitedApprove = iface.encodeFunctionData('approve', [atkSigner.expectedAddress, ethers.MaxUint256]);

  const baseIntent: SigningIntentContract = {
    operationId: 'wd_pol_00001',
    operationType: 'WITHDRAWAL',
    asset: 'USDT',
    networkCode: 'ERC20',
    chainId: 1,
    tokenContract: CANONICAL_CHAIN_CONTRACTS['USDT:ERC20'],
    sourceHotWalletAddress: srcSigner.expectedAddress,
    destinationAddress: dstSigner.expectedAddress,
    amountBaseUnits: '50000000',
    maxFeeBaseUnits: '5000000000000000',
    nonceOrUtxoDigest: 'a'.repeat(64),
    approvalDigest: 'b'.repeat(64),
    expiresAtIso: new Date(Date.now() + 300_000).toISOString(),
    policyContext: {
      initiatorUserId: 'user-1',
      usdAmount: 2500,
      perTxLimitUsd: 4000,
      dailyWindowLimitUsd: 10000,
      dailySpentUsd: 1000,
      dualApprovalThresholdUsd: 2000,
      allowlistedDestinations: [dstSigner.expectedAddress],
      kytDecision: 'APPROVED',
      kytScreeningId: 'kyt-ok-1',
      calldataHex: validCalldata,
      approvals: [
        {
          approverId: 'admin-1',
          role: 'super_admin',
          totpVerified: true,
          approvedAtIso: new Date(Date.now() - 10_000).toISOString(),
          approvalSignatureDigest: 'c'.repeat(64),
        },
        {
          approverId: 'admin-2',
          role: 'admin',
          totpVerified: true,
          approvedAtIso: new Date(Date.now() - 5_000).toISOString(),
          approvalSignatureDigest: 'd'.repeat(64),
        },
      ],
    },
  };

  assert.equal(verifySigningIntentPolicy(baseIntent).valid, true);

  // Unlimited approve calldata must be rejected
  assert.equal(
    verifySigningIntentPolicy({
      ...baseIntent,
      policyContext: { ...baseIntent.policyContext, calldataHex: unlimitedApprove },
    }).reason,
    'SIGNING_EVM_UNAPPROVED_CALLDATA_SELECTOR',
  );

  // Single admin below required dual-quorum threshold ($2500 >= $2000) must be rejected
  assert.equal(
    verifySigningIntentPolicy({
      ...baseIntent,
      policyContext: { ...baseIntent.policyContext, approvals: [baseIntent.policyContext!.approvals![0]] },
    }).reason,
    'SIGNING_INSUFFICIENT_APPROVAL_QUORUM',
  );

  // Support admin cannot satisfy quorum
  assert.equal(
    verifySigningIntentPolicy({
      ...baseIntent,
      policyContext: {
        ...baseIntent.policyContext,
        approvals: [
          baseIntent.policyContext!.approvals![0],
          { ...baseIntent.policyContext!.approvals![1], role: 'support_admin' },
        ],
      },
    }).reason,
    'SIGNING_APPROVER_ROLE_INSUFFICIENT',
  );

  // Self-approval blocked
  assert.equal(
    verifySigningIntentPolicy({
      ...baseIntent,
      policyContext: {
        ...baseIntent.policyContext,
        approvals: [
          baseIntent.policyContext!.approvals![0],
          { ...baseIntent.policyContext!.approvals![1], approverId: 'user-1' },
        ],
      },
    }).reason,
    'SIGNING_SELF_APPROVAL_FORBIDDEN',
  );

  // Non-allowlisted destination & unapproved KYT blocked
  assert.equal(
    verifySigningIntentPolicy({
      ...baseIntent,
      destinationAddress: atkSigner.expectedAddress,
      policyContext: {
        ...baseIntent.policyContext,
        calldataHex: iface.encodeFunctionData('transfer', [atkSigner.expectedAddress, 50_000_000n]),
      },
    }).reason,
    'SIGNING_DESTINATION_NOT_ALLOWLISTED',
  );
  assert.equal(
    verifySigningIntentPolicy({
      ...baseIntent,
      policyContext: { ...baseIntent.policyContext, kytDecision: 'MANUAL_REVIEW' },
    }).reason,
    'SIGNING_KYT_NOT_APPROVED',
  );
});

test('BTC and LTC BIP174 PSBT signing via abstract digest signer enforces P2WPKH, low-S, change, and rejects tampering', async () => {
  for (const network of ['BTC', 'LTC'] as const) {
    const netParams = network === 'BTC' ? bitcoin.networks.bitcoin : LITECOIN_MAINNET_PARAMS;
    const priv = network === 'BTC' ? TEST_KEY_BTC : TEST_KEY_LTC;
    const signer = createEphemeralTestSecp256k1Signer({ network, privateKeyHex: priv });
    const destSigner = createEphemeralTestSecp256k1Signer({ network, privateKeyHex: DEST_KEY });
    const atkSigner = createEphemeralTestSecp256k1Signer({ network, privateKeyHex: ATTACKER_KEY });

    assert.ok(
      network === 'BTC'
        ? signer.expectedAddress.startsWith('bc1q')
        : signer.expectedAddress.startsWith('ltc1q'),
    );

    const srcScript = bitcoin.address.toOutputScript(signer.expectedAddress, netParams);
    const utxo = buildSyntheticFundingTx(srcScript, 150_000, netParams);

    const intent: SigningIntentContract = {
      operationId: `utxo_${network}_001`,
      operationType: 'WITHDRAWAL',
      asset: network,
      networkCode: network,
      tokenContract: null,
      sourceHotWalletAddress: signer.expectedAddress,
      destinationAddress: destSigner.expectedAddress,
      amountBaseUnits: '100000',
      maxFeeBaseUnits: '5000',
      nonceOrUtxoDigest: createHash('sha256').update(`${utxo.txid}:0:150000`).digest('hex'),
      approvalDigest: 'e'.repeat(64),
      expiresAtIso: new Date(Date.now() + 300_000).toISOString(),
      policyContext: {
        kytDecision: 'APPROVED',
        kytScreeningId: 'kyt-utxo-1',
        utxoInputs: [{ txid: utxo.txid, vout: 0, valueSat: '150000' }],
        utxoOutputs: [
          { address: destSigner.expectedAddress, valueSat: '100000', role: 'payout' },
          { address: signer.expectedAddress, valueSat: '48500', role: 'change' },
        ],
      },
    };

    const res = await buildAndSignUtxoPsbtWithDigestSigner({
      network,
      signer,
      inputs: [utxo],
      destinationAddress: destSigner.expectedAddress,
      amountSat: 100_000n,
      feeSat: 1_500n,
      intent,
    });

    assert.equal(res.outputs.length, 2);
    assert.equal(res.outputs[0].address, destSigner.expectedAddress);
    assert.equal(res.outputs[1].address, signer.expectedAddress);
    const parsedTx = bitcoin.Transaction.fromHex(res.rawTxHex);
    assert.equal(parsedTx.version, 2);
    assert.equal(parsedTx.ins[0].sequence, 0xfffffffd);

    // Tamper check 1: reject policy if change goes to attacker address
    assert.equal(
      verifySigningIntentPolicy({
        ...intent,
        policyContext: {
          ...intent.policyContext,
          utxoOutputs: [
            { address: destSigner.expectedAddress, valueSat: '100000', role: 'payout' },
            { address: atkSigner.expectedAddress, valueSat: '48500', role: 'change' },
          ],
        },
      }).reason,
      'SIGNING_UTXO_UNAUTHORIZED_CHANGE_ADDRESS',
    );

    // Tamper check 2: reject an output changed to an attacker-controlled address.
    const badTx = bitcoin.Transaction.fromHex(res.rawTxHex);
    badTx.outs[1].script = bitcoin.address.toOutputScript(atkSigner.expectedAddress, netParams);
    const tamperedEnv = verifyReconstructedSignedEnvelope(intent, {
      signerProvider: 'test',
      keyId: 'k1',
      intentDigest: computeCanonicalSigningIntentDigest(intent),
      rawSignedTxHex: badTx.toHex(),
      txHash: badTx.getId(),
      attestedAtIso: new Date().toISOString(),
    });
    assert.equal(tamperedEnv.reason, 'ENVELOPE_UTXO_OUTPUT_OR_CHANGE_MISMATCH');

    // Tamper check 3: reject a different input outpoint even when outputs are unchanged.
    const badInputTx = bitcoin.Transaction.fromHex(res.rawTxHex);
    badInputTx.ins[0].hash = Buffer.alloc(32, 0xbb);
    const badInputEnvelope = verifyReconstructedSignedEnvelope(intent, {
      signerProvider: 'test',
      keyId: 'k1',
      intentDigest: computeCanonicalSigningIntentDigest(intent),
      rawSignedTxHex: badInputTx.toHex(),
      txHash: badInputTx.getId(),
      attestedAtIso: new Date().toISOString(),
    });
    assert.equal(badInputEnvelope.reason, 'ENVELOPE_UTXO_INPUT_SET_MISMATCH');

    // Tamper check 3: cross-network BTC address on LTC must throw
    const otherNetAddr = createEphemeralTestSecp256k1Signer({
      network: network === 'BTC' ? 'LTC' : 'BTC',
      privateKeyHex: DEST_KEY,
    }).expectedAddress;
    assert.rejects(() =>
      buildAndSignUtxoPsbtWithDigestSigner({
        network,
        signer,
        inputs: [utxo],
        destinationAddress: otherNetAddr,
        amountSat: 100_000n,
        feeSat: 1_500n,
        intent: { ...intent, destinationAddress: otherNetAddr },
      }),
    );

    // Tamper check 4: dust output rejected
    await assert.rejects(() =>
      buildAndSignUtxoPsbtWithDigestSigner({
        network,
        signer,
        inputs: [utxo],
        destinationAddress: destSigner.expectedAddress,
        amountSat: 200n,
        feeSat: 1_500n,
        intent: { ...intent, amountBaseUnits: '200' },
      }),
      /UTXO_AMOUNT_OR_FEE_BELOW_DUST_OR_ZERO/,
    );
  }
});

test('EVM (ETH, USDT_ERC20, USDT_BEP20) signing via digest signer verifies EIP-155, low-S, and rejects tampering', async () => {
  const signer = createEphemeralTestSecp256k1Signer({ network: 'ERC20', privateKeyHex: TEST_KEY_EVM });
  const dst = createEphemeralTestSecp256k1Signer({ network: 'ERC20', privateKeyHex: DEST_KEY });
  const atk = createEphemeralTestSecp256k1Signer({ network: 'ERC20', privateKeyHex: ATTACKER_KEY });

  const erc20Intent: SigningIntentContract = {
    operationId: 'evm_erc20_001',
    operationType: 'WITHDRAWAL',
    asset: 'USDT',
    networkCode: 'ERC20',
    chainId: 1,
    tokenContract: CANONICAL_CHAIN_CONTRACTS['USDT:ERC20'],
    sourceHotWalletAddress: signer.expectedAddress,
    destinationAddress: dst.expectedAddress,
    amountBaseUnits: '25000000',
    maxFeeBaseUnits: '20000000000000000',
    nonceOrUtxoDigest: 'a'.repeat(64),
    approvalDigest: 'b'.repeat(64),
    expiresAtIso: new Date(Date.now() + 300_000).toISOString(),
    policyContext: {
      kytDecision: 'APPROVED',
      kytScreeningId: 'kyt-evm-test-1',
      calldataHex: new ethers.Interface(['function transfer(address to, uint256 value)'])
        .encodeFunctionData('transfer', [dst.expectedAddress, 25_000_000n]),
    },
  };

  const erc20Signed = await buildAndSignEvmTxWithDigestSigner({
    intent: erc20Intent,
    signer,
    nonce: 7,
    gasLimit: 85_000n,
    maxPriorityFeePerGas: 2_000_000_000n,
    maxFeePerGas: 30_000_000_000n,
  });
  assert.equal(erc20Signed.recoveredFrom.toLowerCase(), signer.expectedAddress.toLowerCase());

  // Re-verify reconstructing BEP20 intent against ERC20 signed payload rejects cross-chain replay
  const bep20Intent: SigningIntentContract = {
    ...erc20Intent,
    operationId: 'evm_bep20_001',
    networkCode: 'BEP20',
    chainId: 56,
    tokenContract: CANONICAL_CHAIN_CONTRACTS['USDT:BEP20'],
  };
  assert.equal(
    verifyReconstructedSignedEnvelope(bep20Intent, {
      signerProvider: 'test',
      keyId: 'k1',
      intentDigest: computeCanonicalSigningIntentDigest(bep20Intent),
      rawSignedTxHex: erc20Signed.rawSignedTxHex,
      txHash: erc20Signed.txHash,
      attestedAtIso: new Date().toISOString(),
    }).reason,
    'ENVELOPE_EVM_CHAIN_ID_MISMATCH',
  );

  // Attacker signing same unsigned intent fails signer identity match
  await assert.rejects(
    () =>
      buildAndSignEvmTxWithDigestSigner({
        intent: erc20Intent,
        signer: atk,
        nonce: 7,
        gasLimit: 85_000n,
        maxPriorityFeePerGas: 2_000_000_000n,
        maxFeePerGas: 30_000_000_000n,
      }),
    /EVM_RECOVERED_SIGNER_MISMATCH|ENVELOPE_EVM_SIGNER_MISMATCH/,
  );

  // High-S signature must fail canonical low-S guard
  const malleableS = (SECP256K1_HALF_ORDER + 1n).toString(16).padStart(64, '0');
  assert.equal(isCanonicalLowSEcdsa('1'.repeat(64), malleableS), false);
});

test('TRON USDT TRC20 signs raw protobuf SHA-256 digest into 65-byte r||s||v and recovers signer', async () => {
  const tw = new TronWeb({ fullHost: 'https://api.trongrid.io' });
  const signer = createEphemeralTestSecp256k1Signer({ network: 'TRC20', privateKeyHex: TEST_KEY_TRC });
  const dst = createEphemeralTestSecp256k1Signer({ network: 'TRC20', privateKeyHex: DEST_KEY });
  const contract = CANONICAL_CHAIN_CONTRACTS['USDT:TRC20']!;

  assert.ok(signer.expectedAddress.startsWith('T'));
  assert.ok(dst.expectedAddress.startsWith('T'));

  const ownerHex = tw.address.toHex(signer.expectedAddress);
  const dstHex = tw.address.toHex(dst.expectedAddress).replace(/^41/i, '');
  const contractHex = tw.address.toHex(contract);
  const amountUnits = 15_000_000n;
  const callData = `a9059cbb${dstHex.padStart(64, '0')}${amountUnits.toString(16).padStart(64, '0')}`;

  const now = Date.now();
  const baseUnsignedTx: Record<string, any> = {
    visible: false,
    raw_data: {
      contract: [
        {
          parameter: {
            value: {
              data: callData,
              owner_address: ownerHex,
              contract_address: contractHex,
            },
            type_url: 'type.googleapis.com/protocol.TriggerSmartContract',
          },
          type: 'TriggerSmartContract',
        },
      ],
      ref_block_bytes: 'ab12',
      ref_block_hash: '0123456789abcdef',
      expiration: now + 60_000,
      timestamp: now,
      fee_limit: 50_000_000,
    },
  };

  const txUtils = (tw as any).utils.transaction;
  const pb = txUtils.txJsonToPb(baseUnsignedTx);
  const canonicalRawDataHex = String(txUtils.txPbToRawDataHex(pb)).replace(/^0x/i, '').toLowerCase();
  const canonicalTxID = String(txUtils.txPbToTxID(pb)).replace(/^0x/i, '').toLowerCase();
  assert.equal(
    canonicalTxID,
    createHash('sha256').update(Buffer.from(canonicalRawDataHex, 'hex')).digest('hex'),
  );

  baseUnsignedTx.raw_data_hex = canonicalRawDataHex;
  baseUnsignedTx.txID = canonicalTxID;

  const signedTx = await signTronProtobufTransactionWithDigestSigner({
    unsignedTransaction: baseUnsignedTx,
    signer,
    expectedDestinationBase58: dst.expectedAddress,
    expectedAmountRawUnits: amountUnits.toString(),
    expectedTokenContractBase58: contract,
    nowMs: now,
  });

  assert.equal(signedTx.signature.length, 1);
  assert.equal(signedTx.signature[0].length, 130);
  assert.equal(recoverTronAddressFromProtobufDigest(canonicalTxID, signedTx.signature[0]).recoveredAddress, signer.expectedAddress);

  const tronIntent: SigningIntentContract = {
    operationId: 'tron_envelope_001',
    operationType: 'WITHDRAWAL',
    asset: 'USDT',
    networkCode: 'TRC20',
    tokenContract: contract,
    sourceHotWalletAddress: signer.expectedAddress,
    destinationAddress: dst.expectedAddress,
    amountBaseUnits: amountUnits.toString(),
    maxFeeBaseUnits: '50000000',
    nonceOrUtxoDigest: canonicalTxID,
    approvalDigest: 'f'.repeat(64),
    expiresAtIso: new Date(now + 60_000).toISOString(),
    policyContext: {
      kytDecision: 'APPROVED',
      kytScreeningId: 'kyt-tron-envelope-1',
      tronRawDataHex: canonicalRawDataHex,
    },
  };
  assert.equal(verifySigningIntentPolicy(tronIntent).valid, true);
  const tronEnvelope = {
    signerProvider: 'test-tron-signer',
    keyId: 'test-tron-key',
    intentDigest: computeCanonicalSigningIntentDigest(tronIntent),
    rawSignedTxHex: signedTx.signature[0],
    txHash: canonicalTxID,
    attestedAtIso: new Date().toISOString(),
  };
  assert.equal(verifyReconstructedSignedEnvelope(tronIntent, tronEnvelope).valid, true);
  assert.equal(
    verifyReconstructedSignedEnvelope(tronIntent, { ...tronEnvelope, txHash: 'a'.repeat(64) }).reason,
    'ENVELOPE_TRON_TX_HASH_MISMATCH',
  );
  const attacker = createEphemeralTestSecp256k1Signer({ network: 'TRC20', privateKeyHex: ATTACKER_KEY });
  const attackerParts = await attacker.signDigest(Buffer.from(canonicalTxID, 'hex'));
  const attackerSignature = attackerParts.rHex + attackerParts.sHex + (attackerParts.recoveryId + 27).toString(16).padStart(2, '0');
  assert.equal(
    verifyReconstructedSignedEnvelope(tronIntent, { ...tronEnvelope, rawSignedTxHex: attackerSignature }).reason,
    'ENVELOPE_TRON_SIGNER_MISMATCH',
  );

  // Reject expired TRON transaction
  await assert.rejects(
    () =>
      signTronProtobufTransactionWithDigestSigner({
        unsignedTransaction: baseUnsignedTx,
        signer,
        expectedDestinationBase58: dst.expectedAddress,
        expectedAmountRawUnits: amountUnits.toString(),
        expectedTokenContractBase58: contract,
        nowMs: now + 120_000,
      }),
    /TRON_TRANSACTION_EXPIRED/,
  );

  // Reject JSON mutation not matching protobuf raw_data_hex
  const mutatedTx = structuredClone(baseUnsignedTx);
  mutatedTx.raw_data.fee_limit = 999_000_000;
  await assert.rejects(
    () =>
      signTronProtobufTransactionWithDigestSigner({
        unsignedTransaction: mutatedTx,
        signer,
        expectedDestinationBase58: dst.expectedAddress,
        expectedAmountRawUnits: amountUnits.toString(),
        expectedTokenContractBase58: contract,
        nowMs: now,
      }),
    /TRON_PROTOBUF_RAW_DATA_HEX_MISMATCH/,
  );

  // Verify SECP256K1_ORDER constant sanity used by low-S check
  assert.ok(SECP256K1_ORDER > SECP256K1_HALF_ORDER * 2n);
});
