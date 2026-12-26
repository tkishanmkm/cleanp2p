import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(path, 'utf8');

const adminAuth = read('src/lib/server-admin-auth.ts');
const adminAlerts = read('src/app/api/admin/alerts/route.ts');
const withdrawalReview = read('src/app/api/admin/withdrawals/review/route.ts');
const withdrawalApprove = read('src/app/api/admin/withdrawals/approve/route.ts');
const adminUserBlocks = read('src/app/api/admin/user-blocks/route.ts');
const adminTrades = read('src/app/api/admin/trades/[tradeId]/route.ts');
const adminPlatformSettings = read('src/app/api/admin/platform-settings/route.ts');
const adminPlatformBulk = read('src/app/api/admin/platform-controls/bulk/route.ts');
const adminMetrics = read('src/app/api/admin/metrics/route.ts');
const supportAdmins = read('src/app/api/admin/support-admins/route.ts');
const adminUsers = read('src/app/api/admin/users/[userId]/route.ts');
const adminDisputeRoute = read('src/app/api/admin/disputes/resolve/route.ts');
const adminDisputeAction = read('src/app/adminnarayan/disputes/actions.ts');

const kycInitiate = read('src/app/api/kyc/initiate/route.ts');
const kycSync = read('src/app/api/kyc/sync/route.ts');
const diditWebhook = read('src/app/api/webhooks/didit/route.ts');
const provisionWallets = read('src/app/api/auth/provision-wallets/route.ts');
const internalProvision = read('src/app/api/internal/provision/route.ts');
const walletDepositAddresses = read('src/app/api/wallet/deposit-addresses/route.ts');
const walletDepositAddress = read('src/app/api/wallet/deposit-address/route.ts');
const walletProvisionAddress = read('src/app/api/wallets/provision-address/route.ts');
const walletsDepositAddressAlias = read('src/app/api/wallets/deposit-address/route.ts');
const walletTransfer = read('src/app/api/wallet/transfer/route.ts');
const userBlock = read('src/app/api/user/block/route.ts');
const adsRoute = read('src/app/api/ads/[adId]/route.ts');
const p2pAdsRoute = read('src/app/api/p2p/ads/[id]/route.ts');
const tradeCreate = read('src/app/api/trades/create/route.ts');
const tradeActions = read('src/app/api/trades/[tradeId]/actions/route.ts');
const tradeInitiate = read('src/app/api/trades/initiate/route.ts');
const p2pRelease = read('src/app/api/p2p/trades/[tradeId]/release/route.ts');
const p2pCancel = read('src/app/api/p2p/trades/[tradeId]/cancel/route.ts');
const p2pPay = read('src/app/api/p2p/trades/[tradeId]/pay/route.ts');
const p2pDispute = read('src/app/api/p2p/trades/[tradeId]/dispute/route.ts');
const p2pTradeRelease = read('src/app/api/p2p/trade/release/route.ts');
const p2pTradeCancel = read('src/app/api/p2p/trade/cancel/route.ts');
const p2pTradePay = read('src/app/api/p2p/trade/pay/route.ts');

test('verifyServerAdmin derives the actor from a verified Supabase user and always returns that ID as adminId', () => {
  assert.match(adminAuth, /if \(authHeader !== null && authHeader !== undefined\)[\s\S]*if \(!bearerToken\)[\s\S]*authorized: false/);
  assert.match(adminAuth, /adminClient\.auth\.getUser\(bearerToken\)/);
  assert.match(adminAuth, /else \{[\s\S]*supabase\.auth\.getUser\(\)/);
  assert.match(adminAuth, /adminClient\.rpc\([\s\S]*verify_admin_login[\s\S]*user_uuid:\s*user\.id/);
  assert.match(adminAuth, /adminId:\s*user\.id/g);
  assert.doesNotMatch(adminAuth, /req\.json\(|body\.adminId|body\.admin_id/);
});

test('admin API actor IDs are explicitly required and sourced from auth.adminId, never a request-body fallback', () => {
  const routes = [
    adminAlerts, withdrawalReview, withdrawalApprove, adminUserBlocks,
    adminTrades, adminPlatformSettings, adminPlatformBulk, adminMetrics,
  ];
  for (const source of routes) {
    assert.match(source, /!auth\.authorized\s*\|\|\s*!auth\.adminId/);
    assert.doesNotMatch(source, /auth\.adminId\s*\|\|\s*auth\.user\??\.id/);
  }
  assert.match(adminAlerts, /p_admin_id:\s*adminUserId/);
  assert.match(withdrawalReview, /const adminId = auth\.adminId/);
  assert.match(withdrawalApprove, /const callerId = auth\.adminId/);
  assert.match(adminTrades, /const adminId = auth\.adminId/);
  assert.match(adminPlatformSettings, /const adminId = auth\.adminId/);
  assert.match(adminPlatformBulk, /const adminId = auth\.adminId/);
  assert.match(adminMetrics, /admin_id:\s*auth\.adminId/);
});

test('admin target-user IDs are separate from verified admin actor IDs', () => {
  assert.match(supportAdmins, /p_user_id:\s*userId[\s\S]*p_admin_id:\s*auth\.adminId/);
  assert.match(adminUsers, /p_admin_id:\s*adminId[\s\S]*p_target_user_id:\s*userId/);
  assert.match(adminDisputeRoute, /actorId:\s*auth\.adminId/);
  assert.match(adminDisputeAction, /actorId:\s*auth\.adminId/);
  assert.match(adminUserBlocks, /const adminId = auth\.adminId/);
  assert.match(adminTrades, /const adminId = auth\.adminId/);
});

test('ordinary KYC requests are self-bound; another user target requires a full verified admin', () => {
  assert.match(kycInitiate, /adminClient\.auth\.getUser\(bearerToken\)/);
  assert.match(kycInitiate, /supabaseUser\.auth\.getUser\(\)/);
  assert.match(kycInitiate, /let targetUserId = user\.id/);
  assert.match(kycInitiate, /requestedUserId !== user\.id[\s\S]*verifyServerAdmin\(req\)/);
  assert.match(kycInitiate, /!adminAuth\.authorized \|\| !adminAuth\.adminId \|\| adminAuth\.supportAdmin === true/);
  assert.match(kycInitiate, /p_user_id:\s*userId[\s\S]*p_actor_id:\s*user\.id/);
  assert.match(kycSync, /targetUserId !== sessionUser\.id[\s\S]*verifyServerAdmin\(req\)/);
  assert.match(kycSync, /!adminAuth\.authorized \|\| !adminAuth\.adminId \|\| adminAuth\.supportAdmin === true/);
});

test('Didit webhook binds a signed session to exactly one registered owner and rejects payload owner mismatch', () => {
  assert.match(diditWebhook, /matchesHmacHex\(sigV2, expectedV2\)/);
  assert.match(diditWebhook, /registeredOwners\.size !== 1/);
  assert.match(diditWebhook, /kycBySession\.data\.length !== 1/);
  assert.match(diditWebhook, /typeof payloadUserId !== 'string' \|\| payloadUserId !== userId/);
  assert.match(diditWebhook, /targetUserId:\s*string/);
  assert.doesNotMatch(diditWebhook, /p_user_id:\s*parsed\.(user_id|userId)/);
});

test('wallet provisioning self-service binds target to session; batch processing requires the internal secret', () => {
  assert.match(provisionWallets, /const internalAuthorized = isInternalProvisionAuthorized\(req\)/);
  assert.match(provisionWallets, /bodyUserId !== authenticatedUserId/);
  assert.match(provisionWallets, /const targetUserId = internalAuthorized \? bodyUserId! : authenticatedUserId!/);
  assert.match(internalProvision, /authenticatedUserId && \(!userId \|\| String\(userId\) !== authenticatedUserId\)/);
  assert.match(internalProvision, /if \(!hasValidServiceSecret\)[\s\S]*INTERNAL_PROVISION_AUTH_REQUIRED[\s\S]*Process queued provisioning jobs only for the internal service/);
});

test('wallet-address routes do not accept query/body user IDs and do not switch to cookies after an explicit invalid bearer', () => {
  for (const source of [walletDepositAddresses, walletDepositAddress, walletProvisionAddress, walletsDepositAddressAlias]) {
    assert.match(source, /authHeader !== null/);
    assert.match(source, /Bearer\\s\+\(\.\+\)/);
    assert.doesNotMatch(source, /searchParams\.get\(['"]userId['"]\)/);
  }
  assert.match(walletDepositAddresses, /never fall back to another cookie user/);
  assert.match(walletDepositAddress, /must not fall back to cookies/);
  assert.match(walletProvisionAddress, /invalid or malformed/);
  assert.match(walletsDepositAddressAlias, /invalid credentials[\s\S]*cookie-authenticated account/);
});

test('ordinary financial and trade routes derive caller/sender IDs from the verified session', () => {
  assert.match(walletTransfer, /p_sender_id:\s*user\.id/);
  assert.doesNotMatch(walletTransfer, /p_sender_id:\s*body\./);
  for (const source of [tradeCreate, tradeActions, tradeInitiate, p2pRelease, p2pCancel, p2pPay, p2pDispute, p2pTradeRelease, p2pTradeCancel, p2pTradePay]) {
    assert.match(source, /p_caller_id:\s*user\.id|p_user_id:\s*user\.id/);
  }
  assert.match(userBlock, /if \(authHeader !== null && !bearerToken\)/);
  assert.match(userBlock, /targetUserId === user\.id/);
});

test('explicit Authorization credentials cannot silently fall back to a different cookie identity on sensitive routes', () => {
  for (const source of [walletDepositAddresses, walletDepositAddress, walletProvisionAddress, walletsDepositAddressAlias, tradeInitiate, userBlock, kycSync]) {
    assert.match(source, /authHeader !== null/);
  }
  assert.match(tradeInitiate, /valid Bearer token is required/);
  assert.match(kycSync, /if \(authHeader !== null\)[\s\S]*if \(!token\)[\s\S]*return NextResponse\.json\(\{ error: 'Unauthorized' \}/);
  assert.match(userBlock, /if \(authHeader !== null && !bearerToken\)/);

  // Privileged ad reads/updates/deletes use service-role lookups after verifying
  // the caller. Cookie authentication is allowed only when Authorization is absent.
  for (const source of [adsRoute, p2pAdsRoute]) {
    assert.match(source, /const authHeader = request\.headers\.get\('authorization'\)/);
    assert.match(source, /if \(!(?:viewer|user) && authHeader === null\)/);
    assert.doesNotMatch(source, /if \(!(?:viewer|user)\) \{\s*const cookieAuth/);
  }
  assert.match(adsRoute, /delete body\.user_id;[\s\S]*delete body\.userId;[\s\S]*delete body\.seller_id;/);
  assert.match(p2pAdsRoute, /delete body\.user_id;[\s\S]*delete body\.userId;/);
});

test('deprecated direct escrow helpers have no live user-facing route callsites', () => {
  const legacyEscrow = read('src/lib/p2p/escrowService.ts');
  assert.match(legacyEscrow, /DIRECT_P2P_HOT_WALLET_RELEASE_DISABLED/);
  assert.doesNotMatch(
    [tradeCreate, tradeActions, tradeInitiate, p2pRelease, p2pCancel, p2pPay, p2pDispute, p2pTradeRelease, p2pTradeCancel, p2pTradePay].join('\n'),
    /P2PEscrowService|lockTradeEscrow|releaseTradeEscrow/,
  );
});


test('provision-address cannot bypass canonical xpub derivation with legacy active rows or coerce unknown chains to EVM', () => {
  assert.match(walletProvisionAddress, /function normalizeChain\(input: string\): 'EVM' \| 'BTC' \| 'LTC' \| 'TRON' \| null/);
  assert.match(walletProvisionAddress, /if \(!chainCategory\)[\s\S]*status: 400/);
  assert.match(walletProvisionAddress, /Never return a legacy active address directly[\s\S]*getOrDeriveUserDepositAddresses\(user\.id\)/);
  assert.doesNotMatch(walletProvisionAddress, /from\('deposit_addresses'\)[\s\S]*\.eq\('status', 'active'\)/);
  assert.match(walletProvisionAddress, /provisionResult\.addresses\.BTC/);
  assert.match(walletProvisionAddress, /provisionResult\.addresses\.LTC/);
  assert.match(walletProvisionAddress, /provisionResult\.addresses\.USDT_TRC20/);
});

test('signup-trigger provisioning requires a server-side internal secret and a preallocated wallet index', () => {
  assert.match(provisionWallets, /isInternalProvisionAuthorized\(req\)/);
  assert.match(provisionWallets, /internalAuthorized && \(!bodyUserId \|\| !UUID_PATTERN\.test\(bodyUserId\)\)/);
  assert.match(provisionWallets, /bodyUserId !== authenticatedUserId/);
  assert.match(provisionWallets, /profile\.wallet_index <= 0/);
  assert.match(provisionWallets, /getOrDeriveUserDepositAddresses\(targetUserId\)/);
});
