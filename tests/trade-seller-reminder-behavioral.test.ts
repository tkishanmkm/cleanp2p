import test from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';

const BUYER_ID = '11111111-1111-4111-8111-111111111111';
const SELLER_ID = '22222222-2222-4222-8222-222222222222';
const TRADE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';

type MockState = {
  callerId: string;
  paidAtMs: number;
  reminderCreated: boolean;
  emailStatus: 'PENDING' | 'SENDING' | 'SENT' | 'FAILED';
  dispatchedEmails: Array<{ to: string; from?: string; subject: string }>;
  reminderStatusUpdates: Array<Record<string, unknown>>;
};

const state: MockState = {
  callerId: BUYER_ID,
  paidAtMs: Date.now() - 9 * 60_000,
  reminderCreated: false,
  emailStatus: 'PENDING',
  dispatchedEmails: [],
  reminderStatusUpdates: [],
};

const origLoad = (Module as unknown as { _load: (...args: unknown[]) => unknown })._load;
(Module as unknown as { _load: (...args: unknown[]) => unknown })._load = function (
  request: string,
  parent: unknown,
  isMain: boolean,
) {
  if (request === 'server-only') return {};
  if (request === '@/lib/security/api-rate-limit') {
    return {
      enforceApiRateLimit: async () => null,
    };
  }
  if (request === 'nodemailer') {
    const createTransport = () => ({
      sendMail: async (mail: { to: string; from?: string; subject: string }) => {
        state.dispatchedEmails.push({ to: mail.to, from: mail.from, subject: mail.subject });
        return { messageId: '<reminder-mock@wayones.com>' };
      },
    });
    return {
      default: { createTransport },
      createTransport,
    };
  }
  if (request === '@/utils/supabase/server' || request === '@/lib/supabase/server') {
    return {
      createClient: async () => ({
        auth: {
          getUser: async () => ({
            data: { user: { id: state.callerId, email: 'caller@example.com' } },
            error: null,
          }),
        },
      }),
      getSupabaseAdminClient: () => ({
        auth: {
          admin: {
            getUserById: async (uid: string) => ({
              data: {
                user: uid === SELLER_ID ? { id: SELLER_ID, email: 'seller@example.com' } : null,
              },
              error: null,
            }),
          },
        },
        from: (table: string) => {
          let updatePayload: Record<string, unknown> | null = null;
          const builder: Record<string, unknown> = {
            select: () => builder,
            eq: () => builder,
            or: () => builder,
            update: (payload: Record<string, unknown>) => {
              updatePayload = payload;
              if (table === 'trade_seller_reminders') {
                state.reminderStatusUpdates.push(payload);
                if (typeof payload.email_status === 'string') {
                  state.emailStatus = payload.email_status as MockState['emailStatus'];
                }
              }
              return builder;
            },
            maybeSingle: async () => {
              if (table === 'trades') {
                return {
                  data: {
                    id: TRADE_ID,
                    trade_id: 'TRD-REM-1',
                    public_id: 'TRD-REM-1',
                    buyer_id: BUYER_ID,
                    seller_id: SELLER_ID,
                    status: 'paid',
                    escrow_status: 'paid',
                    asset: 'USDT',
                    crypto_amount: 50,
                    fiat_amount: 50,
                    fiat_currency: 'USD',
                  },
                  error: null,
                };
              }
              if (table === 'public_profiles') {
                return { data: { username: 'buyer_one' }, error: null };
              }
              return { data: null, error: null };
            },
            then: (resolve: (val: unknown) => void) => {
              resolve({ data: updatePayload, error: null });
            },
          };
          return builder;
        },
        rpc: async (fn: string) => {
          if (fn === 'consume_distributed_rate_limit') {
            return { data: { allowed: true, remaining: 39, retry_after_seconds: 0 }, error: null };
          }
          if (fn === 'request_trade_seller_reminder') {
            const elapsedMs = Date.now() - state.paidAtMs;
            if (elapsedMs < 10 * 60_000) {
              return {
                data: null,
                error: {
                  code: '23514',
                  message: 'Seller reminders are available ten minutes after the buyer marks the trade as paid.',
                },
              };
            }
            const firstTime = !state.reminderCreated;
            state.reminderCreated = true;
            const shouldSend = state.emailStatus !== 'SENT';
            if (shouldSend) state.emailStatus = 'SENDING';
            return {
              data: {
                success: true,
                created: firstTime,
                should_send_email: shouldSend,
                email_status: state.emailStatus,
                email_attempts: 1,
              },
              error: null,
            };
          }
          return { data: null, error: null };
        },
      }),
    };
  }
  return origLoad.call(this, request, parent, isMain);
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { handleSendEmailRequest } = require('../supabase/functions/send-email/index.ts') as typeof import('../supabase/functions/send-email/index');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { POST } = require('../src/app/api/trades/[tradeId]/actions/route') as typeof import('../src/app/api/trades/[tradeId]/actions/route');

test('POST /api/trades/[tradeId]/actions REMIND_SELLER enforces buyer auth, 10-minute threshold, mock SMTP noreply@wayones.com dispatch, and duplicate idempotency', async () => {
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const prevSecret = process.env.EMAIL_FUNCTION_AUTH_SECRET;
  const prevSiteUrl = process.env.NEXT_PUBLIC_SITE_URL;
  const origFetch = globalThis.fetch;

  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://eaiwgfxoiwxepinvcykg.supabase.co';
  process.env.EMAIL_FUNCTION_AUTH_SECRET = 'test-email-secret-minimum-32-bytes-ok';
  process.env.NEXT_PUBLIC_SITE_URL = 'https://wayones.com';

  globalThis.fetch = async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    assert.equal(url, 'https://eaiwgfxoiwxepinvcykg.supabase.co/functions/v1/send-email');
    assert.equal(init?.redirect, 'error');
    const sendMailEnv: Record<string, string | undefined> = {
      EMAIL_FUNCTION_AUTH_SECRET: process.env.EMAIL_FUNCTION_AUTH_SECRET,
      SMTP_HOST: 'smtp.hostinger.com',
      SMTP_PORT: '465',
      SMTP_USER: 'noreply@wayones.com',
      SMTP_PASSWORD: 'mock-smtp-password',
      SMTP_FROM: 'noreply@wayones.com',
    };
    return handleSendEmailRequest(
      new Request(url, {
        method: init?.method || 'POST',
        headers: init?.headers,
        body: init?.body,
      }),
      (name: string) => sendMailEnv[name],
      (() => ({
        sendMail: async (mail: { to: string; from?: string; subject: string }) => {
          state.dispatchedEmails.push({ to: mail.to, from: mail.from, subject: mail.subject });
          return { messageId: '<reminder-mock@wayones.com>' };
        },
      })) as never,
    );
  };

  try {
    const makeReq = () =>
      new Request(`https://wayones.com/api/trades/${TRADE_ID}/actions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'REMIND_SELLER' }),
      });

    // 1. Non-buyer (seller) rejected with 403 and 0 emails
    state.callerId = SELLER_ID;
    state.paidAtMs = Date.now() - 15 * 60_000;
    const sellerResp = await POST(makeReq(), { params: Promise.resolve({ tradeId: TRADE_ID }) });
    assert.equal(sellerResp.status, 403);
    assert.equal(state.dispatchedEmails.length, 0);

    // 2. Buyer before 10-minute threshold (9 minutes ago) rejected with 409 and 0 emails
    state.callerId = BUYER_ID;
    state.paidAtMs = Date.now() - 9 * 60_000;
    const youngResp = await POST(makeReq(), { params: Promise.resolve({ tradeId: TRADE_ID }) });
    assert.equal(youngResp.status, 409);
    const youngBody = (await youngResp.json()) as { error?: string };
    assert.match(String(youngBody.error), /ten minutes/i);
    assert.equal(state.dispatchedEmails.length, 0);

    // 3. Buyer after 10-minute threshold (11 minutes ago) succeeds with 1 mock email from noreply@wayones.com
    state.paidAtMs = Date.now() - 11 * 60_000;
    const readyResp = await POST(makeReq(), { params: Promise.resolve({ tradeId: TRADE_ID }) });
    assert.equal(readyResp.status, 200);
    const readyBody = (await readyResp.json()) as {
      success: boolean;
      notificationCreated: boolean;
      alreadyReminded: boolean;
      emailSent: boolean;
      emailStatus: string;
    };
    assert.equal(readyBody.success, true);
    assert.equal(readyBody.notificationCreated, true);
    assert.equal(readyBody.alreadyReminded, false);
    assert.equal(readyBody.emailSent, true);
    assert.equal(readyBody.emailStatus, 'SENT');
    assert.equal(state.dispatchedEmails.length, 1);
    assert.equal(state.dispatchedEmails[0].to, 'seller@example.com');
    assert.equal(state.dispatchedEmails[0].from, 'Wayones <noreply@wayones.com>');

    // 4. Repeat call is idempotent and sends 0 additional emails
    const repeatResp = await POST(makeReq(), { params: Promise.resolve({ tradeId: TRADE_ID }) });
    assert.equal(repeatResp.status, 200);
    const repeatBody = (await repeatResp.json()) as {
      success: boolean;
      notificationCreated: boolean;
      alreadyReminded: boolean;
      emailSent: boolean;
    };
    assert.equal(repeatBody.success, true);
    assert.equal(repeatBody.notificationCreated, false);
    assert.equal(repeatBody.alreadyReminded, true);
    assert.equal(repeatBody.emailSent, true);
    assert.equal(state.dispatchedEmails.length, 1);
  } finally {
    globalThis.fetch = origFetch;
    process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
    process.env.EMAIL_FUNCTION_AUTH_SECRET = prevSecret;
    process.env.NEXT_PUBLIC_SITE_URL = prevSiteUrl;
  }
});
