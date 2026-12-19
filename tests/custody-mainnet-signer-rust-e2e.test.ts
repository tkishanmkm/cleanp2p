import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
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

test(
  'Cross-language E2E: Node RemoteKmsSignerAdapter <-> live multi-process Rust DKLs23 gateway + 3 peer OS processes + BIP-32 HD parity + failover',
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
      const peerSecret = randomBytes(32).toString('hex');
      const keks = [
        randomBytes(32).toString('hex'),
        randomBytes(32).toString('hex'),
        randomBytes(32).toString('hex'),
      ];

      // 1. Run real DKLs23 2-of-3 DKG ceremony (zero trusted dealer) sealing 3 independent peer shares
      const dkgOutRaw = execFileSync(
        SIGNER_BIN,
        ['ceremony-dkg', keyId, workDir, keks[0], keks[1], keks[2]],
        { encoding: 'utf8', windowsHide: true },
      );
      const ceremony = JSON.parse(dkgOutRaw) as {
        keyId: string;
        accountXpub: string;
        accountZpub: string;
        rootHotAddresses: { eth: string; tron: string; btc: string };
      };
      assert.equal(ceremony.keyId, keyId);
      assert.ok(ceremony.accountXpub.startsWith('xpub'));
      assert.ok(ceremony.accountZpub.startsWith('zpub'));
      assert.ok(ceremony.rootHotAddresses.eth.startsWith('0x'));
      assert.ok(ceremony.rootHotAddresses.tron.startsWith('T'));
      assert.ok(ceremony.rootHotAddresses.btc.startsWith('bc1q'));

      // Extract public chain code from sealed metadata (non-secret public package or share envelope metadata)
      const pkgPath = join(workDir, `${keyId}.public_package.json`);
      const share1Meta = JSON.parse(
        readFileSync(join(workDir, 'peer-1', `${keyId}.party1.sealed.json`), 'utf8'),
      ) as { chain_code_hex: string; pk_hex: string };

      // 2. Verify bit-for-bit BIP-32 HD compatibility between Node hd-derivation.ts and Rust DKLs23 DerivData
      const childBundles = new Map<number, { ethAddress: string; tronAddress: string; btcAddress: string; compressedPublicKeyHex: string }>();
      for (const idx of [1, 2, 7, 42]) {
        const rustOut = JSON.parse(
          execFileSync(
            SIGNER_BIN,
            ['derive-address', keyId, pkgPath, share1Meta.chain_code_hex, String(idx)],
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

      // 3. Boot 3 SEPARATE OS peer processes + 1 gateway process over loopback TCP
      const p1Port = await getFreePort();
      const p2Port = await getFreePort();
      const p3Port = await getFreePort();
      const gwPort = await getFreePort();

      const peerPorts = [p1Port, p2Port, p3Port];
      const peerProcs: ChildProcess[] = [];
      for (let i = 0; i < 3; i += 1) {
        const partyIdx = i + 1;
        const proc = spawn(SIGNER_BIN, ['peer'], {
          env: {
            ...process.env,
            CUSTODY_ENV: 'test',
            CUSTODY_PEER_INDEX: String(partyIdx),
            CUSTODY_PEER_LISTEN: `127.0.0.1:${peerPorts[i]}`,
            CUSTODY_PEER_AUTH_SECRET: peerSecret,
            CUSTODY_PEER_SHARE_DIR: join(workDir, `peer-${partyIdx}`),
            CUSTODY_ALLOWED_KEY_IDS: keyId,
            CUSTODY_PEER_STATE_DB: join(workDir, `peer-${partyIdx}-state.db`),
            CUSTODY_PEER_KEK_HEX: keks[i],
          },
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });
        children.push(proc);
        peerProcs.push(proc);
        await waitForHealth(`http://127.0.0.1:${peerPorts[i]}/healthz`, proc, `peer-${partyIdx}`);
      }

      const gwProc = spawn(SIGNER_BIN, ['gateway'], {
        env: {
          ...process.env,
          CUSTODY_ENV: 'test',
          CUSTODY_ALLOW_INSECURE_LOOPBACK: 'true',
          CUSTODY_GATEWAY_LISTEN: `127.0.0.1:${gwPort}`,
          CUSTODY_SIGNER_HMAC_SECRET: hmacSecret,
          CUSTODY_PEER_AUTH_SECRET: peerSecret,
          CUSTODY_ALLOWED_KEY_IDS: keyId,
          CUSTODY_THRESHOLD: '2',
          CUSTODY_PEER_ENDPOINTS: `1=http://127.0.0.1:${p1Port},2=http://127.0.0.1:${p2Port},3=http://127.0.0.1:${p3Port}`,
          CUSTODY_GATEWAY_STATE_DB: join(workDir, 'gateway-state.db'),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      children.push(gwProc);
      await waitForHealth(`http://127.0.0.1:${gwPort}/healthz`, gwProc, 'gateway');

      // Loopback bridge preserving RemoteKmsSignerAdapter strict https:// URL & HMAC validation
      const loopbackHttpsFetch: typeof fetch = async (input, init) => {
        const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
        assert.equal(u.protocol, 'https:');
        const resp = await fetch(`http://127.0.0.1:${gwPort}${u.pathname}`, {
          ...init,
          signal: init?.signal ?? undefined,
        });
        if (!resp.ok && resp.status === 422) {
          const cloneTxt = await resp.clone().text();
          console.error('[E2E Gateway 422]', cloneTxt);
        }
        return resp;
      };

      const adapter = new RemoteKmsSignerAdapter(
        {
          NODE_ENV: 'test',
          ALLOW_UNSAFE_TEST_PRODUCTION_FUNDS_CAPABILITY_OVERRIDE: '1',
          FORCE_RELEASE_NON_EXPORTABLE_SIGNER: 'true',
          CUSTODY_SIGNER_ENDPOINT: 'https://localhost-e2e-gateway/sign',
          CUSTODY_SIGNER_HMAC_SECRET: hmacSecret,
          CUSTODY_SIGNER_KEY_ID: keyId,
        },
        loopbackHttpsFetch,
      );

      const nowIso = new Date().toISOString();
      const expiresAtIso = new Date(Date.now() + 10 * 60_000).toISOString();

      // 4A. Sign USDT ERC20 EIP-1559 withdrawal via live RemoteKmsSignerAdapter -> Rust Gateway -> Peers {1, 2}
      const destEth = '0x2222222222222222222222222222222222222222';
      const erc20Calldata = new ethers.Interface(['function transfer(address,uint256)']).encodeFunctionData(
        'transfer',
        [destEth, 12_500_000n],
      );
      const erc20Intent: SigningIntentContract = {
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
          expectedSignerPublicKeyHex: share1Meta.pk_hex,
        },
      };
      const erc20Env = await adapter.signCanonicalIntent(
        erc20Intent,
        computeCanonicalSigningIntentDigest(erc20Intent),
      );
      assert.equal(ethers.Transaction.from(erc20Env.rawSignedTxHex).from?.toLowerCase(), ceremony.rootHotAddresses.eth.toLowerCase());
      assert.deepEqual(erc20Env.participatingPeers, [1, 2]);

      // 4B. Kill Peer 2 process! Sign BEP20 child index 7 SWEEP -> automatic failover to Peers {1, 3} AND BIP-32 child key!
      stopProc(peerProcs[1]);
      await new Promise((r) => setTimeout(r, 150));

      const child7 = childBundles.get(7)!;
      const bep20Calldata = new ethers.Interface(['function transfer(address,uint256)']).encodeFunctionData(
        'transfer',
        [ceremony.rootHotAddresses.eth, 5_000_000_000_000_000_000n],
      );
      const bepSweepIntent: SigningIntentContract = {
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
      const bepEnv = await adapter.signCanonicalIntent(
        bepSweepIntent,
        computeCanonicalSigningIntentDigest(bepSweepIntent),
      );
      assert.equal(ethers.Transaction.from(bepEnv.rawSignedTxHex).from?.toLowerCase(), child7.ethAddress.toLowerCase());
      assert.deepEqual(bepEnv.participatingPeers, [1, 3]);

      // 4C. Sign BTC P2WPKH + PSBT withdrawal via surviving {1, 3}
      const rootPkBuf = Buffer.from(share1Meta.pk_hex, 'hex');
      const rootSpkHex = bitcoin.payments.p2wpkh({ pubkey: rootPkBuf, network: bitcoin.networks.bitcoin }).output!.toString('hex');
      const btcBaseIntent: SigningIntentContract = {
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
          expectedSignerPublicKeyHex: share1Meta.pk_hex,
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
        outputs: btcBaseIntent.policyContext!.utxoOutputs!,
      });
      btcBaseIntent.policyContext!.psbtBase64 = psbtBundle.psbtBase64;
      btcBaseIntent.policyContext!.psbtDigest = psbtBundle.psbtDigest;
      const btcEnv = await adapter.signCanonicalIntent(
        btcBaseIntent,
        computeCanonicalSigningIntentDigest(btcBaseIntent),
      );
      assert.ok(btcEnv.signedPsbtBase64);
      assert.equal(bitcoin.Transaction.fromHex(btcEnv.rawSignedTxHex).getId(), btcEnv.txHash);

      // 4D. Sign TRON TRC20 withdrawal via surviving {1, 3}
      const rawTronHex = '0a021234220801020304050607084080c8afa0255a0801';
      const tronIntent: SigningIntentContract = {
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
          kytDecision: 'APPROVED',
          kytOutcome: 'APPROVED',
          kytScreeningId: '44444444-4444-4444-8444-444444444444',
          kytEvaluatedAtIso: nowIso,
          tronRawDataHex: rawTronHex,
          tronContractType: 'TriggerSmartContract',
        },
      };
      const tronEnv = await adapter.signCanonicalIntent(
        tronIntent,
        computeCanonicalSigningIntentDigest(tronIntent),
      );
      assert.equal(tronEnv.rawSignedTxHex.length, 130);
      assert.deepEqual(tronEnv.participatingPeers, [1, 3]);

      // 5. Kill Peer 3 too (only Peer 1 remains < threshold 2) -> MUST FAIL CLOSED 502!
      stopProc(peerProcs[2]);
      await new Promise((r) => setTimeout(r, 150));

      const failIntent: SigningIntentContract = {
        ...erc20Intent,
        operationId: 'wd-e2e-fail-05',
        txNonce: 18,
      };
      await assert.rejects(
        () => adapter.signCanonicalIntent(failIntent, computeCanonicalSigningIntentDigest(failIntent)),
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
