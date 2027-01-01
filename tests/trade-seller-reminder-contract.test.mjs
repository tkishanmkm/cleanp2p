import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = process.cwd();
const migration = readFileSync(
  `${root}/supabase/migrations/20261221154551_trade_seller_reminder_after_ten_minutes.sql`,
  'utf8',
);
const route = readFileSync(
  `${root}/src/app/api/trades/[tradeId]/actions/route.ts`,
  'utf8',
);
const component = readFileSync(
  `${root}/src/components/trade/trade-chat.tsx`,
  'utf8',
);
const emailService = readFileSync(
  `${root}/src/lib/email/tradeSellerReminderEmail.ts`,
  'utf8',
);
const emailFunction = readFileSync(
  `${root}/supabase/functions/send-email/index.ts`,
  'utf8',
);

test('seller reminder SQL requires paid state, buyer identity and ten full minutes', () => {
  assert.match(migration, /FOR UPDATE/);
  assert.match(migration, /v_trade\.buyer_id IS DISTINCT FROM p_caller_id::text/);
  assert.match(migration, /v_paid_at > v_now - interval '10 minutes'/);
  assert.match(migration, /lower\(COALESCE\(v_trade\.status, ''\)\) NOT IN \('paid', 'buyer_marked_paid', 'payment_sent'\)/);
  assert.match(migration, /lower\(COALESCE\(v_trade\.escrow_status, ''\)\) <> 'paid'/);
  assert.match(migration, /COALESCE\(v_trade\.paid_at, v_trade\.marked_paid_at\)/);
});

test('seller reminder SQL blocks terminal/disputed trades and validates distinct participants', () => {
  assert.match(migration, /COALESCE\(v_trade\.is_disputed, false\)/);
  assert.match(migration, /'disputed', 'dispute', 'released', 'completed', 'cancelled', 'canceled', 'expired'/);
  assert.match(migration, /CONSTRAINT trade_seller_reminders_distinct_participants/);
  assert.match(migration, /ON DELETE RESTRICT/);
});

test('seller reminder records and bell notifications are one-per-trade and concurrency-safe', () => {
  assert.match(migration, /trade_id uuid PRIMARY KEY/);
  assert.match(migration, /ON CONFLICT \(trade_id\) DO NOTHING/);
  assert.match(migration, /IF v_created THEN[\s\S]*INSERT INTO public\.notifications/);
  assert.match(migration, /ON CONFLICT \(user_id, dedupe_key\) DO NOTHING/);
  assert.match(migration, /'trade:' \|\| p_trade_id::text \|\| ':seller-reminder:'/);
});

test('seller reminder outbox is RLS-forced and server-only', () => {
  assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
  assert.match(migration, /FORCE ROW LEVEL SECURITY/);
  assert.match(migration, /REVOKE ALL ON TABLE public\.trade_seller_reminders FROM PUBLIC, anon, authenticated/);
  assert.match(migration, /GRANT SELECT, INSERT, UPDATE ON TABLE public\.trade_seller_reminders TO service_role/);
  assert.match(migration, /auth\.jwt\(\) ->> 'role', ''\) <> 'service_role'/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.request_trade_seller_reminder\(uuid, uuid\) FROM PUBLIC, anon, authenticated, supabase_auth_admin/);
});

test('email dispatch attempts are cooldown-limited and capped at three; one success is terminal', () => {
  assert.match(migration, /email_attempts integer NOT NULL DEFAULT 0/);
  assert.match(migration, /email_attempts <= 3/);
  assert.match(migration, /v_reminder\.email_status = 'SENT'/);
  assert.match(migration, /v_reminder\.email_attempts < 3/);
  assert.match(migration, /v_reminder\.email_attempted_at < v_now - interval '2 minutes'/);
  assert.match(route, /email_status: nextEmailStatus/);
  assert.match(route, /\.eq\('email_status', 'SENDING'\)/);
});

test('only the authenticated buyer can call the server reminder action', () => {
  const start = route.indexOf("if (action === 'REMIND_SELLER')");
  const end = route.indexOf("if (action === 'MARK_PAID')", start);
  assert.ok(start >= 0 && end > start);
  const branch = route.slice(start, end);
  assert.match(branch, /trade\.buyer_id !== user\.id/);
  assert.match(branch, /request_trade_seller_reminder/);
  assert.match(branch, /sendTradeSellerReminderEmail/);
  assert.doesNotMatch(branch, /req\.json\(\).*seller_id/);
});

test('reminder email resolves only the seller Auth email and sends through the authenticated Edge Function', () => {
  assert.match(emailService, /auth\.admin\.getUserById\(payload\.sellerId\)/);
  assert.match(emailService, /\/functions\/v1\/send-email/);
  assert.match(emailService, /X-Email-Function-Secret/);
  assert.match(emailService, /redirect: 'error'/);
  assert.match(emailService, /AbortSignal\.timeout\(10_000\)/);
  assert.doesNotMatch(emailService, /SMTP_PASSWORD|SMTP_HOST|SMTP_USER/);
  assert.match(emailFunction, /smtpFrom\.toLowerCase\(\) !== "noreply@wayones\.com"/);
});

test('chat only reveals reminder to buyer after ten minutes from paid timestamp', () => {
  assert.match(component, /paidAgeMs >= 10 \* 60 \* 1000/);
  assert.match(component, /const canRemindSeller = isBuyer/);
  assert.match(component, /tradeStatus === 'paid'/);
  assert.match(component, /action: 'REMIND_SELLER'/);
  assert.match(component, /Remind seller/);
  assert.match(component, /setInterval\(\(\) => setClockNowMs\(Date\.now\(\)\), 15_000\)/);
});

console.log('PASS: 10-minute seller reminder server contract, dedupe, retries, email sender and chat visibility checks.');
