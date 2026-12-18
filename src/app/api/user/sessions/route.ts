import { readBoundedRequestBody } from '@/lib/security/read-bounded-request-body';
﻿import { NextRequest, NextResponse } from 'next/server';
import { createBearerClient } from '@/utils/supabase/server';

export const dynamic = 'force-dynamic';

const SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function getAuthenticatedClient(req: NextRequest) {
  const authorization = req.headers.get('authorization');
  const match = authorization ? /^Bearer\s+(.+)$/i.exec(authorization) : null;
  const token = match?.[1]?.trim();
  if (!token || token.length > 8192) return null;

  const client = createBearerClient(token);
  const { data, error } = await client.auth.getUser(token);
  if (error || !data.user) return null;
  return client;
}

export async function POST(req: NextRequest) {
  try {
    const client = await getAuthenticatedClient(req);
    if (!client) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    let rawBody: string | null;
    try {
      rawBody = await readBoundedRequestBody(req, 2 * 1024);
    } catch {
      return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 });
    }
    if (rawBody === null) {
      return NextResponse.json({ error: 'Request body is too large.' }, { status: 413 });
    }
    let parsedBody: unknown;
    try { parsedBody = rawBody ? JSON.parse(rawBody) : null; }
    catch { return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 }); }
    if (!parsedBody || typeof parsedBody !== 'object' || Array.isArray(parsedBody)) {
      return NextResponse.json({ error: 'A JSON object is required.' }, { status: 400 });
    }
    const body = parsedBody as Record<string, unknown>;

    if (body.action === 'enforce') {
      const { data, error } = await client.rpc('enforce_and_list_device_sessions');
      if (error || !data || !Array.isArray(data.sessions)) {
        console.error('Device session enforcement failed:', error?.message || 'Invalid session list response');
        return NextResponse.json({ error: 'Device sessions are temporarily unavailable.' }, { status: 503 });
      }
      const sessions = data.sessions.slice(0, 3).map((session: Record<string, unknown>) => ({
        id: session.id,
        user_agent: session.user_agent,
        created_at: session.created_at,
        updated_at: session.updated_at,
        refreshed_at: session.refreshed_at,
        is_current: session.is_current,
      }));
      return NextResponse.json({
        sessions,
        activeCount: Math.min(3, Number(data.active_count) || sessions.length),
        limit: 3,
        revokedCount: Number(data.revoked_count) || 0,
      }, { headers: { 'Cache-Control': 'no-store' } });
    }

    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
    if (!SESSION_ID_PATTERN.test(sessionId)) {
      return NextResponse.json({ error: 'A valid device session is required.' }, { status: 400 });
    }

    const { data, error } = await client.rpc('revoke_device_session', { p_session_id: sessionId });
    if (error) {
      console.error('Device session revocation failed:', error.message);
      return NextResponse.json({ error: 'The selected device session could not be revoked.' }, { status: 409 });
    }
    if (data?.revoked !== true) {
      return NextResponse.json({ error: 'The selected device session is no longer active.' }, { status: 404 });
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Device session operation failed:', error);
    return NextResponse.json({ error: 'The device session request could not be completed.' }, { status: 500 });
  }
}
