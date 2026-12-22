import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const migration = read('supabase/migrations/20261216090000_trade_chat_server_side_security_guards.sql');
const blockMigration = read('supabase/migrations/20261216091000_atomic_user_block_operation.sql');
const reportRoute = read('src/app/api/trade/report/route.ts');
const systemRoute = read('src/app/api/trades/[tradeId]/system-message/route.ts');
const systemMessages = read('src/lib/trade-system-messages.ts');
const blockRoute = read('src/app/api/user/block/route.ts');
const blockStatus = read('src/app/api/user/block-status/route.ts');
const feedbackRoute = read('src/app/api/trades/[tradeId]/feedback/route.ts');
const disputeRoute = read('src/app/api/trades/[tradeId]/dispute/route.ts');
const p2pDisputeRoute = read('src/app/api/p2p/trades/[tradeId]/dispute/route.ts');
const supportRoute = read('src/app/api/trades/[tradeId]/chat-limit-support/route.ts');

test('trade message policy is installed as BEFORE INSERT triggers on the authoritative table', () => {
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.guard_trade_messages_sender\(\)/);
  assert.match(migration, /CREATE TRIGGER a_guard_trade_messages_sender\s+BEFORE INSERT ON public\.trade_messages/);
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.enforce_trade_chat_message_limit\(\)/);
  assert.match(migration, /CREATE TRIGGER b_enforce_trade_chat_message_limit\s+BEFORE INSERT ON public\.trade_messages/);
  assert.match(migration, /CREATE TRIGGER b_enforce_trade_chat_message_limit BEFORE INSERT ON public\.trade_chat_messages/);
});

test('database chat trigger validates sender, account state, participant, terminal trade and message size', () => {
  assert.match(migration, /auth\.uid\(\)/);
  assert.match(migration, /CHAT_SENDER_IDENTITY_MISMATCH/);
  assert.match(migration, /is_banned/);
  assert.match(migration, /is_restricted/);
  assert.match(migration, /is_suspended/);
  assert.match(migration, /is_on_hold/);
  assert.match(migration, /is_emergency_frozen/);
  assert.match(migration, /is_minor_restricted/);
  assert.match(migration, /TRADE_PARTICIPANT_REQUIRED/);
  assert.match(migration, /TRADE_CHAT_CLOSED/);
  assert.match(migration, /char_length\(NEW\.message\) > 1000/);
});

test('database chat trigger catches off-platform contact attempts and restricts visibility/attachments', () => {
  for (const pattern of [
    'whatsapp', 'telegram', 'discord', 'instagram', 'facebook', 'wechat', 'skype',
    'wa[.]me', 't[.]me', '@[a-z0-9_.]{4,32}', 'OFF_PLATFORM_CONTACT_BLOCKED',
  ]) assert.ok(migration.includes(pattern), 'missing contact detection: ' + pattern);
  assert.match(migration, /MODERATOR_ONLY_REQUIRES_DISPUTE/);
  assert.match(migration, /TRADE_MEDIA_TYPE_INVALID/);
  assert.match(migration, /TRADE_MEDIA_OBJECT_SCOPE_INVALID/);
  assert.match(migration, /TRADE_MEDIA_URL_NOT_ALLOWED/);
  assert.match(migration, /TRADE_MEDIA_SIZE_INVALID/);
  assert.match(migration, /TRADE_MEDIA_FILENAME_INVALID/);
});

test('per-trade message cap uses sender-scoped advisory locking and alias deduplication', () => {
  assert.match(migration, /pg_advisory_xact_lock/);
  assert.match(migration, /UNION/);
  assert.match(migration, /v_message_count >= 100/);
  assert.match(migration, /TRADE_CHAT_LIMIT_REACHED/);
});

test('report endpoint validates JSON, category, trade participation, counterparty and evidence host', () => {
  assert.match(reportRoute, /readBoundedJsonObject\(req, MAX_REPORT_BYTES\)/);
  assert.match(reportRoute, /REPORT_CATEGORIES/);
  assert.match(reportRoute, /Only trade participants can report this trade/);
  assert.match(reportRoute, /body\.reportedUserId !== counterpartyId/);
  assert.match(reportRoute, /canonicalPublicId/);
  assert.match(reportRoute, /drive[.]google[.]com/);
  assert.match(reportRoute, /dropbox[.]com/);
  assert.match(reportRoute, /1drv[.]ms/);
  assert.match(reportRoute, /sharepoint[.]com/);
  assert.match(reportRoute, /status: 503/);
  const insert = reportRoute.indexOf(".from('trade_reports')");
  const systemEvent = reportRoute.indexOf('await insertPaxonesSystemMessage');
  assert.ok(insert >= 0 && systemEvent > insert);
});

test('participant-authored system-message endpoint no longer accepts ISSUE_REPORTED', () => {
  const participantSet = systemRoute.slice(
    systemRoute.indexOf('const participantEventTypes'),
    systemRoute.indexOf('const supportEventTypes'),
  );
  assert.doesNotMatch(participantSet, /ISSUE_REPORTED/);
  assert.match(systemMessages, /The support team will review it/);
  assert.doesNotMatch(systemMessages, /Details: \$\{issueDetails\}/);
});

test('block/unblock uses one atomic authenticated RPC and bounded request body', () => {
  assert.match(blockRoute, /readBoundedJsonObject\(request, 4096\)/);
  assert.match(blockRoute, /supabase\.rpc\('set_user_block_atomic'/);
  assert.doesNotMatch(blockRoute, /\.from\('user_blocks'\)\s*\.(insert|delete)/);
  assert.doesNotMatch(blockRoute, /\.from\('profiles'\)\s*\.update\(\{\s*blocked_users/);
  assert.match(blockRoute, /is_admin_account/);
  assert.match(blockRoute, /targetRole === 'superadmin'/);
  assert.match(blockMigration, /auth\.uid\(\)/);
  assert.match(blockMigration, /pg_advisory_xact_lock/);
  assert.match(blockMigration, /FOR UPDATE/);
  assert.match(blockMigration, /ON CONFLICT \(blocker_id, blocked_id\) DO NOTHING/);
  assert.match(blockMigration, /array_append/);
  assert.match(blockMigration, /array_remove/);
  assert.match(blockMigration, /REVOKE ALL[\s\S]*FROM PUBLIC, anon/);
  assert.match(blockMigration, /GRANT EXECUTE[\s\S]*TO authenticated/);
});

test('block-status does not interpolate untrusted usernames into PostgREST OR filters', () => {
  assert.match(blockStatus, /A valid user ID or username is required/);
  assert.match(blockStatus, /\.eq\(isTargetUuid \? 'id' : 'username', targetId\)/);
  assert.doesNotMatch(blockStatus, /or\(\`id\.eq\.\$\{user\.id\},username\.eq\.\$\{targetId\}\`\)/);
  assert.match(blockStatus, /BLOCK_STATUS_UNAVAILABLE/);
  assert.match(blockStatus, /status: 503/);
});

test('feedback, dispute and chat-limit support APIs enforce bounded JSON reads', () => {
  assert.match(feedbackRoute, /readBoundedJsonObject\(req, 8192\)/);
  assert.match(disputeRoute, /readBoundedJsonObject\(req, 8192\)/);
  assert.match(p2pDisputeRoute, /readBoundedJsonObject\(req, 8192\)/);
  assert.match(supportRoute, /readBoundedJsonObject\(request, 4096\)/);
  assert.doesNotMatch(feedbackRoute, /await req\.json\(\)/);
  assert.doesNotMatch(disputeRoute, /await req\.json\(\)/);
  assert.doesNotMatch(p2pDisputeRoute, /await req\.json\(\)/);
});
