import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as bitcoin from 'bitcoinjs-lib';
import { ethers } from 'ethers';
import * as ecc from 'tiny-secp256k1';

import { deriveAllDepositAddressesFromXpubs } from '../src/lib/crypto/hd-derivation';
import {
  buildUnsignedBitcoinPsbtForIntent,
  CANONICAL_CHAIN_CONTRACTS,
  computeCanonicalSigningIntentDigest,
  RemoteKmsSignerAdapter,
  type SigningIntentContract,
} from '../src/lib/custody/non-exportable-signer';
import {
  deriveEd25519PublicKeyHex,
  signPolicyAuthorizationPayload,
  type PolicyAuthorizationPayload,
  type SignedPolicyAuthorization,
} from '../src/lib/custody/policy-authorization-attestor';

bitcoin.initEccLib(ecc);

const BIN_CANDIDATES = [
  join(process.cwd(), 'services/custody-signer/target/release/wayones-custody-signer.exe'),
  join(process.cwd(), 'services/custody-signer/target/debug/wayones-custody-signer.exe'),
  join(process.cwd(), 'services/custody-signer/target/release/wayones-custody-signer'),
  join(process.cwd(), 'services/custody-signer/target/debug/wayones-custody-signer'),
];

const SIGNER_BIN = BIN_CANDIDATES.find((p) => existsSync(p)) ?? '';

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(url: string, proc: ChildProcess, label: string): Promise<void> {
  for (let i = 0; i < 40; i += 1) {
    if (proc.exitCode !== null) {
      throw new Error(`${label} exited prematurely with code ${proc.exitCode}`);
    }
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`${label} failed to become healthy at ${url}`);
}

function generateSecp256k1KeyPair(): { privHex: string; compressedPubHex: string } {
  while (true) {
    const priv = randomBytes(32);
    if (!ecc.isPrivate(priv)) continue;
    const pub = ecc.pointFromScalar(priv, true);
    if (pub) {
      return {
        privHex: priv.toString('hex'),
        compressedPubHex: Buffer.from(pub).toString('hex'),
      };
    }
  }
}

function makeSignedPolicy(params: {
  intent: SigningIntentContract;
  intentDigest: string;
  keyId: string;
  attestationId: string;
  attestorKeyId: string;
  attestorSeedHex: string;
}): SignedPolicyAuthorization {
  const now = Date.now();
  const payload: PolicyAuthorizationPayload = {
    version: 'wayones-policy-attestation-v1',
    attestationId: params.attestationId,
    keyId: params.keyId,
    operationId: params.intent.operationId,
    operationType: params.intent.operationType,
    initiatorUserId: params.intent.policyContext?.initiatorUserId ?? 'e2e-user-1',
    asset: params.intent.asset,
    networkCode: params.intent.networkCode,
    chainId: params.intent.chainId ?? null,
    tokenContract: params.intent.tokenContract ?? null,
    sourceHotWalletAddress: params.intent.sourceHotWalletAddress,
    destinationAddress: params.intent.destinationAddress,
    amountBaseUnits: params.intent.amountBaseUnits,
    maxFeeBaseUnits: params.intent.maxFeeBaseUnits,
    intentDigest: params.intentDigest,
    kytScreeningId: params.intent.policyContext?.kytScreeningId ?? '11111111-1111-4111-8111-111111111111',
    kytProviderName: 'publicaml',
    kytDecision: 'APPROVED',
    kytOutcome: 'APPROVED',
    kytEvaluatedAtIso: params.intent.policyContext?.kytEvaluatedAtIso ?? new Date(now).toISOString(),
    kytRawResponseSha256: createHash('sha256').update(`publicaml-${params.attestationId}`).digest('hex'),
    kytVerificationMode: 'SERVER_DB_VERIFIED',
    approvalsRequired: 1,
    approvedBy: [
      {
        approverId: 'e2e-admin-1',
        role: 'super_admin',
        approvalRecordId: `apr-${params.attestationId}`,
        aal2SessionVerifiedAtIso: new Date(now - 10_000).toISOString(),
        approvalDigest: createHash('sha256').update(`apr-${params.attestationId}`).digest('hex'),
      },
    ],
    policyVersion: 'stage7-v1',
    issuedAtIso: new Date(now - 5_000).toISOString(),
    expiresAtIso: new Date(now + 5 * 60_000).toISOString(),
  };
  return signPolicyAuthorizationPayload(payload, params.attestorKeyId, params.attestorSeedHex);
}

test(
  'Cross-language E2E: distributed DKG/Refresh/Repair across 3 live peer OS daemons + gateway + BIP-32 parity + restart & failover',
  { skip: !SIGNER_BIN ? 'Rust custody-signer binary not compiled yet.' : false },
  async () => {
    const workDir = mkdtempSync(join(tmpdir(), 'wayones-rust-mpc-e2e-'));
    const children: ChildProcess[] = [];

    const stopProc = (p: ChildProcess | undefined) => {
      if (p && p.exitCode === null) {
        try {
          p.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
    };

    try {
      const keyId = 'wayones-e2e-2026';
      const hmacSecret = randomBytes(32).toString('hex');
      const gwEdSeed = randomBytes(32).toString('hex');
      const gwEdPub = deriveEd25519PublicKeyHex(gwEdSeed);
      const gwEdKeyFile = join(workDir, 'gw.ed25519.key');
      writeFileSync(gwEdKeyFile, gwEdSeed, 'utf8');

      const attestorKeyId = 'e2e-attestor-1';
      const attestorSeed = randomBytes(32).toString('hex');
      const attestorPub = deriveEd25519PublicKeyHex(attestorSeed);
      const trustedAttestorsEnv = `${attestorKeyId}=${attestorPub}`;

      const p1Port = await getFreePort();
      const p2Port = await getFreePort();
      const p3Port = await getFreePort();
      let gwPort = await getFreePort();
      const peerPorts = [p1Port, p2Port, p3Port];

      const peerKeys = [1, 2, 3].map((partyIdx) => {
        const edSeed = randomBytes(32).toString('hex');
        const edPub = deriveEd25519PublicKeyHex(edSeed);
        const box = generateSecp256k1KeyPair();
        const kekHex = randomBytes(32).toString('hex');
        const edFile = join(workDir, `peer-${partyIdx}.ed25519.key`);
        const boxFile = join(workDir, `peer-${partyIdx}.box.key`);
        const kekFile = join(workDir, `peer-${partyIdx}.kek.key`);
        writeFileSync(edFile, edSeed, 'utf8');
        writeFileSync(boxFile, box.privHex, 'utf8');
        writeFileSync(kekFile, kekHex, 'utf8');
        return { partyIdx, edPub, boxPub: box.compressedPubHex, edFile, boxFile, kekFile, kekHex };
      });

      const peerDirectorySpec = peerKeys
        .map((pk, idx) => `${pk.partyIdx}=http://127.0.0.1:${peerPorts[idx]}|${pk.edPub}|${pk.boxPub}`)
        .join(',');

      const spawnPeer = async (partyIdx: number, customShareDir?: string, customKekFile?: string): Promise<ChildProcess> => {
        const pk = peerKeys[partyIdx - 1];
        const shareDir = customShareDir ?? join(workDir, `peer-${partyIdx}`);
        const proc = spawn(SIGNER_BIN, ['peer'], {
          env: {
            ...process.env,
            CUSTODY_ENV: 'test',
            // This harness runs isolated loopback-only peer daemons. Production
            // still hard-requires HTTPS + pinned SANs; the explicit test flag is
            // accepted only because CUSTODY_ENV is not production.
            CUSTODY_ALLOW_INSECURE_LOOPBACK: 'true',
            CUSTODY_PEER_INDEX: String(partyIdx),
            CUSTODY_PEER_LISTEN: `127.0.0.1:${peerPorts[partyIdx - 1]}`,
            CUSTODY_PEER_ED25519_KEY_FILE: pk.edFile,
            CUSTODY_PEER_BOX_PRIVKEY_FILE: pk.boxFile,
            CUSTODY_TRUSTED_GATEWAY_PUBKEY_HEX: gwEdPub,
            CUSTODY_PEER_DIRECTORY: peerDirectorySpec,
            CUSTODY_TRUSTED_ATTESTOR_PUBKEYS: trustedAttestorsEnv,
            CUSTODY_PEER_SHARE_DIR: shareDir,
            CUSTODY_ALLOWED_KEY_IDS: keyId,
            CUSTODY_PEER_STATE_DB: join(workDir, `peer-${partyIdx}-state.db`),
            CUSTODY_PEER_KEK_FILE: customKekFile ?? pk.kekFile,
          },
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });
        children.push(proc);
        await waitForHealth(`http://127.0.0.1:${peerPorts[partyIdx - 1]}/healthz`, proc, `peer-${partyIdx}`);
        return proc;
      };

      const spawnGateway = async (port: number): Promise<ChildProcess> => {
        const proc = spawn(SIGNER_BIN, ['gateway'], {
          env: {
            ...process.env,
            CUSTODY_ENV: 'test',
            CUSTODY_ALLOW_INSECURE_LOOPBACK: 'true',
            CUSTODY_GATEWAY_LISTEN: `127.0.0.1:${port}`,
            CUSTODY_SIGNER_HMAC_SECRET: hmacSecret,
            CUSTODY_GATEWAY_ED25519_KEY_FILE: gwEdKeyFile,
            CUSTODY_TRUSTED_ATTESTOR_PUBKEYS: trustedAttestorsEnv,
            CUSTODY_ALLOWED_KEY_IDS: keyId,
            CUSTODY_THRESHOLD: '2',
            CUSTODY_PEER_ENDPOINTS: peerDirectorySpec,
            CUSTODY_GATEWAY_STATE_DB: join(workDir, 'gateway-state.db'),
          },
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });
        children.push(proc);
        await waitForHealth(`http://127.0.0.1:${port}/healthz`, proc, 'gateway');
        return proc;
      };

      // 1. Boot 3 SEPARATE OS peer daemons BEFORE DKG (each generates & seals only its own share)
      const peerProcs: ChildProcess[] = [
        await spawnPeer(1),
        await spawnPeer(2),
        await spawnPeer(3),
      ];

      // 2a. Ceremony commands must reject plaintext http:// unless CUSTODY_ALLOW_INSECURE_LOOPBACK=true
      const pkgPath = join(workDir, `${keyId}.public_package.json`);
      assert.throws(
        () =>
          execFileSync(SIGNER_BIN, ['distributed-dkg', keyId, pkgPath], {
            env: {
              ...process.env,
              CUSTODY_GATEWAY_ED25519_KEY_FILE: gwEdKeyFile,
              CUSTODY_PEER_ENDPOINTS: peerDirectorySpec,
            },
            encoding: 'utf8',
            windowsHide: true,
          }),
        /CUSTODY_PEER_URL_MUST_BE_HTTPS/,
      );

      // 2b. Run genuine distributed DKG (zero KEKs or private shares passed via CLI or collected by coordinator!)
      const dkgOutRaw = execFileSync(SIGNER_BIN, ['distributed-dkg', keyId, pkgPath], {
        env: {
          ...process.env,
          CUSTODY_ALLOW_INSECURE_LOOPBACK: 'true',
          CUSTODY_GATEWAY_ED25519_KEY_FILE: gwEdKeyFile,
          CUSTODY_PEER_ENDPOINTS: peerDirectorySpec,
        },
        encoding: 'utf8',
        windowsHide: true,
      });
      const ceremony = JSON.parse(dkgOutRaw) as {
        mode: string;
        keyId: string;
        pkHex: string;
        chainCodeHex: string;
        accountXpub: string;
        accountZpub: string;
        rootHotAddresses: { eth: string; tron: string; btc: string };
      };
      assert.equal(ceremony.mode, 'distributed-dkg');
      assert.equal(ceremony.keyId, keyId);
      assert.ok(ceremony.accountXpub.startsWith('xpub'));
      assert.ok(ceremony.accountZpub.startsWith('zpub'));
      assert.ok(ceremony.rootHotAddresses.eth.startsWith('0x'));
      assert.ok(ceremony.rootHotAddresses.tron.startsWith('T'));
      assert.ok(ceremony.rootHotAddresses.btc.startsWith('bc1q'));

      // Verify neither pkgPath nor sealed shares contain plaintext scalar 'poly_point'
      assert.equal(readFileSync(pkgPath, 'utf8').includes('poly_point'), false);
      const share1Raw = readFileSync(join(workDir, 'peer-1', `${keyId}.party1.sealed.json`), 'utf8');
      assert.equal(share1Raw.includes('poly_point'), false);

      // 3. Run distributed RefreshComplete across the 3 live peers & assert pk + chainCode invariance
      const refreshOutRaw = execFileSync(SIGNER_BIN, ['distributed-refresh', keyId, pkgPath], {
        env: {
          ...process.env,
          CUSTODY_ALLOW_INSECURE_LOOPBACK: 'true',
          CUSTODY_GATEWAY_ED25519_KEY_FILE: gwEdKeyFile,
          CUSTODY_PEER_ENDPOINTS: peerDirectorySpec,
        },
        encoding: 'utf8',
        windowsHide: true,
      });
      const refreshOut = JSON.parse(refreshOutRaw) as { pkHex: string; chainCodeHex: string };
      assert.equal(refreshOut.pkHex, ceremony.pkHex);
      assert.equal(refreshOut.chainCodeHex, ceremony.chainCodeHex);

      // 4. Verify bit-for-bit BIP-32 HD compatibility between Node hd-derivation.ts and Rust DKLs23 DerivData
      const childBundles = new Map<number, { ethAddress: string; tronAddress: string; btcAddress: string; compressedPublicKeyHex: string }>();
      for (const idx of [1, 2, 7, 42]) {
        const rustOut = JSON.parse(
          execFileSync(
            SIGNER_BIN,
            ['derive-address', keyId, pkgPath, ceremony.chainCodeHex, String(idx)],
            { encoding: 'utf8', windowsHide: true },
          ),
        ) as {
          index: number;
          compressedPublicKeyHex: string;
          ethAddress: string;
          tronAddress: string;
          btcAddress: string;
        };
        const nodeAddrs = deriveAllDepositAddressesFromXpubs(
          {
            evm: ceremony.accountXpub,
            btc: ceremony.accountXpub,
            tron: ceremony.accountXpub,
            ltc: ceremony.accountXpub,
          },
          idx,
        );
        assert.equal(rustOut.ethAddress.toLowerCase(), nodeAddrs.ETH.toLowerCase(), `ETH mismatch at idx ${idx}`);
        assert.equal(rustOut.tronAddress, nodeAddrs.USDT_TRC20, `TRON mismatch at idx ${idx}`);
        assert.equal(rustOut.btcAddress, nodeAddrs.BTC, `BTC mismatch at idx ${idx}`);
        childBundles.set(idx, rustOut);
      }

      // 5. Boot Gateway process
      let gwProc = await spawnGateway(gwPort);

      const loopbackHttpsFetch: typeof fetch = async (input, init) => {
        const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
        assert.equal(u.protocol, 'https:');
        const response = await fetch(`http://127.0.0.1:${gwPort}${u.pathname}`, {
          ...init,
          signal: init?.signal ?? undefined,
        });
        if (!response.ok) {
          const payload = await response.clone().json().catch(() => null) as { error?: unknown } | null;
          const errorCode = typeof payload?.error === 'string'
            ? (/^[A-Z0-9_:-]{1,160}/.exec(payload.error)?.[0] ?? 'UNCLASSIFIED_GATEWAY_REJECTION')
            : 'UNCLASSIFIED_GATEWAY_REJECTION';
          console.error(`[Custody Rust E2E] Gateway rejected request: HTTP ${response.status} ${errorCode}`);
          console.error("[Custody Rust E2E] Peer process states", JSON.stringify(peerProcs.map((peer, index) => ({ index: index + 1, exitCode: peer.exitCode }))), "gateway", gwProc.exitCode);
        }
        return response;
      };

      const adapter = new RemoteKmsSignerAdapter(
        {
          NODE_ENV: 'test',
          ALLOW_UNSAFE_TEST_PRODUCTION_FUNDS_CAPABILITY_OVERRIDE: '1',
          FORCE_RELEASE_NON_EXPORTABLE_SIGNER: 'true',
          CUSTODY_REQUIRE_POLICY_ATTESTATION: 'true',
          CUSTODY_SIGNER_ENDPOINT: 'https://localhost-e2e-gateway/sign',
          CUSTODY_SIGNER_HMAC_SECRET: hmacSecret,
          CUSTODY_SIGNER_KEY_ID: keyId,
        },
        loopbackHttpsFetch,
      );

      const nowIso = new Date().toISOString();
      const expiresAtIso = new Date(Date.now() + 10 * 60_000).toISOString();
      const destEth = '0x2222222222222222222222222222222222222222';
      const erc20Calldata = new ethers.Interface(['function transfer(address,uint256)']).encodeFunctionData(
        'transfer',
        [destEth, 12_500_000n],
      );
      const erc20Base: SigningIntentContract = {
        idempotencyKey: 'e2e-idem-erc20-01',
        operationId: 'wd-e2e-erc20-01',
        operationType: 'WITHDRAWAL',
        asset: 'USDT',
        networkCode: 'ERC20',
        chainId: 1,
        tokenContract: CANONICAL_CHAIN_CONTRACTS['USDT:ERC20'],
        tokenDecimals: 6,
        sourceHotWalletAddress: ceremony.rootHotAddresses.eth,
        destinationAddress: destEth,
        amountBaseUnits: '12500000',
        maxFeeBaseUnits: '5000000000000000',
        txNonce: 17,
        nonceOrUtxoDigest: createHash('sha256').update('evm-nonce-17').digest('hex'),
        approvalDigest: createHash('sha256').update('approval-e2e-1').digest('hex'),
        expiresAtIso,
        policyContext: {
          initiatorUserId: 'e2e-user-1',
          kytDecision: 'APPROVED',
          kytOutcome: 'APPROVED',
          kytScreeningId: '11111111-1111-4111-8111-111111111111',
          kytEvaluatedAtIso: nowIso,
          calldataHex: erc20Calldata,
          gasParameters: {
            type: 2,
            gasLimit: '80000',
            maxFeePerGas: '20000000000',
            maxPriorityFeePerGas: '1500000000',
          },
          expectedSignerPublicKeyHex: ceremony.pkHex,
        },
      };
      const dErc20 = computeCanonicalSigningIntentDigest(erc20Base);

      // Unsigned intent blocked when CUSTODY_REQUIRE_POLICY_ATTESTATION=true
      await assert.rejects(
        () => adapter.signCanonicalIntent(erc20Base, dErc20),
        /CUSTODY_SIGNER_POLICY_ATTESTATION_REQUIRED/,
      );

      const erc20Intent: SigningIntentContract = {
        ...erc20Base,
        policyAuthorization: makeSignedPolicy({
          intent: erc20Base,
          intentDigest: dErc20,
          keyId,
          attestationId: 'att-e2e-erc20-00000000001',
          attestorKeyId,
          attestorSeedHex: attestorSeed,
        }),
      };
      const erc20Env = await adapter.signCanonicalIntent(erc20Intent, dErc20);
      assert.equal(
        ethers.Transaction.from(erc20Env.rawSignedTxHex).from?.toLowerCase(),
        ceremony.rootHotAddresses.eth.toLowerCase(),
      );
      assert.deepEqual(erc20Env.participatingPeers, [1, 2]);

      // 6. Test gateway restart preserves exact-byte idempotent replay!
      stopProc(gwProc);
      await new Promise((r) => setTimeout(r, 150));
      gwPort = await getFreePort();
      gwProc = await spawnGateway(gwPort);
      const adapterAfterRestart = new RemoteKmsSignerAdapter(
        {
          NODE_ENV: 'test',
          ALLOW_UNSAFE_TEST_PRODUCTION_FUNDS_CAPABILITY_OVERRIDE: '1',
          FORCE_RELEASE_NON_EXPORTABLE_SIGNER: 'true',
          CUSTODY_REQUIRE_POLICY_ATTESTATION: 'true',
          CUSTODY_SIGNER_ENDPOINT: 'https://localhost-e2e-gateway/sign',
          CUSTODY_SIGNER_HMAC_SECRET: hmacSecret,
          CUSTODY_SIGNER_KEY_ID: keyId,
        },
        loopbackHttpsFetch,
      );
      const erc20Replay = await adapterAfterRestart.signCanonicalIntent(erc20Intent, dErc20);
      assert.equal(erc20Replay.rawSignedTxHex, erc20Env.rawSignedTxHex);
      assert.equal(erc20Replay.txHash, erc20Env.txHash);

      // 7. Kill Peer 2 process -> automatic failover to Peers {1, 3} AND BIP-32 child 7 BEP20 sweep
      stopProc(peerProcs[1]);
      await new Promise((r) => setTimeout(r, 150));

      const child7 = childBundles.get(7)!;
      const bep20Calldata = new ethers.Interface(['function transfer(address,uint256)']).encodeFunctionData(
        'transfer',
        [ceremony.rootHotAddresses.eth, 5_000_000_000_000_000_000n],
      );
      const bepBase: SigningIntentContract = {
        operationId: 'sweep-e2e-bep20-07',
        operationType: 'SWEEP',
        asset: 'USDT',
        networkCode: 'BEP20',
        chainId: 56,
        tokenContract: CANONICAL_CHAIN_CONTRACTS['USDT:BEP20'],
        tokenDecimals: 18,
        sourceHotWalletAddress: child7.ethAddress,
        destinationAddress: ceremony.rootHotAddresses.eth,
        amountBaseUnits: '5000000000000000000',
        maxFeeBaseUnits: '3000000000000000',
        txNonce: 0,
        nonceOrUtxoDigest: createHash('sha256').update('bep-sweep-nonce-0').digest('hex'),
        approvalDigest: createHash('sha256').update('sweep-app-7').digest('hex'),
        expiresAtIso,
        policyContext: {
          initiatorUserId: 'e2e-user-1',
          kytDecision: 'APPROVED',
          kytOutcome: 'APPROVED',
          kytScreeningId: '22222222-2222-4222-8222-222222222222',
          kytEvaluatedAtIso: nowIso,
          calldataHex: bep20Calldata,
          gasParameters: {
            type: 0,
            gasLimit: '70000',
            gasPrice: '3000000000',
          },
          derivationIndex: 7,
          derivationPath: "m/44'/60'/0'/0/7",
          expectedSignerPublicKeyHex: child7.compressedPublicKeyHex,
        },
      };
      const dBep = computeCanonicalSigningIntentDigest(bepBase);
      const bepEnv = await adapterAfterRestart.signCanonicalIntent(
        {
          ...bepBase,
          policyAuthorization: makeSignedPolicy({
            intent: bepBase,
            intentDigest: dBep,
            keyId,
            attestationId: 'att-e2e-bep20-00000000002',
            attestorKeyId,
            attestorSeedHex: attestorSeed,
          }),
        },
        dBep,
      );
      assert.equal(ethers.Transaction.from(bepEnv.rawSignedTxHex).from?.toLowerCase(), child7.ethAddress.toLowerCase());
      assert.deepEqual(bepEnv.participatingPeers, [1, 3]);

      // 8. Sign BTC P2WPKH + PSBT withdrawal via surviving {1, 3}
      const rootPkBuf = Buffer.from(ceremony.pkHex, 'hex');
      const rootSpkHex = bitcoin.payments.p2wpkh({ pubkey: rootPkBuf, network: bitcoin.networks.bitcoin }).output!.toString('hex');
      const btcBase: SigningIntentContract = {
        operationId: 'wd-e2e-btc-03',
        operationType: 'WITHDRAWAL',
        asset: 'BTC',
        networkCode: 'BTC',
        tokenContract: null,
        tokenDecimals: 8,
        sourceHotWalletAddress: ceremony.rootHotAddresses.btc,
        destinationAddress: child7.btcAddress,
        amountBaseUnits: '40000',
        maxFeeBaseUnits: '3000',
        nonceOrUtxoDigest: createHash('sha256').update('btc-e2e-utxo').digest('hex'),
        approvalDigest: createHash('sha256').update('btc-app-3').digest('hex'),
        expiresAtIso,
        policyContext: {
          initiatorUserId: 'e2e-user-1',
          kytDecision: 'APPROVED',
          kytOutcome: 'APPROVED',
          kytScreeningId: '33333333-3333-4333-8333-333333333333',
          kytEvaluatedAtIso: nowIso,
          utxoInputs: [
            {
              txid: 'b'.repeat(64),
              vout: 1,
              valueSat: '100000',
              scriptPubKeyHex: rootSpkHex,
            },
          ],
          utxoOutputs: [
            { address: child7.btcAddress, valueSat: '40000', role: 'payout' },
            { address: ceremony.rootHotAddresses.btc, valueSat: '58000', role: 'change' },
          ],
          expectedSignerPublicKeyHex: ceremony.pkHex,
        },
      };
      const psbtBundle = buildUnsignedBitcoinPsbtForIntent({
        network: 'BTC',
        inputs: [
          {
            txid: 'b'.repeat(64),
            vout: 1,
            valueSat: '100000',
            witnessUtxoScriptHex: rootSpkHex,
          },
        ],
        outputs: btcBase.policyContext!.utxoOutputs!,
      });
      btcBase.policyContext!.psbtBase64 = psbtBundle.psbtBase64;
      btcBase.policyContext!.psbtDigest = psbtBundle.psbtDigest;
      const dBtc = computeCanonicalSigningIntentDigest(btcBase);
      const btcEnv = await adapterAfterRestart.signCanonicalIntent(
        {
          ...btcBase,
          policyAuthorization: makeSignedPolicy({
            intent: btcBase,
            intentDigest: dBtc,
            keyId,
            attestationId: 'att-e2e-btc-0000000000003',
            attestorKeyId,
            attestorSeedHex: attestorSeed,
          }),
        },
        dBtc,
      );
      assert.ok(btcEnv.signedPsbtBase64);
      assert.equal(bitcoin.Transaction.fromHex(btcEnv.rawSignedTxHex).getId(), btcEnv.txHash);

      // 9. Sign TRON TRC20 withdrawal via surviving {1, 3}
      const rawTronHex = '0a021234220801020304050607084080c8afa0255a0801';
      const tronBase: SigningIntentContract = {
        operationId: 'wd-e2e-tron-04',
        operationType: 'WITHDRAWAL',
        asset: 'USDT',
        networkCode: 'TRC20',
        tokenContract: CANONICAL_CHAIN_CONTRACTS['USDT:TRC20'],
        tokenDecimals: 6,
        sourceHotWalletAddress: ceremony.rootHotAddresses.tron,
        destinationAddress: child7.tronAddress,
        amountBaseUnits: '9000000',
        maxFeeBaseUnits: '100000000',
        nonceOrUtxoDigest: createHash('sha256').update(Buffer.from(rawTronHex, 'hex')).digest('hex'),
        approvalDigest: createHash('sha256').update('tron-app-4').digest('hex'),
        expiresAtIso,
        policyContext: {
          initiatorUserId: 'e2e-user-1',
          kytDecision: 'APPROVED',
          kytOutcome: 'APPROVED',
          kytScreeningId: '44444444-4444-4444-8444-444444444444',
          kytEvaluatedAtIso: nowIso,
          tronRawDataHex: rawTronHex,
          tronContractType: 'TriggerSmartContract',
        },
      };
      const dTron = computeCanonicalSigningIntentDigest(tronBase);
      const tronEnv = await adapterAfterRestart.signCanonicalIntent(
        {
          ...tronBase,
          policyAuthorization: makeSignedPolicy({
            intent: tronBase,
            intentDigest: dTron,
            keyId,
            attestationId: 'att-e2e-tron-000000000004',
            attestorKeyId,
            attestorSeedHex: attestorSeed,
          }),
        },
        dTron,
      );
      assert.equal(tronEnv.rawSignedTxHex.length, 130);
      assert.deepEqual(tronEnv.participatingPeers, [1, 3]);

      // 10. Simulate total disk loss of Peer 2 -> boot fresh replacement Peer 2 with new KEK -> run distributed-repair!
      const p2ReplacementShareDir = join(workDir, 'peer-2-repaired');
      const p2NewKekFile = join(workDir, 'peer-2-new.kek');
      writeFileSync(p2NewKekFile, randomBytes(32).toString('hex'), 'utf8');
      peerProcs[1] = await spawnPeer(2, p2ReplacementShareDir, p2NewKekFile);

      const repairOutRaw = execFileSync(
        SIGNER_BIN,
        ['distributed-repair', keyId, '2', '1,3', pkgPath],
        {
          env: {
            ...process.env,
            CUSTODY_ALLOW_INSECURE_LOOPBACK: 'true',
            CUSTODY_GATEWAY_ED25519_KEY_FILE: gwEdKeyFile,
            CUSTODY_PEER_ENDPOINTS: peerDirectorySpec,
          },
          encoding: 'utf8',
          windowsHide: true,
        },
      );
      const repairOut = JSON.parse(repairOutRaw) as { mode: string; target: number; pkHex: string };
      assert.equal(repairOut.mode, 'distributed-repair');
      assert.equal(repairOut.pkHex, ceremony.pkHex);

      // Kill Peer 3 -> repaired Peer 2 + Peer 1 now sign cleanly!
      stopProc(peerProcs[2]);
      await new Promise((r) => setTimeout(r, 150));
      const postRepairIntentBase: SigningIntentContract = {
        ...erc20Base,
        idempotencyKey: 'e2e-post-repair-erc20',
        operationId: 'wd-e2e-post-repair-05',
        txNonce: 18,
      };
      const dPost = computeCanonicalSigningIntentDigest(postRepairIntentBase);
      const postEnv = await adapterAfterRestart.signCanonicalIntent(
        {
          ...postRepairIntentBase,
          policyAuthorization: makeSignedPolicy({
            intent: postRepairIntentBase,
            intentDigest: dPost,
            keyId,
            attestationId: 'att-e2e-post-rep-00000005',
            attestorKeyId,
            attestorSeedHex: attestorSeed,
          }),
        },
        dPost,
      );
      assert.equal(
        ethers.Transaction.from(postEnv.rawSignedTxHex).from?.toLowerCase(),
        ceremony.rootHotAddresses.eth.toLowerCase(),
      );
      assert.deepEqual(postEnv.participatingPeers, [1, 2]);

      // 11. Finally kill Peer 2 too (only Peer 1 remains < threshold 2) -> MUST FAIL CLOSED 502!
      stopProc(peerProcs[1]);
      await new Promise((r) => setTimeout(r, 150));
      const failBase: SigningIntentContract = {
        ...erc20Base,
        idempotencyKey: 'e2e-quorum-fail-06',
        operationId: 'wd-e2e-fail-06',
        txNonce: 19,
      };
      const dFail = computeCanonicalSigningIntentDigest(failBase);
      await assert.rejects(
        () =>
          adapterAfterRestart.signCanonicalIntent(
            {
              ...failBase,
              policyAuthorization: makeSignedPolicy({
                intent: failBase,
                intentDigest: dFail,
                keyId,
                attestationId: 'att-e2e-fail-000000000006',
                attestorKeyId,
                attestorSeedHex: attestorSeed,
              }),
            },
            dFail,
          ),
        /CUSTODY_SIGNER_HTTP_ERROR_502/,
      );
    } finally {
      for (const c of children) stopProc(c);
      await new Promise((r) => setTimeout(r, 250));
      try {
        rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      } catch {
        // best-effort temp cleanup on Windows
      }
    }
  },
);
