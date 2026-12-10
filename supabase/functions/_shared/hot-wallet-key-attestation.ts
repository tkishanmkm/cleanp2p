import {
  base58check as base58checkFactory,
  bech32,
} from "npm:@scure/base@1.2.6";
import { secp256k1 } from "npm:@noble/curves@1.8.1/secp256k1";
import { ripemd160 } from "npm:@noble/hashes@1.7.1/ripemd160";
import { sha256 } from "npm:@noble/hashes@1.7.1/sha256";
import { keccak_256 } from "npm:@noble/hashes@1.7.1/sha3";

type Chain = "EVM" | "TRON" | "BTC" | "LTC";
type SecretReader = (name: string) => Promise<string | null>;
const base58check = base58checkFactory(sha256);

const SECRET_NAMES: Record<Chain, { key: string; address: string }> = {
  EVM: {
    key: "wayones_evm_hot_wallet_private_key",
    address: "wayones_evm_hot_wallet_address",
  },
  TRON: {
    key: "wayones_tron_hot_wallet_private_key",
    address: "wayones_tron_hot_wallet_address",
  },
  BTC: {
    key: "wayones_btc_hot_wallet_private_key",
    address: "wayones_btc_hot_wallet_address",
  },
  LTC: {
    key: "wayones_ltc_hot_wallet_private_key",
    address: "wayones_ltc_hot_wallet_address",
  },
};

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join(
    "",
  );
}

function publicKey(privateKey: Uint8Array): Uint8Array {
  return secp256k1.getPublicKey(privateKey, false);
}

function evmAddress(privateKeyHex: string): string {
  const key = privateKeyHex.replace(/^0x/i, "");
  if (!/^[0-9a-f]{64}$/i.test(key)) throw new Error("KEY_FORMAT");
  const pub = publicKey(
    Uint8Array.from(key.match(/../g)!.map((v) => parseInt(v, 16))),
  );
  return "0x" + bytesToHex(keccak_256(pub.slice(1)).slice(-20));
}

function tronAddress(privateKeyHex: string): string {
  const key = privateKeyHex.replace(/^0x/i, "");
  if (!/^[0-9a-f]{64}$/i.test(key)) throw new Error("KEY_FORMAT");
  const pub = publicKey(
    Uint8Array.from(key.match(/../g)!.map((v) => parseInt(v, 16))),
  );
  const payload = new Uint8Array(21);
  payload[0] = 0x41;
  payload.set(keccak_256(pub.slice(1)).slice(-20), 1);
  return base58check.encode(payload);
}

function utxoAddress(wif: string, chain: "BTC" | "LTC"): string {
  const decoded = base58check.decode(wif);
  const prefix = chain === "BTC" ? 0x80 : 0xb0;
  if (decoded.length !== 34 || decoded[0] !== prefix || decoded[33] !== 0x01) {
    throw new Error("WIF_FORMAT");
  }
  const secret = decoded.slice(1, 33);
  const pub = secp256k1.getPublicKey(secret, true);
  const witnessProgram = ripemd160(sha256(pub));
  const hrp = chain === "BTC" ? "bc" : "ltc";
  return bech32.encode(hrp, [0, ...bech32.toWords(witnessProgram)]);
}

function derive(chain: Chain, key: string): string {
  if (chain === "EVM") return evmAddress(key);
  if (chain === "TRON") return tronAddress(key);
  return utxoAddress(key, chain);
}

export async function attestHotWalletKeyAddresses(
  readSecret: SecretReader,
): Promise<{
  state: "passed" | "failed";
  chains: Record<Chain, "PASS" | "FAIL">;
  failure_codes: string[];
}> {
  const chains: Record<Chain, "PASS" | "FAIL"> = {
    EVM: "FAIL",
    TRON: "FAIL",
    BTC: "FAIL",
    LTC: "FAIL",
  };
  const failureCodes: string[] = [];
  for (const chain of Object.keys(SECRET_NAMES) as Chain[]) {
    const names = SECRET_NAMES[chain];
    try {
      const [key, expected] = await Promise.all([
        readSecret(names.key),
        readSecret(names.address),
      ]);
      if (!key || !expected) {
        failureCodes.push(chain + "_CUSTODY_SECRET_MISSING");
        continue;
      }
      const derived = derive(chain, key);
      const matches = chain === "EVM"
        ? derived.toLowerCase() === expected.toLowerCase()
        : derived === expected;
      if (!matches) {
        failureCodes.push(chain + "_KEY_ADDRESS_MISMATCH");
        continue;
      }
      chains[chain] = "PASS";
    } catch {
      failureCodes.push(chain + "_ATTESTATION_FAILED");
    }
  }
  return {
    state: Object.values(chains).every((value) => value === "PASS")
      ? "passed"
      : "failed",
    chains,
    failure_codes: failureCodes,
  };
}
