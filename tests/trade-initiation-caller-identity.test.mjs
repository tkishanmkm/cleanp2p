import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const activeRoutes = [
  "../src/app/api/trades/route.ts",
  "../src/app/api/trades/create/route.ts",
  "../src/app/api/trades/initiate/route.ts",
  "../src/app/api/p2p/orders/create/route.ts",
];
const retiredRoutes = [
  "../src/app/api/p2p/trade/initiate/route.ts",
];

test("every active trade initiation route passes the authenticated caller to the escrow RPC", () => {
  for (const route of activeRoutes) {
    const source = readFileSync(new URL(route, import.meta.url), "utf8");
    assert.match(source, /rpc\(['"]initiate_trade_with_escrow['"]/);
    assert.match(source, /p_caller_id:\s*user\.id/, `${route} must pass the authenticated user id`);
  }
});

test("legacy trade initiation routes stay retired and direct callers to the canonical escrow route", () => {
  for (const route of retiredRoutes) {
    const source = readFileSync(new URL(route, import.meta.url), "utf8");
    assert.match(source, /LEGACY_TRADE_INITIATION_ENDPOINT_RETIRED/);
    assert.match(source, /status:\s*410/);
    assert.match(source, /\/api\/p2p\/orders\/create/);
    assert.doesNotMatch(source, /initiate_trade_with_escrow/);
  }
});
