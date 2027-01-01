import { NextRequest, NextResponse } from 'next/server';
import { POST as handleDiditWebhook } from '@/app/api/webhooks/didit/route';

export const dynamic = 'force-dynamic';

/**
 * Compatibility route for the opaque path segment used by the existing
 * Didit destination URL: /{webhookPathToken}/webhook/didit.
 *
 * The path is routing compatibility only, not authentication. The canonical
 * handler still verifies timestamp freshness, HMAC signatures and registered
 * session ownership before accepting any event.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ webhookPathToken: string }> },
) {
  const { webhookPathToken } = await params;
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(webhookPathToken)) {
    return new NextResponse('Webhook path not found', { status: 404 });
  }

  return handleDiditWebhook(req);
}
