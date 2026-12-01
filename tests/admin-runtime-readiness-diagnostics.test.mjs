import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(path, "utf8");

test("runtime readiness diagnostics require a verified full administrator", () => {
  const route = read("src/app/api/admin/runtime-readiness/route.ts");
  assert.match(route, /verifyServerAdmin\(req\)/);
  assert.match(route, /auth\.supportAdmin === true/);
  assert.match(route, /auth\.supportReadOnly === true/);
  assert.match(route, /inspectRuntimeConfiguration\(\)/);
  assert.match(route, /inspectWalletDepositXpubConfiguration\(\)/);
  assert.match(route, /Cache-Control.*no-store/);
  assert.match(route, /configuration_only/);
});

test("runtime readiness diagnostics do not serialize or return environment values", () => {
  const route = read("src/app/api/admin/runtime-readiness/route.ts");
  assert.doesNotMatch(route, /JSON\.stringify\(process\.env/);
  assert.doesNotMatch(route, /process\.env\.SUPABASE_SERVICE_ROLE_KEY/);
  assert.doesNotMatch(route, /NEXT_PUBLIC_SUPABASE_ANON_KEY:\s*process\.env/);
  assert.doesNotMatch(route, /EVM_XPUB:\s*process\.env/);
  assert.match(route, /privilegedSupabaseRuntime: runtime/);
  assert.match(route, /productionWalletPublicXpubs: walletXpubs/);
  assert.match(route, /expectedProjectRef: 'eaiwgfxoiwxepinvcykg'/);
  assert.match(route, /configuredProjectMatchesTarget/);
  assert.ok(route.includes("configuredHost === 'eaiwgfxoiwxepinvcykg.supabase.co'"));

  const readiness = read("src/lib/health/readiness.ts");
  assert.match(readiness, /missingVariables/);
  assert.match(readiness, /invalidVariables/);
});
