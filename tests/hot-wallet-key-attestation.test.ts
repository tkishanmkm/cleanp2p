import {
  assertEquals,
  assertMatch,
  assertNotMatch,
} from "jsr:@std/assert@1.0.12";
import { Wallet } from "npm:ethers@6.13.0";
import { TronWeb } from "npm:tronweb@6.0.0";
import * as bitcoin from "npm:bitcoinjs-lib@6.1.7";
import { ECPairFactory } from "npm:ecpair@3.0.2";
import * as ecc from "npm:tiny-secp256k1@2.2.5";
import { Buffer } from "node:buffer";
import { attestHotWalletKeyAddresses } from "../supabase/functions/_shared/hot-wallet-key-attestation.ts";

bitcoin.initEccLib(ecc);
const ECPair = ECPairFactory(ecc);
const litecoinNetwork: bitcoin.Network = {
  messagePrefix: "\\x19Litecoin Signed Message:\\n",
  bech32: "ltc",
  bip32: { public: 0x019da462, private: 0x019d9cfe },
  pubKeyHash: 0x30,
  scriptHash: 0x32,
  wif: 0xb0,
};

function p2wpkhFixture(network: bitcoin.Network, fill: number) {
  const pair = ECPair.fromPrivateKey(Buffer.alloc(32, fill), {
    network,
    compressed: true,
  });
  const wif = pair.toWIF();
  const address = bitcoin.payments.p2wpkh({
    pubkey: Buffer.from(pair.publicKey),
    network,
  }).address!;
  pair.privateKey?.fill(0);
  return { wif, address };
}

const evmKey = "0x" + "11".repeat(32);
const tronKey = "33".repeat(32);
const btc = p2wpkhFixture(bitcoin.networks.bitcoin, 0x15);
const ltc = p2wpkhFixture(litecoinNetwork, 0x25);
const fixtures: Record<string, string> = {
  wayones_evm_hot_wallet_private_key: evmKey,
  wayones_evm_hot_wallet_address: new Wallet(evmKey).address,
  wayones_tron_hot_wallet_private_key: tronKey,
  wayones_tron_hot_wallet_address: String(
    TronWeb.address.fromPrivateKey(tronKey),
  ),
  wayones_btc_hot_wallet_private_key: btc.wif,
  wayones_btc_hot_wallet_address: btc.address,
  wayones_ltc_hot_wallet_private_key: ltc.wif,
  wayones_ltc_hot_wallet_address: ltc.address,
};

Deno.test("independently attests EVM, TRON, BTC and LTC key/address pairs", async () => {
  const result = await attestHotWalletKeyAddresses(async (name) =>
    fixtures[name] ?? null
  );
  assertEquals(result.state, "passed");
  assertEquals(result.chains, {
    EVM: "PASS",
    TRON: "PASS",
    BTC: "PASS",
    LTC: "PASS",
  });
  assertEquals(result.failure_codes, []);
  const serialized = JSON.stringify(result);
  for (const secret of Object.values(fixtures)) {
    assertNotMatch(
      serialized,
      new RegExp(secret.replace(/[.*+?^${}()|[\]\\]/g, "\\\\$&")),
    );
  }
});

Deno.test("fails closed on a mismatched private key/address without echoing either value", async () => {
  const bad: Record<string, string> = {
    ...fixtures,
    wayones_ltc_hot_wallet_address: btc.address,
  };
  const result = await attestHotWalletKeyAddresses(async (name) =>
    bad[name] ?? null
  );
  assertEquals(result.state, "failed");
  assertEquals(result.chains.LTC, "FAIL");
  assertMatch(result.failure_codes.join(","), /LTC_KEY_ADDRESS_MISMATCH/);
  assertNotMatch(
    JSON.stringify(result),
    /bc1|ltc1|0x[0-9a-f]{40}|[1-9A-HJ-NP-Za-km-z]{50,}/i,
  );
});

Deno.test("fails closed on missing Vault secrets and reports only safe chain codes", async () => {
  const result = await attestHotWalletKeyAddresses(async () => null);
  assertEquals(result.state, "failed");
  assertEquals(Object.values(result.chains).every((v) => v === "FAIL"), true);
  assertEquals(result.failure_codes.length, 4);
});
