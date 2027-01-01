import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Module from 'node:module';

const originalLoad = (Module as any)._load;
(Module as any)._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'server-only') return {};
  return originalLoad.call(this, request, parent, isMain);
};

const requireFromTest = Module.createRequire(
  process.cwd() + '/tests/deposit-address-provisioning-gate.test.ts',
);
const {
  getOrDeriveUserDepositAddresses,
  isDepositAddressProvisioningEnabled,
} = requireFromTest('../src/lib/hd-derivation-engine') as {
  getOrDeriveUserDepositAddresses: (userId: string) => Promise<unknown>;
  isDepositAddressProvisioningEnabled: () => boolean;
};

const engineSource = readFileSync('src/lib/hd-derivation-engine.ts', 'utf8');
const routeSource = readFileSync('src/app/api/wallets/deposit-address/route.ts', 'utf8');
const legacyProvisionRouteSource = readFileSync('src/app/api/wallets/provision-address/route.ts', 'utf8');
const authProvisionRouteSource = readFileSync('src/app/api/auth/provision-wallets/route.ts', 'utf8');
const internalProvisionRouteSource = readFileSync('src/app/api/internal/provision/route.ts', 'utf8');

test('deposit address provisioning is disabled unless explicitly enabled', async () => {
  const previous = process.env.WAYONES_ENABLE_DEPOSIT_ADDRESS_PROVISIONING;
  try {
    delete process.env.WAYONES_ENABLE_DEPOSIT_ADDRESS_PROVISIONING;
    assert.equal(isDepositAddressProvisioningEnabled(), false);
    process.env.WAYONES_ENABLE_DEPOSIT_ADDRESS_PROVISIONING = 'false';
    assert.equal(isDepositAddressProvisioningEnabled(), false);
    await assert.rejects(
      () => getOrDeriveUserDepositAddresses('11111111-1111-4111-8111-111111111111'),
      /DEPOSIT_ADDRESS_PROVISIONING_DISABLED/,
    );
    process.env.WAYONES_ENABLE_DEPOSIT_ADDRESS_PROVISIONING = 'TRUE';
    assert.equal(isDepositAddressProvisioningEnabled(), true);
  } finally {
    if (previous === undefined) delete process.env.WAYONES_ENABLE_DEPOSIT_ADDRESS_PROVISIONING;
    else process.env.WAYONES_ENABLE_DEPOSIT_ADDRESS_PROVISIONING = previous;
  }
});

test('canonical derivation engine checks the gate before acquiring a database client', () => {
  const gate = engineSource.indexOf("throw new Error('DEPOSIT_ADDRESS_PROVISIONING_DISABLED')");
  const client = engineSource.indexOf('const supabase = getAdminClient();', gate);
  assert.ok(gate >= 0 && client > gate);
});

test('both deposit-address HTTP methods share the default-off gate before provisioning', () => {
  const gate = routeSource.indexOf('if (!isDepositAddressProvisioningEnabled())');
  const lockedResponse = routeSource.indexOf('status: 423', gate);
  const provisioning = routeSource.indexOf('getOrDeriveUserDepositAddresses(user.id)', gate);
  assert.ok(gate >= 0 && lockedResponse > gate && provisioning > lockedResponse);
  assert.match(routeSource, /export async function GET\(req: NextRequest\)[\s\S]*handleDepositAddressRequest/);
  assert.match(routeSource, /export async function POST\(req: NextRequest\)[\s\S]*handleDepositAddressRequest/);
});

test('signup and internal/queue provisioning routes also fail closed before DB or queue work', () => {
  const authGate = authProvisionRouteSource.indexOf('if (!isDepositAddressProvisioningEnabled())');
  const authDb = authProvisionRouteSource.indexOf('const adminClient = getSupabaseAdminClient()', authGate);
  const authProvision = authProvisionRouteSource.indexOf('getOrDeriveUserDepositAddresses(targetUserId)', authGate);
  assert.ok(authGate >= 0 && authDb > authGate && authProvision > authGate);

  const internalGate = internalProvisionRouteSource.indexOf('if (!isDepositAddressProvisioningEnabled())');
  const queueRead = internalProvisionRouteSource.indexOf(".from('wallet_provisioning')", internalGate);
  const directProvision = internalProvisionRouteSource.indexOf('getOrProvisionHDDepositAddress(userId, crypto, network)', internalGate);
  assert.ok(internalGate >= 0 && queueRead > internalGate && directProvision > internalGate);
});

test('legacy provisioning alias returns a no-store locked response before HD derivation', () => {
  const importGate = legacyProvisionRouteSource.indexOf('isDepositAddressProvisioningEnabled');
  const gate = legacyProvisionRouteSource.indexOf('if (!isDepositAddressProvisioningEnabled())');
  const lockedResponse = legacyProvisionRouteSource.indexOf('status: 423', gate);
  const provisioning = legacyProvisionRouteSource.indexOf('getOrDeriveUserDepositAddresses(user.id)', gate);
  assert.ok(importGate >= 0 && gate > importGate && lockedResponse > gate && provisioning > lockedResponse);
  assert.match(legacyProvisionRouteSource, /err\.message === 'DEPOSIT_ADDRESS_PROVISIONING_DISABLED'[\s\S]*status: 423/);
  assert.match(legacyProvisionRouteSource, /export async function GET\(req: NextRequest\)[\s\S]*handleProvisioning/);
  assert.match(legacyProvisionRouteSource, /export async function POST\(req: NextRequest\)[\s\S]*handleProvisioning/);
});
