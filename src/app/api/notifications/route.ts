import { readBoundedJsonObject } from '@/lib/security/bounded-json';
import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';

// Fetch user notifications
export async function GET() {
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { data: notifications, error } = await supabase
      .from('notifications')
      .select('*')
      .eq('user_id', user.id)
      .gte('created_at', new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString())
      .order('created_at', { ascending: false })
      .limit(50);

    if (error) throw error;

    return NextResponse.json({ notifications: notifications || [] });
  } catch (error: unknown) {
    console.error('GET /api/notifications error:', error);
    return NextResponse.json({ error: 'Unable to load notifications.' }, { status: 500 });
  }
}

// Mark notifications as read
export async function PATCH(req: Request) {
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    let body: unknown;
    try {
      const boundedJsonBody = await readBoundedJsonObject(req, 16 * 1024);
    if (!boundedJsonBody.ok) {
      return NextResponse.json({ error: boundedJsonBody.error }, { status: boundedJsonBody.status });
    }
    body = boundedJsonBody.data;
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Request body must be a JSON object.' }, { status: 400 });
    }
    const { notificationIds } = body as { notificationIds?: unknown };

    if (notificationIds === undefined || (Array.isArray(notificationIds) && notificationIds.length === 0)) {
      // Mark all read if none specified
      const { error } = await supabase
        .from('notifications')
        .update({ is_read: true, read: true })
        .eq('user_id', user.id)
        .eq('is_read', false);

      if (error) throw error;
      return NextResponse.json({ success: true });
    }

    if (!Array.isArray(notificationIds) || notificationIds.length > 100) {
      return NextResponse.json({ error: 'notificationIds must be an array of at most 100 IDs.' }, { status: 400 });
    }

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const validIds = notificationIds.filter((id): id is string => typeof id === 'string' && uuidRegex.test(id.trim())).map((id) => id.trim());
    if (validIds.length !== notificationIds.length) {
      return NextResponse.json({ error: 'All notificationIds must be valid UUIDs.' }, { status: 400 });
    }

    const { error } = await supabase
      .from('notifications')
      .update({ is_read: true, read: true })
      .eq('user_id', user.id)
      .in('id', validIds);

    if (error) throw error;

    return NextResponse.json({ success: true });
  } catch (error: unknown) {
    console.error('PATCH /api/notifications error:', error);
    return NextResponse.json({ error: 'Unable to update notifications.' }, { status: 500 });
  }
}
