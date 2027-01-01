import test from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';

type MockDbState = {
  user: { id: string; email?: string } | null;
  trade: { id: string; trade_id?: string; buyer_id: string; seller_id: string } | null;
  existingRequest: {
    id: string;
    support_ticket_id: string | null;
    status: string;
    email_status: string;
  } | null;
  duplicateOnReserve: boolean;
  ticketInserts: Array<unknown>;
  emailStatusUpdates: Array<unknown>;
};

const state: MockDbState = {
  user: { id: 'buyer-1', email: 'buyer@example.com' },
  trade: {
    id: '11111111-1111-4111-8111-111111111111',
    trade_id: 'TRD-1001',
    buyer_id: 'buyer-1',
    seller_id: 'seller-1',
  },
  existingRequest: null,
  duplicateOnReserve: false,
  ticketInserts: [],
  emailStatusUpdates: [],
};

const origLoad = (Module as unknown as { _load: (...args: unknown[]) => unknown })._load;
(Module as unknown as { _load: (...args: unknown[]) => unknown })._load = function (
  request: string,
  parent: unknown,
  isMain: boolean,
) {
  if (request === 'server-only') return {};
  if (request === '@/lib/supabase/server') {
    return {
      createClient: async () => ({
        auth: {
          getUser: async () => ({
            data: { user: state.user },
            error: state.user ? null : { message: 'Unauthorized' },
          }),
        },
      }),
      getSupabaseAdminClient: () => ({
        from: (table: string) => {
          let isUpdate = false;
          let updatePayload: Record<string, unknown> | null = null;
          const builder: Record<string, unknown> = {
            select: () => builder,
            eq: () => builder,
            delete: () => builder,
            update: (payload: Record<string, unknown>) => {
              isUpdate = true;
              updatePayload = payload;
              if (table === 'trade_chat_limit_requests' && 'email_status' in payload) {
                state.emailStatusUpdates.push(payload);
              }
              return builder;
            },
            insert: (payload: unknown) => {
              if (table === 'support_tickets') {
                state.ticketInserts.push(payload);
              }
              return {
                select: () => ({
                  single: async () => {
                    if (table === 'trade_chat_limit_requests') {
                      if (state.duplicateOnReserve) {
                        return { data: null, error: { code: '23505', message: 'duplicate' } };
                      }
                      return { data: { id: 'req-1', support_ticket_id: null }, error: null };
                    }
                    if (table === 'support_tickets') {
                      return { data: { id: 'ticket-1' }, error: null };
                    }
                    return { data: null, error: null };
                  },
                }),
              };
            },
            maybeSingle: async () => {
              if (table === 'trades') return { data: state.trade, error: null };
              if (table === 'trade_chat_limit_requests') return { data: state.existingRequest, error: null };
              return { data: null, error: null };
            },
            then: (resolve: (val: unknown) => void) => {
              if (isUpdate) {
                resolve({ data: updatePayload, error: null });
              } else {
                resolve({ data: null, error: null });
              }
            },
          };
          return builder;
        },
      }),
    };
  }
  return origLoad.call(this, request, parent, isMain);
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { POST } = require('../src/app/api/trades/[tradeId]/chat-limit-support/route.ts') as typeof import('../src/app/api/trades/[tradeId]/chat-limit-support/route');

function resetState() {
  state.user = { id: 'buyer-1', email: 'buyer@example.com' };
  state.trade = {
    id: '11111111-1111-4111-8111-111111111111',
    trade_id: 'TRD-1001',
    buyer_id: 'buyer-1',
    seller_id: 'seller-1',
  };
  state.existingRequest = null;
  state.duplicateOnReserve = false;
  state.ticketInserts = [];
  state.emailStatusUpdates = [];
}

test('chat-limit-support rejects unauthenticated users and non-participants', async () => {
  resetState();
  state.user = null;
  const unauthRes = await POST(
    new Request('https://wayones.example/api/trades/t1/chat-limit-support', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'help' }),
    }),
    { params: Promise.resolve({ tradeId: '11111111-1111-4111-8111-111111111111' }) },
  );
  assert.equal(unauthRes.status, 401);

  resetState();
  state.user = { id: 'intruder-999', email: 'intruder@example.com' };
  const forbiddenRes = await POST(
    new Request('https://wayones.example/api/trades/t1/chat-limit-support', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'help' }),
    }),
    { params: Promise.resolve({ tradeId: '11111111-1111-4111-8111-111111111111' }) },
  );
  assert.equal(forbiddenRes.status, 403);
});

test('chat-limit-support refuses non-supabase.co or non-HTTPS URLs before fetching', async () => {
  resetState();
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const prevSecret = process.env.EMAIL_FUNCTION_AUTH_SECRET;
  const prevFetch = globalThis.fetch;
  let fetchCalled = false;

  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://attacker.example.com';
  process.env.EMAIL_FUNCTION_AUTH_SECRET = 'secret-for-email-function-0123456789abcdef';
  globalThis.fetch = (async () => {
    fetchCalled = true;
    return new Response(JSON.stringify({ success: true }), { status: 200 });
  }) as typeof fetch;

  try {
    const res = await POST(
      new Request('https://wayones.example/api/trades/t1/chat-limit-support', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Need moderator review' }),
      }),
      { params: Promise.resolve({ tradeId: '11111111-1111-4111-8111-111111111111' }) },
    );
    assert.equal(res.status, 201);
    const json = await res.json();
    assert.equal(json.emailSent, false);
    assert.equal(fetchCalled, false);
    assert.deepEqual(state.emailStatusUpdates[0], {
      email_status: 'failed',
      updated_at: (state.emailStatusUpdates[0] as { updated_at: string }).updated_at,
    });
  } finally {
    globalThis.fetch = prevFetch;
    process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
    process.env.EMAIL_FUNCTION_AUTH_SECRET = prevSecret;
  }
});

test('chat-limit-support dispatches to verified .supabase.co send-email with redirect=error and handles idempotent replays', async () => {
  resetState();
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const prevSecret = process.env.EMAIL_FUNCTION_AUTH_SECRET;
  const prevFetch = globalThis.fetch;
  const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];

  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://eaiwgfxoiwxepinvcykg.supabase.co';
  process.env.EMAIL_FUNCTION_AUTH_SECRET = 'secret-for-email-function-0123456789abcdef';
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    fetchCalls.push({ url: String(input), init });
    return new Response(JSON.stringify({ success: true, messageId: 'm1' }), { status: 200 });
  }) as typeof fetch;

  try {
    const res = await POST(
      new Request('https://wayones.example/api/trades/t1/chat-limit-support', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Reached 100 messages' }),
      }),
      { params: Promise.resolve({ tradeId: '11111111-1111-4111-8111-111111111111' }) },
    );
    assert.equal(res.status, 201);
    const json = await res.json();
    assert.equal(json.success, true);
    assert.equal(json.alreadySubmitted, false);
    assert.equal(json.emailSent, true);
    assert.equal(state.ticketInserts.length, 1);
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].url, 'https://eaiwgfxoiwxepinvcykg.supabase.co/functions/v1/send-email');
    assert.equal(fetchCalls[0].init?.redirect, 'error');
    assert.equal(fetchCalls[0].init?.cache, 'no-store');

    // Replay when already submitted & emailed must not create another ticket or resend email
    state.duplicateOnReserve = true;
    state.existingRequest = {
      id: 'req-1',
      support_ticket_id: 'ticket-1',
      status: 'submitted',
      email_status: 'sent',
    };
    const replayRes = await POST(
      new Request('https://wayones.example/api/trades/t1/chat-limit-support', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Reached 100 messages' }),
      }),
      { params: Promise.resolve({ tradeId: '11111111-1111-4111-8111-111111111111' }) },
    );
    assert.equal(replayRes.status, 200);
    const replayJson = await replayRes.json();
    assert.equal(replayJson.alreadySubmitted, true);
    assert.equal(replayJson.emailSent, true);
    assert.equal(state.ticketInserts.length, 1);
    assert.equal(fetchCalls.length, 1);
  } finally {
    globalThis.fetch = prevFetch;
    process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
    process.env.EMAIL_FUNCTION_AUTH_SECRET = prevSecret;
  }
});
