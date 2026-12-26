import { NextRequest } from 'next/server';
import { POST as handleDiditWebhook } from '@/app/api/webhooks/didit/route';

export const dynamic = 'force-dynamic';

/** Backward-compatible Didit V3 webhook alias; the canonical handler verifies HMAC and session ownership. */
export async function POST(req: NextRequest) {
  return handleDiditWebhook(req);
}
