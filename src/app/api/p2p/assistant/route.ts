import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { readBoundedJsonObject } from '@/lib/security/bounded-json';
import { isCanonicalDecimalString } from '@/lib/security/decimal-string';
import { generateP2PCompliancePayload, AssistantRequest } from '@/lib/p2p-compliance-assistant';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';

export const dynamic = 'force-dynamic';

const MAX_ASSISTANT_BODY_BYTES = 8 * 1024;
const SYSTEM_MESSAGE_TYPES = new Set([
  'TRADE_INITIATED', 'MARKED_PAID', 'TRADE_RELEASED', 'TRADE_CANCELLED',
  'TRADE_EXPIRED', 'TRADE_DISPUTED', 'TRADE_REPORTED', 'USER_BLOCKED',
  'FEEDBACK_LEFT', 'MODERATOR_JOINED',
]);
const PAYMENT_CATEGORIES = new Set([
  'bank_transfer', 'online_wallet', 'mobile_money', 'cash_payments', 'gift_cards', 'custom',
]);
const ALLOWED_KEYS = new Set([
  'systemMessageType', 'buyerUsername', 'sellerUsername', 'initiatorUsername',
  'initiatorRole', 'targetUsername', 'targetRole', 'amount', 'asset', 'fiatAmount',
  'fiatCurrency', 'paymentWindowMins', 'paymentMethodName', 'paymentCategory',
  'reason', 'feedbackType', 'feedbackComment',
]);

function validText(value: unknown, maxLength: number, allowEmpty = true): value is string {
  return typeof value === 'string' && value.length <= maxLength &&
    (allowEmpty || value.trim().length > 0) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value);
}

function validAmount(value: unknown): value is string | number | undefined {
  if (value === undefined) return true;
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 && value <= 1e18;
  return isCanonicalDecimalString(value, { maxLength: 32, maxIntegerDigits: 18, maxFractionDigits: 18 });
}

export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) {
      return NextResponse.json({ success: false, error: 'Authentication required.' }, { status: 401 });
    }

    const rateLimited = await enforceApiRateLimit(req, {
      scope: 'p2p:assistant',
      userId: user.id,
      maxRequests: 40,
      windowSeconds: 300,
    });
    if (rateLimited) return rateLimited;

    const parsed = await readBoundedJsonObject(req, MAX_ASSISTANT_BODY_BYTES);
    if (!parsed.ok) {
      return NextResponse.json({ success: false, error: parsed.error }, { status: parsed.status });
    }
    const body = parsed.data;
    if (Object.keys(body).some((key) => !ALLOWED_KEYS.has(key))) {
      return NextResponse.json({ success: false, error: 'Unsupported assistant request field.' }, { status: 400 });
    }
    if (typeof body.systemMessageType !== 'string' || !SYSTEM_MESSAGE_TYPES.has(body.systemMessageType)) {
      return NextResponse.json({ success: false, error: 'Unsupported system message type.' }, { status: 400 });
    }

    const stringFields: ReadonlyArray<{ key: string; limit: number; value: unknown }> = [
      { key: 'buyerUsername', limit: 64, value: body.buyerUsername },
      { key: 'sellerUsername', limit: 64, value: body.sellerUsername },
      { key: 'initiatorUsername', limit: 64, value: body.initiatorUsername },
      { key: 'targetUsername', limit: 64, value: body.targetUsername },
      { key: 'asset', limit: 20, value: body.asset },
      { key: 'fiatCurrency', limit: 8, value: body.fiatCurrency },
      { key: 'paymentMethodName', limit: 100, value: body.paymentMethodName },
      { key: 'reason', limit: 500, value: body.reason },
      { key: 'feedbackComment', limit: 500, value: body.feedbackComment },
    ];
    for (const field of stringFields) {
      if (field.value !== undefined && !validText(field.value, field.limit)) {
        return NextResponse.json({ success: false, error: 'Invalid assistant request field: ' + field.key }, { status: 400 });
      }
    }

    const roles = [body.initiatorRole, body.targetRole] as const;
    for (const value of roles) {
      if (value !== undefined && value !== 'Buyer' && value !== 'Seller' && value !== 'User') {
        return NextResponse.json({ success: false, error: 'Invalid assistant request role.' }, { status: 400 });
      }
    }
    if (body.paymentCategory !== undefined &&
        (typeof body.paymentCategory !== 'string' || !PAYMENT_CATEGORIES.has(body.paymentCategory))) {
      return NextResponse.json({ success: false, error: 'Invalid payment category.' }, { status: 400 });
    }
    if (body.feedbackType !== undefined && body.feedbackType !== 'positive' && body.feedbackType !== 'negative') {
      return NextResponse.json({ success: false, error: 'Invalid feedback type.' }, { status: 400 });
    }
    if (!validAmount(body.amount) || !validAmount(body.fiatAmount)) {
      return NextResponse.json({ success: false, error: 'Invalid assistant amount.' }, { status: 400 });
    }
    if (body.paymentWindowMins !== undefined &&
        (typeof body.paymentWindowMins !== 'number' || !Number.isSafeInteger(body.paymentWindowMins) || body.paymentWindowMins < 1 || body.paymentWindowMins > 1440)) {
      return NextResponse.json({ success: false, error: 'Invalid payment window.' }, { status: 400 });
    }

    const result = generateP2PCompliancePayload(body as unknown as AssistantRequest);
    return NextResponse.json({ success: true, ...result }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
  } catch {
    return NextResponse.json(
      { success: false, error: 'Unable to generate trade guidance.' },
      { status: 500, headers: { 'Cache-Control': 'no-store, max-age=0' } },
    );
  }
}
