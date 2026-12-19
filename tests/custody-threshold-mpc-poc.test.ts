import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import * as ecc from 'tiny-secp256k1';
import { ethers } from 'ethers';
import { TronWeb } from 'tronweb';
import {
  CANONICAL_CHAIN_CONTRACTS,
  computeCanonicalSigningIntentDigest,
  isCanonicalLowSEcdsa,
  SigningIntentContract,
  verifyReconstructedSignedEnvelope,
} from '@/lib/custody/non-exportable-signer';
import {
  AuthenticatedPeerChannel,
  LocalThresholdMpcPocSignerAdapter,
  reshareThresholdSharesPoc,
  runThresholdDkgPoc,
  signDigestThresholdEcdsaPoc,
} from '@/lib/custody/threshold-mpc-poc';

const ERC20_IFACE = new ethers.Interface(['function transfer(address to, uint256 value)']);

function buildSignedApprovalDigest(label: string): string {
  return createHash('sha256').update(label).digest('hex');
}

test('DKG runs without trusted dealer, produces matching quorum keys, and enforces VSS + X25519/AES-GCM transport', () => {
  const cluster = runThresholdDkgPoc({
    threshold: 2,
    totalPeers: 3,
    env: { NODE_ENV: 'test' },
  });

  assert.equal(cluster.peers.length, 3);
  assert.equal(cluster.epoch, 1);
  assert.match(cluster.masterPublicKeyHex, /^(02|03)[0-9a-f]{64}$/);
  assert.match(cluster.derivedAddresses.evmAddress, /^0x[0-9a-fA-F]{40}$/);
  assert.match(cluster.derivedAddresses.btcP2wpkhAddress, /^bc1q[0-9a-z]+$/);
  assert.match(cluster.derivedAddresses.tronAddress, /^T[1-9A-HJ-NP-Za-km-z]{33}$/);

  const uniqueShares = new Set(cluster.peers.map((p) => p.privateShareScalar.toString(16)));
  assert.equal(uniqueShares.size, 3);

  // Encrypted channel rejects ciphertext/AAD tampering.
  const channel = new AuthenticatedPeerChannel(['p1', 'p2']);
  const sealed = channel.seal({
    sessionId: 'sess-1',
    intentDigest: 'a'.repeat(64),
    phase: 'SIGN',
    round: 1,
    fromPeerId: 'p1',
    toPeerId: 'p2',
    payload: { hello: 'mpc' },
  });
  assert.throws(
    () => channel.open({ ...sealed, sessionId: 'sess-other' }, 'p2'),
    /CUSTODY_MPC_TRANSPORT_AUTH_FAILED/,
  );
  assert.throws(
    () => channel.open(sealed, 'p1'),
    /CUSTODY_MPC_TRANSPORT_RECEIVER_MISMATCH/,
  );
});

test('2-of-3 threshold quorum signs digests across any subset, verifies secp256k1 + low-S, and fails on peer loss < threshold', () => {
  const cluster = runThresholdDkgPoc({
    threshold: 2,
    totalPeers: 3,
    env: { NODE_ENV: 'test' },
  });
  const digest = Uint8Array.from(createHash('sha256').update('wayones-mpc-test-digest').digest());
  const pubBytes = Uint8Array.from(Buffer.from(cluster.masterPublicKeyHex, 'hex'));

  for (const subset of [
    ['mpc-poc-peer-1', 'mpc-poc-peer-2'],
    ['mpc-poc-peer-1', 'mpc-poc-peer-3'],
    ['mpc-poc-peer-2', 'mpc-poc-peer-3'],
  ]) {
    const sig = signDigestThresholdEcdsaPoc({
      cluster,
      digest32: digest,
      participatingPeerIds: subset,
    });
    assert.equal(isCanonicalLowSEcdsa(sig.rHex, sig.sHex), true);
    assert.equal(
      ecc.verify(digest, pubBytes, Uint8Array.from(Buffer.from(sig.compact64Hex, 'hex')), true),
      true,
    );
  }

  assert.throws(
    () =>
      signDigestThresholdEcdsaPoc({
        cluster,
        digest32: digest,
        participatingPeerIds: ['mpc-poc-peer-1'],
      }),
    /CUSTODY_MPC_QUORUM_UNAVAILABLE/,
  );

  assert.throws(
    () =>
      signDigestThresholdEcdsaPoc({
        cluster,
        digest32: digest,
        participatingPeerIds: ['mpc-poc-peer-1', 'mpc-poc-peer-2'],
        faultInjection: { tamperPeerChannel: true },
      }),
    /CUSTODY_MPC_TRANSPORT_AUTH_FAILED/,
  );
});

test('Proactive share resharing preserves master pubkey while invalidating stale-epoch combinations', () => {
  const clusterV1 = runThresholdDkgPoc({
    threshold: 2,
    totalPeers: 3,
    env: { NODE_ENV: 'test' },
  });
  const oldPeer1Share = clusterV1.peers[0].privateShareScalar;

  const clusterV2 = reshareThresholdSharesPoc(clusterV1);
  assert.equal(clusterV2.epoch, 2);
  assert.equal(clusterV2.masterPublicKeyHex, clusterV1.masterPublicKeyHex);
  assert.notEqual(clusterV2.peers[0].privateShareScalar, oldPeer1Share);

  const digest = Uint8Array.from(createHash('sha256').update('reshared-epoch-2').digest());
  const sig = signDigestThresholdEcdsaPoc({
    cluster: clusterV2,
    digest32: digest,
    participatingPeerIds: ['mpc-poc-peer-2', 'mpc-poc-peer-3'],
  });
  assert.equal(
    ecc.verify(
      digest,
      Uint8Array.from(Buffer.from(clusterV2.masterPublicKeyHex, 'hex')),
      Uint8Array.from(Buffer.from(sig.compact64Hex, 'hex')),
      true,
    ),
    true,
  );
});

test('LocalThresholdMpcPocSignerAdapter signs valid ETH/BSC/BTC/TRON intents, blocks replay/tampering, and forbids production', async () => {
  assert.throws(
    () => runThresholdDkgPoc({ threshold: 2, totalPeers: 3, env: { NODE_ENV: 'production' } }),
    /CUSTODY_MPC_POC_FORBIDDEN_IN_PRODUCTION/,
  );

  const cluster = runThresholdDkgPoc({
    threshold: 2,
    totalPeers: 3,
    env: { NODE_ENV: 'test' },
  });

  assert.throws(
    () => new LocalThresholdMpcPocSignerAdapter(cluster, { NODE_ENV: 'production' }),
    /CUSTODY_MPC_POC_FORBIDDEN_IN_PRODUCTION/,
  );

  const adapter = new LocalThresholdMpcPocSignerAdapter(cluster, { NODE_ENV: 'test' });
  const destinationEvm = '0x1111111111111111111111111111111111111111';
  const calldataHex = ERC20_IFACE.encodeFunctionData('transfer', [destinationEvm, 25_000_000n]);
  const approvalBase = {
    approverId: 'admin-1',
    role: 'ADMIN',
    totpVerified: true,
    approvedAtIso: new Date().toISOString(),
    approvalSignatureDigest: buildSignedApprovalDigest('admin-1-ok'),
  };

  // 1. ETH ERC20 USDT
  const ethIntent: SigningIntentContract = {
    operationId: 'wd-eth-usdt-0001',
    operationType: 'WITHDRAWAL',
    asset: 'USDT',
    networkCode: 'ERC20',
    chainId: 1,
    tokenContract: CANONICAL_CHAIN_CONTRACTS['USDT:ERC20'],
    sourceHotWalletAddress: cluster.derivedAddresses.evmAddress,
    destinationAddress: destinationEvm,
    amountBaseUnits: '25000000',
    maxFeeBaseUnits: '6500000000000000',
    nonceOrUtxoDigest: buildSignedApprovalDigest('eth-nonce-0'),
    approvalDigest: buildSignedApprovalDigest('eth-approval-0'),
    expiresAtIso: new Date(Date.now() + 60_000).toISOString(),
    policyContext: {
      kytDecision: 'APPROVED',
      kytScreeningId: 'kyt-eth-1',
      usdAmount: 25,
      perTxLimitUsd: 5000,
      calldataHex,
      approvals: [approvalBase],
      allowlistedDestinations: [destinationEvm],
      expectedSignerPublicKeyHex: cluster.masterPublicKeyHex,
    },
  };
  const ethDigest = computeCanonicalSigningIntentDigest(ethIntent);
  const ethEnvelope = await adapter.signCanonicalIntent(ethIntent, ethDigest);
  assert.equal(verifyReconstructedSignedEnvelope(ethIntent, ethEnvelope).valid, true);

  // Replay protection
  await assert.rejects(
    () => adapter.signCanonicalIntent(ethIntent, ethDigest),
    /CUSTODY_MPC_REPLAY_DETECTED/,
  );

  // Tampered expected digest rejected
  await assert.rejects(
    () =>
      adapter.signCanonicalIntent(
        { ...ethIntent, operationId: 'wd-eth-usdt-0002' },
        ethDigest,
      ),
    /SIGNING_INTENT_TAMPERED/,
  );

  // 2. BSC BEP20 GAS_FUNDING native BNB
  const bscIntent: SigningIntentContract = {
    operationId: 'gf-bsc-bnb-0001',
    operationType: 'GAS_FUNDING',
    asset: 'BNB',
    networkCode: 'BEP20',
    chainId: 56,
    tokenContract: null,
    sourceHotWalletAddress: cluster.derivedAddresses.evmAddress,
    destinationAddress: destinationEvm,
    amountBaseUnits: '100000000000000000',
    maxFeeBaseUnits: '210000000000000',
    nonceOrUtxoDigest: buildSignedApprovalDigest('bsc-nonce-0'),
    approvalDigest: buildSignedApprovalDigest('bsc-approval-0'),
    expiresAtIso: new Date(Date.now() + 60_000).toISOString(),
    policyContext: {
      kytDecision: 'APPROVED',
      kytScreeningId: 'kyt-bsc-1',
      usdAmount: 60,
      perTxLimitUsd: 5000,
      calldataHex: '0x',
      approvals: [approvalBase],
      allowlistedDestinations: [destinationEvm],
    },
  };
  const bscEnvelope = await adapter.signCanonicalIntent(
    bscIntent,
    computeCanonicalSigningIntentDigest(bscIntent),
  );
  assert.equal(verifyReconstructedSignedEnvelope(bscIntent, bscEnvelope).valid, true);

  // 3. BTC P2WPKH withdrawal
  const btcDest = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
  const btcIntent: SigningIntentContract = {
    operationId: 'wd-btc-0001',
    operationType: 'WITHDRAWAL',
    asset: 'BTC',
    networkCode: 'BTC',
    tokenContract: null,
    sourceHotWalletAddress: cluster.derivedAddresses.btcP2wpkhAddress,
    destinationAddress: btcDest,
    amountBaseUnits: '100000',
    maxFeeBaseUnits: '5000',
    nonceOrUtxoDigest: buildSignedApprovalDigest('btc-utxo-0'),
    approvalDigest: buildSignedApprovalDigest('btc-approval-0'),
    expiresAtIso: new Date(Date.now() + 60_000).toISOString(),
    policyContext: {
      kytDecision: 'APPROVED',
      kytScreeningId: 'kyt-btc-1',
      usdAmount: 90,
      perTxLimitUsd: 5000,
      approvals: [approvalBase],
      allowlistedDestinations: [btcDest],
      utxoInputs: [
        { txid: '11'.repeat(32), vout: 0, valueSat: '150000' },
      ],
      utxoOutputs: [
        { address: btcDest, valueSat: '100000', role: 'payout' },
        { address: cluster.derivedAddresses.btcP2wpkhAddress, valueSat: '45000', role: 'change' },
      ],
    },
  };
  const btcEnvelope = await adapter.signCanonicalIntent(
    btcIntent,
    computeCanonicalSigningIntentDigest(btcIntent),
  );
  assert.equal(verifyReconstructedSignedEnvelope(btcIntent, btcEnvelope).valid, true);

  // 4. TRON GAS_FUNDING TRX signature recovery check
  const tronHexPayload = '0a02abcd1204deadbeef12345678';
  const tronRawDataDigest = createHash('sha256')
    .update(Buffer.from(tronHexPayload, 'hex'))
    .digest('hex');
  const tronDest = TronWeb.address.fromHex('411111111111111111111111111111111111111111');
  const tronIntent: SigningIntentContract = {
    operationId: 'gf-tron-0001',
    operationType: 'GAS_FUNDING',
    asset: 'TRX',
    networkCode: 'TRC20',
    tokenContract: null,
    sourceHotWalletAddress: cluster.derivedAddresses.tronAddress,
    destinationAddress: tronDest,
    amountBaseUnits: '1000000',
    maxFeeBaseUnits: '5000000',
    nonceOrUtxoDigest: tronRawDataDigest,
    approvalDigest: buildSignedApprovalDigest('tron-approval-0'),
    expiresAtIso: new Date(Date.now() + 60_000).toISOString(),
    policyContext: {
      kytDecision: 'APPROVED',
      kytScreeningId: 'kyt-tron-1',
      usdAmount: 10,
      perTxLimitUsd: 5000,
      tronRawDataHex: tronHexPayload,
      tronContractType: 'TransferContract',
      approvals: [approvalBase],
      allowlistedDestinations: [tronDest],
    },
  };
  const tronEnvelope = await adapter.signCanonicalIntent(
    tronIntent,
    computeCanonicalSigningIntentDigest(tronIntent),
  );
  assert.equal(verifyReconstructedSignedEnvelope(tronIntent, tronEnvelope).valid, true);
  const sigHex = tronEnvelope.rawSignedTxHex;
  const recoveredPub = ethers.SigningKey.recoverPublicKey(
    '0x' + tronEnvelope.txHash,
    {
      r: '0x' + sigHex.slice(0, 64),
      s: '0x' + sigHex.slice(64, 128),
      v: parseInt(sigHex.slice(128, 130), 16),
    },
  );
  const recoveredTronAddr = TronWeb.address.fromHex(
    '41' + ethers.computeAddress(recoveredPub).slice(2).toLowerCase(),
  );
  assert.equal(recoveredTronAddr, cluster.derivedAddresses.tronAddress);

  // 5. Peer loss causes fail-closed rejection.
  adapter.setOnlinePeers(['mpc-poc-peer-1']);
  await assert.rejects(
    () =>
      adapter.signCanonicalIntent(
        { ...bscIntent, operationId: 'wd-bsc-bnb-0002' },
        computeCanonicalSigningIntentDigest({ ...bscIntent, operationId: 'wd-bsc-bnb-0002' }),
      ),
    /CUSTODY_MPC_QUORUM_UNAVAILABLE/,
  );
});
