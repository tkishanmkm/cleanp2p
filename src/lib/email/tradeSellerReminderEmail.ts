import 'server-only';

import { getSupabaseAdminClient } from '@/utils/supabase/server';
import { getSiteOrigin } from '@/lib/site-origin';

export interface TradeSellerReminderEmailPayload {
  tradeId: string;
  publicId?: string | null;
  sellerId: string;
  buyerUsername?: string | null;
  asset?: string | null;
  cryptoAmount?: number | string | null;
  fiatAmount?: number | string | null;
  fiatCurrency?: string | null;
}

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (character) => {
    switch (character) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      case "'": return '&#039;';
      default: return character;
    }
  });
}

function buildTradeUrl(publicId: string | null | undefined, tradeId: string): string {
  const identifier = String(publicId || tradeId).trim();
  if (!identifier || identifier.length > 128 || /[\u0000-\u001f\u007f]/.test(identifier)) {
    throw new Error('TRADE_REFERENCE_INVALID');
  }
  return new URL(`/trade/${encodeURIComponent(identifier)}`, getSiteOrigin()).toString();
}

/**
 * Sends one seller-only reminder through the existing authenticated Supabase
 * send-email Edge Function. SMTP credentials are never read by this service.
 */
export async function sendTradeSellerReminderEmail(
  payload: TradeSellerReminderEmailPayload,
): Promise<{ success: boolean; errorCode?: string }> {
  try {
    const admin = getSupabaseAdminClient();
    const { data: userResult, error: userError } = await admin.auth.admin.getUserById(payload.sellerId);
    if (userError || !userResult?.user?.email) {
      return { success: false, errorCode: 'SELLER_EMAIL_UNAVAILABLE' };
    }

    const recipient = userResult.user.email.trim();
    if (recipient.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
      return { success: false, errorCode: 'SELLER_EMAIL_INVALID' };
    }

    const supabaseUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || '').trim();
    let parsedSupabaseUrl: URL;
    try {
      parsedSupabaseUrl = new URL(supabaseUrl);
    } catch {
      return { success: false, errorCode: 'SUPABASE_URL_INVALID' };
    }
    if (
      parsedSupabaseUrl.protocol !== 'https:' ||
      !parsedSupabaseUrl.hostname.toLowerCase().endsWith('.supabase.co') ||
      parsedSupabaseUrl.username ||
      parsedSupabaseUrl.password ||
      (parsedSupabaseUrl.port !== '' && parsedSupabaseUrl.port !== '443') ||
      parsedSupabaseUrl.search ||
      parsedSupabaseUrl.hash
    ) {
      return { success: false, errorCode: 'SUPABASE_URL_INVALID' };
    }

    const secret = process.env.EMAIL_FUNCTION_AUTH_SECRET?.trim();
    if (!secret || secret.length < 32) {
      return { success: false, errorCode: 'EMAIL_AUTH_SECRET_MISSING' };
    }

    const tradeUrl = buildTradeUrl(payload.publicId, payload.tradeId);
    const tradeReference = escapeHtml(payload.publicId || payload.tradeId);
    const buyerName = escapeHtml(payload.buyerUsername || 'The buyer');
    const asset = escapeHtml(payload.asset || 'Crypto asset');
    const cryptoAmount = escapeHtml(payload.cryptoAmount ?? '');
    const fiatAmount = escapeHtml(payload.fiatAmount ?? '');
    const fiatCurrency = escapeHtml(payload.fiatCurrency || '');
    const safeUrl = escapeHtml(tradeUrl);

    const subject = `Action requested: please review P2P trade ${String(payload.publicId || payload.tradeId).slice(0, 64)}`;
    const text = [
      'The buyer has asked you to review the payment status of a P2P trade on Wayones.',
      `Trade reference: ${payload.publicId || payload.tradeId}`,
      `Buyer: ${payload.buyerUsername || 'The buyer'}`,
      `Amount: ${payload.cryptoAmount ?? ''} ${payload.asset || ''}`,
      `Fiat amount: ${payload.fiatAmount ?? ''} ${payload.fiatCurrency || ''}`,
      '',
      'Please open the trade and verify the payment directly in your receiving account before releasing escrow.',
      'Never release crypto based only on a screenshot or email notification.',
      tradeUrl,
    ].join('\n');

    const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#080d18;color:#e5e7eb;font-family:Arial,Helvetica,sans-serif;padding:24px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#111827;border:1px solid #293548;border-radius:16px;padding:28px">
<tr><td><h1 style="font-size:21px;margin:0 0 12px;color:#fff">Please review your P2P trade</h1>
<p style="font-size:14px;line-height:1.6;color:#cbd5e1">${buyerName} has sent you a reminder to review the payment status. The buyer marked the trade as paid at least ten minutes ago.</p>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#0b1220;border-radius:10px;padding:14px">
<tr><td style="padding:7px 0;color:#94a3b8;font-size:12px">Trade reference</td><td align="right" style="padding:7px 0;color:#fff;font-size:13px">${tradeReference}</td></tr>
<tr><td style="padding:7px 0;color:#94a3b8;font-size:12px">Crypto amount</td><td align="right" style="padding:7px 0;color:#fff;font-size:13px">${cryptoAmount} ${asset}</td></tr>
<tr><td style="padding:7px 0;color:#94a3b8;font-size:12px">Fiat amount</td><td align="right" style="padding:7px 0;color:#fff;font-size:13px">${fiatAmount} ${fiatCurrency}</td></tr>
</table>
<p style="font-size:13px;line-height:1.6;color:#fbbf24;margin:18px 0">Verify that the payment has actually arrived in your receiving account before releasing escrow. Do not rely on screenshots or this email as proof of payment.</p>
<p style="margin:22px 0"><a href="${safeUrl}" style="display:inline-block;background:#6d5ce8;color:#fff;text-decoration:none;border-radius:8px;padding:12px 20px;font-weight:700">Open trade</a></p>
<p style="font-size:11px;color:#94a3b8;margin:0">This is an automated trade notification from Wayones. Do not reply with passwords, private keys or verification codes.</p>
</td></tr></table></td></tr></table></body></html>`;

    const response = await fetch(new URL('/functions/v1/send-email', parsedSupabaseUrl.origin), {
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
      headers: {
        'Content-Type': 'application/json',
        'X-Email-Function-Secret': secret,
      },
      body: JSON.stringify({ to: recipient, subject, html, text }),
    });

    const result = await response.json().catch(() => null) as { success?: boolean; messageId?: string } | null;
    if (!response.ok || result?.success !== true) {
      return { success: false, errorCode: `EMAIL_HTTP_${response.status}` };
    }

    return { success: true };
  } catch (error) {
    return {
      success: false,
      errorCode: error instanceof Error && error.name === 'TimeoutError'
        ? 'EMAIL_TIMEOUT'
        : 'EMAIL_DISPATCH_FAILED',
    };
  }
}
