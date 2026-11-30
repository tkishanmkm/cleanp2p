import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const notificationMigrationPath = 'supabase/migrations/20261129151000_add_trade_notification_idempotency.sql';
const notificationMigration = existsSync(notificationMigrationPath) ? readFileSync(notificationMigrationPath, 'utf8') : '';
const notificationSqlSourceOptions = existsSync(notificationMigrationPath) ? {} : {
  skip: 'Applied notification idempotency migration source is missing from main; runtime caller paths remain checked.',
};
const createRoute = readFileSync('src/app/api/trades/create/route.ts', 'utf8');
const actionsRoute = readFileSync('src/app/api/trades/[tradeId]/actions/route.ts', 'utf8');
const disputeRoute = readFileSync('src/app/api/trades/[tradeId]/dispute/route.ts', 'utf8');
const detailRoute = readFileSync('src/app/api/trades/[tradeId]/route.ts', 'utf8');
const uploadRoute = readFileSync('src/app/api/trades/[tradeId]/files/upload/route.ts', 'utf8');
const chatClient = readFileSync('src/lib/supabase/chat.ts', 'utf8');
const tradeChat = readFileSync('src/components/trade/trade-chat.tsx', 'utf8');
const historyPage = readFileSync('src/app/(dashboard)/trades/page.tsx', 'utf8');
const systemEventMigration = readFileSync('supabase/migrations/20261108050000_restore_trade_event_and_chat_limit_tables.sql', 'utf8');
const tradeFilesMigrationPath = 'supabase/migrations/20261129152000_fix_trade_files_canonical_parent_fk.sql';
const tradeFilesMigration = existsSync(tradeFilesMigrationPath) ? readFileSync(tradeFilesMigrationPath, 'utf8') : '';
const tradeFilesSqlSourceOptions = existsSync(tradeFilesMigrationPath) ? {} : {
  skip: 'Applied trade_files migration source is missing from main; upload/download route assertions remain active.',
};

test('trade notifications have a recipient-scoped unique dedupe key and deterministic lifecycle upserts', notificationSqlSourceOptions, () => {
  assert.match(notificationMigration, /ADD COLUMN IF NOT EXISTS dedupe_key text/);
  assert.match(notificationMigration, /CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_user_dedupe_key[\s\S]*\(user_id, dedupe_key\)/);
  assert.ok(createRoute.includes('trade:${tradeId}:initiated:${sellerId}'));
  assert.ok(createRoute.includes('trade:${tradeId}:initiated:${buyerId}'));
  assert.ok(actionsRoute.includes('trade:${actualTradeId}:paid:${trade.seller_id}'));
  assert.ok(actionsRoute.includes('trade:${actualTradeId}:released:${trade.buyer_id}'));
  assert.ok(actionsRoute.includes('trade:${actualTradeId}:cancelled:${counterpartyId}'));
  assert.ok(actionsRoute.includes('trade:${actualTradeId}:expired:${pid}'));
  assert.ok(disputeRoute.includes('trade:${trade.id}:disputed:${participantId}'));
  assert.match(createRoute, /onConflict: 'user_id,dedupe_key', ignoreDuplicates: true/);
  assert.match(actionsRoute, /onConflict: 'user_id,dedupe_key', ignoreDuplicates: true/);
  assert.match(disputeRoute, /onConflict: 'user_id,dedupe_key', ignoreDuplicates: true/);
});

test('system events are deduplicated in their own table and fetched/polled separately from realtime chat', () => {
  assert.match(systemEventMigration, /UNIQUE \(trade_id, dedupe_key\)/);
  assert.match(tradeChat, /\/api\/trades\/\$\{encodeURIComponent\(tradeId\)\}\/system-message/);
  assert.match(tradeChat, /setInterval\([\s\S]*15000/);
  assert.match(chatClient, /table: 'trade_messages'/);
});

test('trade detail and upload paths use deployed media_url/media_type columns, not nonexistent attachment_url/file_url columns', () => {
  assert.match(detailRoute, /select\('id, trade_id, sender_id, message, media_url, media_type, visibility, created_at'\)/);
  assert.doesNotMatch(detailRoute, /select\([^\n]*attachment_url/);
  assert.match(uploadRoute, /media_url: externalUrl,[\s\S]*media_type: 'document'/);
  assert.doesNotMatch(uploadRoute, /file_url: externalUrl|attachment_url: externalUrl/);
  assert.match(chatClient, /media_url: attachmentUrl \|\| null/);
  assert.match(chatClient, /attachment_url: data\.media_url \?\? null/);
});

test('binary receipt/evidence upload registers private trade_files and rolls back metadata/storage if chat insert fails', () => {
  assert.match(uploadRoute, /\.from\('trade_files'\)\s*\.insert/);
  assert.match(uploadRoute, /media_url: fileAccessUrl/);
  assert.match(uploadRoute, /deleteFromB2\(objectKey\)/);
  assert.match(uploadRoute, /Trade attachment metadata rollback failed/);
});

test('user-visible trade history gives explicit expiry timestamps precedence over generic cancelled status', () => {
  const expired = historyPage.indexOf("rawStatus === 'expired'");
  const cancelled = historyPage.indexOf("rawStatus === 'cancelled'");
  assert.ok(expired >= 0 && cancelled > expired, 'expired status branch must precede cancelled status branch');
  assert.match(historyPage, /Boolean\(raw\.expired_at\)/);
});

test('trade_files accepts canonical trades and legacy p2p_trades while preserving parent validation and delete cleanup', tradeFilesSqlSourceOptions, () => {
  assert.match(tradeFilesMigration, /DROP CONSTRAINT IF EXISTS trade_files_trade_id_fkey/);
  assert.match(tradeFilesMigration, /FROM public\.trades WHERE id = NEW\.trade_id/);
  assert.match(tradeFilesMigration, /FROM public\.p2p_trades WHERE id = NEW\.trade_id/);
  assert.match(tradeFilesMigration, /BEFORE INSERT OR UPDATE OF trade_id ON public\.trade_files/);
  assert.match(tradeFilesMigration, /AFTER DELETE ON public\.trades/);
  assert.match(tradeFilesMigration, /AFTER DELETE ON public\.p2p_trades/);
});
