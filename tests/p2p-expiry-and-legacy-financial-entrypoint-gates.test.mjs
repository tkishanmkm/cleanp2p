import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

test('legacy expiry Cron authenticates, checks the P2P release gate, then and only then accesses the database', () => {
  const route = read('src/app/api/cron/expire-trades/route.ts');
  const auth = route.indexOf('if (!isAuthorized(req))');
  const gate = route.indexOf('resolveWorkerFeatureFlags(process.env).p2pExpiry');
  const admin = route.indexOf('getSupabaseAdminClient()');
  const rpc = route.indexOf("rpc('cancel_expired_p2p_trades')");
  assert.ok(auth >= 0 && gate > auth && admin > gate && rpc > admin);
  assert.match(route, /P2P_EXPIRY_NOT_APPROVED/);
  assert.match(route, /status:\s*423/);
});

test('canonical P2P expiry processor checks the production release gate before creating its privileged DB client', () => {
  const worker = read('src/jobs/p2pExpiryWorker.ts');
  const gate = worker.indexOf('resolveWorkerFeatureFlags(process.env).p2pExpiry');
  const admin = worker.indexOf('getSupabaseAdminClient()');
  const rpc = worker.indexOf("rpc('cancel_expired_p2p_trades')");
  assert.ok(gate >= 0 && admin > gate && rpc > admin);
});

test('P2P expiry worker feature requires separate enable, settlement approval and production release capabilities', () => {
  const config = read('src/jobs/worker-config.ts');
  const start = config.lastIndexOf('    p2pExpiry:');
  const end = config.indexOf('depositSweeper:', start);
  const block = config.slice(start, end);
  assert.match(block, /WAYONES_WORKER_ENABLE_P2P_EXPIRY/);
  assert.match(block, /WAYONES_WORKER_P2P_SETTLEMENT_APPROVED/);
  assert.match(block, /isProductionFundsMovementReleased\(env\)/);
});

test('direct sweep route applies the same release gate before importing or invoking the sweeper', () => {
  const route = read('src/app/api/workers/deposit-sweep/route.ts');
  const auth = route.indexOf('if (!auth.authorized)');
  const gate = route.indexOf('resolveWorkerFeatureFlags(process.env).depositSweeper');
  const dynamicImport = route.indexOf("await import('@/jobs/sweeperWorker')");
  assert.ok(auth >= 0 && gate > auth && dynamicImport > gate);
  assert.match(route, /DEPOSIT_SWEEPER_NOT_APPROVED/);
  assert.match(route, /status:\s*423/);
});

test('legacy withdrawal Cron and HTTP routes apply the shared release gate before processing', () => {
  for (const relative of [
    'src/app/api/cron/withdrawals/dispatch/route.ts',
    'src/app/api/workers/withdrawals/route.ts',
  ]) {
    const route = read(relative);
    const auth = route.indexOf('if (!auth.authorized)') >= 0
      ? route.indexOf('if (!auth.authorized)')
      : route.indexOf('if (!isAuthorized(req))');
    const gate = route.indexOf('resolveWorkerFeatureFlags(process.env).withdrawal');
    const processor = route.indexOf('processPendingWithdrawals(') >= 0
      ? route.indexOf('processPendingWithdrawals(')
      : route.indexOf('processAllPendingWithdrawals(');
    assert.ok(auth >= 0 && gate > auth && processor > gate, relative);
    assert.match(route, /WITHDRAWAL_WORKER_NOT_APPROVED/);
    assert.match(route, /status:\s*423/);
  }
});

test('one-item withdrawal worker route checks the shared gate before queue processing', () => {
  const route = read('src/app/api/workers/withdrawal-worker/route.ts');
  const auth = route.indexOf('if (!auth.authorized)');
  const gate = route.indexOf('resolveWorkerFeatureFlags(process.env).withdrawal');
  const processor = route.indexOf('processAllPendingWithdrawals(1)');
  assert.ok(auth >= 0 && gate > auth && processor > gate);
  assert.match(route, /WITHDRAWAL_WORKER_NOT_APPROVED/);
  assert.match(route, /status:\s*423/);
});

test('combined blockchain sync requires deposit-ingestion and withdrawal release flags before invoking either', () => {
  const route = read('src/app/api/jobs/blockchain-sync/route.ts');
  const auth = route.indexOf('if (!verifyCronAuthorization(req))');
  const gate = route.indexOf('if (!features.depositIngestion || !features.withdrawal)');
  const ingestion = route.indexOf('await runDepositIngestion()');
  const withdrawal = route.indexOf('await processAllPendingWithdrawals(10)');
  assert.ok(auth >= 0 && gate > auth && ingestion > gate && withdrawal > gate);
  assert.match(route, /BLOCKCHAIN_SYNC_NOT_APPROVED/);
  assert.match(route, /status:\s*423/);
});

test('internal and cron deposit-ingestion routes respect the shared non-crediting ingestion feature flag', () => {
  const internalRoute = read('src/app/api/internal/chain-ingest/route.ts');
  const internalAuth = internalRoute.indexOf('if (!isStrongInternalSecret');
  const internalGate = internalRoute.indexOf('resolveWorkerFeatureFlags(process.env).depositIngestion');
  const internalDb = internalRoute.indexOf('getSupabaseAdminClient()');
  assert.ok(internalAuth >= 0 && internalGate > internalAuth && internalDb > internalGate);
  assert.match(internalRoute, /DEPOSIT_INGESTION_DISABLED/);

  const cronRoute = read('src/app/api/cron/indexer/route.ts');
  const cronAuth = cronRoute.indexOf('if (!isAuthorized(request))');
  const cronGate = cronRoute.indexOf('resolveWorkerFeatureFlags(process.env).depositIngestion');
  const ingest = cronRoute.indexOf('await runDepositIngestion()');
  assert.ok(cronAuth >= 0 && cronGate > cronAuth && ingest > cronGate);
  assert.match(cronRoute, /DEPOSIT_INGESTION_DISABLED/);
});

test('retired duplicate scheduler registers no timers and cannot start financial workers', () => {
  const scheduler = read('src/jobs/scheduler.ts');
  assert.match(scheduler, /RETIRED/);
  assert.match(scheduler, /no jobs registered/i);
  assert.doesNotMatch(scheduler, /cron\\.schedule/);
  assert.doesNotMatch(scheduler, /runDepositSweeper|processExpiredP2PTrades|processAllPendingWithdrawals|runDepositIngestion/);
  assert.ok(scheduler.includes('src/worker.ts'));
});


test('legacy deposit worker/listener endpoints require the shared ingestion opt-in after worker auth', () => {
  for (const relative of [
    'src/app/api/workers/deposit-worker/route.ts',
    'src/app/api/workers/deposit-listener/route.ts',
  ]) {
    const route = read(relative);
    const auth = route.indexOf('if (!auth.authorized)');
    const gate = route.indexOf('resolveWorkerFeatureFlags(process.env).depositIngestion');
    const ingestion = route.indexOf('runDepositIngestion()');
    assert.ok(auth >= 0 && gate > auth && ingestion > gate, relative);
    assert.match(route, /DEPOSIT_INGESTION_DISABLED/);
    assert.match(route, /status:\s*423/);
  }
});


test('all authenticated deposit registration webhooks and the wallet registration endpoint share the ingestion release gate', () => {
  const contracts = [
    {
      file: 'src/app/api/webhooks/deposit/route.ts',
      auth: 'if (!isDirectHeaderValid)',
    },
    {
      file: 'src/app/api/webhooks/alchemy/route.ts',
      auth: 'if (!signature || !verifySignature(rawBody, signature, SYSTEM_CONFIG.secrets.webhook))',
    },
    {
      file: 'src/app/api/webhooks/blockcypher/route.ts',
      auth: 'if (!auth.authorized)',
    },
    {
      file: 'src/app/api/webhooks/litecoin/route.ts',
      auth: 'if (!auth.authorized)',
    },
    {
      file: 'src/app/api/wallet/deposit/route.ts',
      auth: 'if (!auth.authorized)',
    },
  ];

  for (const contract of contracts) {
    const route = read(contract.file);
    const auth = route.indexOf(contract.auth);
    const gate = route.indexOf('resolveWorkerFeatureFlags(process.env).depositIngestion');
    const adminClient = route.indexOf('getSupabaseAdminClient()', Math.max(gate, 0));
    const pendingRegistration = route.indexOf("rpc('register_pending_deposit'", Math.max(gate, 0));

    assert.match(route, /resolveWorkerFeatureFlags/);
    assert.ok(auth >= 0 && gate > auth, contract.file + ': authenticate before feature gate');
    assert.ok(adminClient > gate, contract.file + ': gate before privileged DB client');
    assert.ok(pendingRegistration > gate, contract.file + ': gate before pending deposit registration');
    assert.match(route, /DEPOSIT_INGESTION_DISABLED/);
    assert.match(route, /status:\s*423/);
  }

  const pluralWebhookAlias = read('src/app/api/webhooks/deposits/route.ts');
  assert.match(pluralWebhookAlias, /from '\.\.\/deposit\/route'/);
});


test('all P2P escrow reservation, release, cancellation and dispute-settlement paths require the production funds interlock', () => {
  const contracts = [
    { file: 'src/app/api/trades/route.ts', rpc: "rpc('initiate_trade_with_escrow'" },
    { file: 'src/app/api/trades/create/route.ts', rpc: "rpc('initiate_trade_with_escrow'" },
    { file: 'src/app/api/trades/initiate/route.ts', rpc: "rpc('initiate_trade_with_escrow'" },
    { file: 'src/app/api/p2p/orders/create/route.ts', rpc: "rpc('initiate_trade_with_escrow'" },
    { file: 'src/app/api/p2p/trades/[tradeId]/release/route.ts', rpc: "rpc('release_trade_escrow'" },
    { file: 'src/app/api/p2p/trade/release/route.ts', rpc: "rpc('release_trade_escrow'" },
    { file: 'src/app/api/p2p/trades/[tradeId]/cancel/route.ts', rpc: "rpc('cancel_p2p_trade'" },
    { file: 'src/app/api/p2p/trade/cancel/route.ts', rpc: "rpc('cancel_p2p_trade'" },
  ];

  for (const contract of contracts) {
    const source = read(contract.file);
    const gate = source.indexOf('isProductionFundsMovementReleased()');
    const rpc = source.indexOf(contract.rpc);
    assert.ok(gate >= 0 && rpc > gate, contract.file + ': production funds gate must precede settlement RPC');
    assert.match(source, /PRODUCTION_P2P_SETTLEMENT_DISABLED/);
    assert.match(source, /status:\s*423/);
  }

  const actions = read('src/app/api/trades/[tradeId]/actions/route.ts');
  const releaseGate = actions.indexOf('isProductionFundsMovementReleased()');
  const releaseRpc = actions.indexOf("rpc('release_trade_escrow'");
  const cancelGate = actions.indexOf('isProductionFundsMovementReleased()', releaseGate + 1);
  const cancelRpc = actions.indexOf("rpc('cancel_p2p_trade'");
  assert.ok(releaseGate >= 0 && releaseRpc > releaseGate);
  assert.ok(cancelGate > releaseGate && cancelRpc > cancelGate);

  const helper = read('src/lib/p2p/escrowService.ts');
  assert.ok(helper.indexOf('isProductionFundsMovementReleased()') < helper.indexOf("rpc('lock_p2p_escrow'"));

  const dispute = read('src/lib/admin-dispute-settlement.ts');
  assert.ok(dispute.indexOf('isProductionFundsMovementReleased()') < dispute.indexOf("rpc('admin_resolve_trade_dispute_atomic'"));

  const splitDispute = read('src/app/api/admin/support-admins/dispute-recommendations/route.ts');
  assert.ok(splitDispute.indexOf('isProductionFundsMovementReleased()') < splitDispute.indexOf('rpc("admin_settle_support_dispute_split_atomic"'));

  const legacyComplete = read('src/lib/supabase/db.ts');
  assert.ok(legacyComplete.indexOf('isProductionFundsMovementReleased()') < legacyComplete.indexOf("rpc('complete_trade'"));
});


test('internal balance transfers and withdrawal approvals require source-controlled production funds release', () => {
  const internalTransfer = read('src/app/api/wallet/transfer/route.ts');
  const transferGate = internalTransfer.indexOf('isProductionFundsMovementReleased()');
  const transferAdminClient = internalTransfer.indexOf('getSupabaseAdminClient()', transferGate);
  const transferRpc = internalTransfer.indexOf("rpc('execute_internal_transfer'", transferGate);
  assert.ok(transferGate >= 0 && transferAdminClient > transferGate && transferRpc > transferAdminClient);
  assert.match(internalTransfer, /PRODUCTION_INTERNAL_TRANSFER_DISABLED/);
  assert.match(internalTransfer, /status:\s*423/);

  const approval = read('src/app/api/admin/withdrawals/approve/route.ts');
  const approvalGate = approval.indexOf('isProductionFundsMovementReleased()');
  const approvalAdminClient = approval.indexOf('getSupabaseAdminClient()', approvalGate);
  const approvalRpc = approval.indexOf("rpc('approve_withdrawal'", approvalGate);
  assert.ok(approvalGate >= 0 && approvalAdminClient > approvalGate && approvalRpc > approvalAdminClient);
  assert.match(approval, /PRODUCTION_WITHDRAWAL_APPROVAL_DISABLED/);

  const review = read('src/app/api/admin/withdrawals/review/route.ts');
  const approveBranch = review.indexOf("if (action === 'APPROVE')");
  const reviewGate = review.indexOf('isProductionFundsMovementReleased()', approveBranch);
  const reviewApprovalRpc = review.indexOf("rpc('approve_withdrawal'", reviewGate);
  const reviewRefundRpc = review.indexOf("rpc('reject_withdrawal_pending_approval'");
  assert.ok(approveBranch >= 0 && reviewGate > approveBranch && reviewApprovalRpc > reviewGate);
  assert.ok(reviewRefundRpc > reviewApprovalRpc, 'safe reject/refund remains available to unwind reserved funds');

  const globalControls = read('src/app/api/admin/support-admins/global-withdrawals/route.ts');
  const enableGate = globalControls.indexOf('if (body.enabled === true && !isProductionFundsMovementReleased())');
  const enableRpc = globalControls.indexOf('rpc("support_admin_set_global_withdrawals"', enableGate);
  assert.ok(enableGate >= 0 && enableRpc > enableGate);
  assert.match(globalControls, /canEnable:\s*fundsReleaseReady/);
});


test('admin balance adjustment service cannot be activated by its legacy environment flag', () => {
  const adjustment = read('src/lib/admin-balance-adjustment.ts');
  const gate = adjustment.indexOf('isProductionFundsMovementReleased()');
  const legacyEnvGate = adjustment.indexOf("process.env.PAXONES_ATOMIC_ADMIN_BALANCE_ENABLED");
  const adminClient = adjustment.indexOf('getSupabaseAdminClient()');
  const adjustmentRpc = adjustment.indexOf("rpc('admin_adjust_wallet_asset_balance'");
  assert.ok(gate >= 0 && legacyEnvGate > gate && adminClient > legacyEnvGate && adjustmentRpc > adminClient);
  assert.match(adjustment, /PRODUCTION_ADMIN_BALANCE_ADJUSTMENT_DISABLED/);
});


test('administrator cannot unlock a user withdrawal restriction before production funds release', () => {
  const userAdmin = read('src/app/api/admin/users/[userId]/route.ts');
  const unlockBranch = userAdmin.indexOf('action === "toggle_withdrawal"');
  const unlockRpc = userAdmin.indexOf('"admin_update_user_control"', unlockBranch);
  const adminClient = userAdmin.indexOf('getSupabaseAdminClient()', unlockBranch);
  assert.ok(unlockBranch >= 0 && adminClient > unlockBranch && unlockRpc > adminClient);
  assert.match(userAdmin, /PRODUCTION_USER_WITHDRAWAL_UNLOCK_DISABLED/);
  assert.match(userAdmin, /status:\s*423/);
  assert.ok(userAdmin.indexOf('isProductionFundsMovementReleased()', unlockBranch) < adminClient);
});


test('shared wallet provisioning and legacy escrow services cannot bypass production funds release with env flags', () => {
  const hd = read('src/lib/hd-derivation-engine.ts');
  const provisionFlag = hd.slice(
    hd.indexOf('export function isDepositAddressProvisioningEnabled'),
    hd.indexOf('function fingerprintAccountNode'),
  );
  assert.ok(provisionFlag.indexOf('isProductionFundsMovementReleased(env)') >= 0);
  assert.ok(
    provisionFlag.indexOf('isProductionFundsMovementReleased(env)') <
      provisionFlag.indexOf('WAYONES_ENABLE_DEPOSIT_ADDRESS_PROVISIONING'),
  );

  const provisionService = hd.slice(
    hd.indexOf('export async function getOrDeriveUserDepositAddresses'),
  );
  assert.ok(
    provisionService.indexOf('isDepositAddressProvisioningEnabled()') <
      provisionService.indexOf('getAdminClient()'),
  );
  assert.ok(
    provisionService.indexOf('isDepositAddressProvisioningEnabled()') <
      provisionService.indexOf("rpc('provision_user_wallets_atomic'"),
  );

  const escrow = read('src/lib/services/escrowService.ts');
  const escrowGate = escrow.indexOf('isProductionFundsMovementReleased()');
  const escrowAdminClient = escrow.indexOf('getSupabaseAdminClient()', escrowGate);
  const escrowRpc = escrow.indexOf("rpc('initiate_trade_with_escrow'", escrowGate);
  assert.ok(escrowGate >= 0 && escrowAdminClient > escrowGate && escrowRpc > escrowAdminClient);
  assert.match(escrow, /PRODUCTION_P2P_SETTLEMENT_DISABLED/);
});


test('platform settings APIs cannot clear withdrawal/transfer protections and report the forced effective state', () => {
  const service = read('src/lib/platform-settings.ts');
  const serviceGate = service.indexOf('!isProductionFundsMovementReleased()');
  const serviceClient = service.indexOf('getSupabaseAdminClient()', serviceGate);
  const serviceRpc = service.indexOf('rpc("admin_set_platform_controls_authorized"', serviceGate);
  assert.ok(serviceGate >= 0 && serviceClient > serviceGate && serviceRpc > serviceClient);

  const route = read('src/app/api/admin/platform-settings/route.ts');
  const postGate = route.indexOf('!isProductionFundsMovementReleased()');
  const routeClient = route.indexOf('getSupabaseAdminClient()', postGate);
  const routeRpc = route.indexOf('"admin_set_platform_controls_authorized"', postGate);
  assert.ok(postGate >= 0 && routeClient > postGate && routeRpc > routeClient);
  assert.match(route, /PRODUCTION_FUNDS_CONTROLS_CANNOT_BE_CLEARED/);

  const effectiveState = route.slice(
    route.indexOf('function getEffectivePlatformSettings'),
    route.indexOf('const ALLOWED_KEYS'),
  );
  assert.match(effectiveState, /prevent_withdrawals:\s*settings\.prevent_withdrawals \|\| !fundsReleaseReady/);
  assert.match(effectiveState, /prevent_transfers:\s*settings\.prevent_transfers \|\| !fundsReleaseReady/);
  assert.match(effectiveState, /funds_release_ready:\s*fundsReleaseReady/);
});


test('ad server action and legacy admin trade intervention cannot bypass the P2P funds-release interlock', () => {
  const adActions = read('src/app/ad/actions.ts');
  const createAction = adActions.slice(
    adActions.indexOf('export async function createTradeOrderWithEscrow'),
  );
  const actionGate = createAction.indexOf('isProductionFundsMovementReleased()');
  const userClient = createAction.indexOf('await createClient()', actionGate);
  const adminClient = createAction.indexOf('getSupabaseAdminClient()', actionGate);
  const escrowRpc = createAction.indexOf("rpc('initiate_trade_with_escrow'", actionGate);
  assert.ok(actionGate >= 0 && userClient > actionGate && adminClient > userClient && escrowRpc > adminClient);
  assert.match(createAction, /PRODUCTION_P2P_SETTLEMENT_DISABLED/);

  const adminTrade = read('src/app/api/admin/trades/[tradeId]/route.ts');
  const interveneBranch = adminTrade.indexOf('if (action === "intervene")');
  const interveneGate = adminTrade.indexOf('isProductionFundsMovementReleased()', interveneBranch);
  const releaseRpc = adminTrade.indexOf('rpc("release_trade_escrow"', interveneGate);
  const refundRpc = adminTrade.indexOf('rpc("cancel_p2p_trade"', interveneGate);
  assert.ok(interveneBranch >= 0 && interveneGate > interveneBranch);
  assert.ok(releaseRpc > interveneGate && refundRpc > interveneGate);
  assert.match(adminTrade, /PRODUCTION_P2P_SETTLEMENT_DISABLED/);
  assert.match(adminTrade, /status:\s*423/);
});
