import { readBoundedJsonObject } from '@/lib/security/bounded-json';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';
import { createClient } from '@/utils/supabase/server';
import { NextResponse, type NextRequest } from 'next/server';

const RESERVED_USERNAMES = new Set(['admin', 'support', 'help', 'system', 'official', 'security', 'p2p', 'wayones', 'moderator']);

export async function PATCH(request: NextRequest) {
  const supabase = await createClient();

  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const rateLimited = await enforceApiRateLimit(request, {
    scope: 'user:update_username',
    userId: user.id,
    maxRequests: 10,
    windowSeconds: 300,
  });
  if (rateLimited) return rateLimited;

  const boundedJsonBody = await readBoundedJsonObject(request, 16 * 1024);
    if (!boundedJsonBody.ok) {
      return NextResponse.json({ error: boundedJsonBody.error }, { status: boundedJsonBody.status });
    }
    const body = boundedJsonBody.data;
  const rawUsername = body.newUsername;

  if (!rawUsername || typeof rawUsername !== 'string') {
    return NextResponse.json({ error: 'New username is required' }, { status: 400 });
  }

  const normalized = rawUsername.trim().toLowerCase();
  const usernameRegex = /^[a-z0-9._]{5,25}$/;

  if (!usernameRegex.test(normalized)) {
    return NextResponse.json({
      error: 'Username must be 5 to 25 characters and contain only lowercase letters, numbers, points (.), and underscores (_).'
    }, { status: 400 });
  }

  const cleanUsername = normalized;
  if (RESERVED_USERNAMES.has(cleanUsername)) {
    return NextResponse.json({ error: 'This username is reserved by the system.' }, { status: 400 });
  }

  // Fetch current user profile to verify one-time change condition
  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('username, username_changed, username_changed_count, username_changes_remaining')
    .eq('id', user.id)
    .single();

  if (profileError && profileError.code !== 'PGRST116') {
    return NextResponse.json({ error: 'Failed to verify account status' }, { status: 500 });
  }

  const changeCount = typeof profile?.username_changed_count === 'number' ? profile.username_changed_count : (profile?.username_changed ? 1 : 0);
  const isLocked = Boolean(
    profile?.username_changed === true ||
    changeCount >= 1 ||
    (typeof profile?.username_changes_remaining === 'number' && profile.username_changes_remaining <= 0)
  );

  if (isLocked) {
    return NextResponse.json(
      { error: 'You have already used your one-time username modification. Your handle is permanently locked.' },
      { status: 400 }
    );
  }

  if (profile && cleanUsername.toLowerCase() === profile.username?.toLowerCase()) {
    return NextResponse.json(
      { error: 'Please enter a new username different from your current handle.' },
      { status: 400 }
    );
  }

  // Update profile with single change increment
  const { error: updateError } = await supabase
    .from('profiles')
    .update({
      username: cleanUsername,
      display_name: cleanUsername,
      username_changed: true,
      username_changed_count: 1,
      username_changes_remaining: 0,
      updated_at: new Date().toISOString(),
    })
    .eq('id', user.id);

  if (updateError) {
    if (updateError.code === '23505' || updateError.message?.toLowerCase().includes('unique') || updateError.message?.toLowerCase().includes('duplicate')) {
      return NextResponse.json(
        { error: `The username @${cleanUsername} is already taken. Please choose another.` },
        { status: 400 }
      );
    }
    return NextResponse.json({ error: 'Failed to update username' }, { status: 400 });
  }

  // Update user metadata to strictly mirror username
  try {
    await supabase.auth.updateUser({
      data: {
        username: cleanUsername,
        display_name: cleanUsername,
      }
    });
  } catch (metaErr) {
    console.warn('Could not update auth user_metadata:', metaErr);
  }

  return NextResponse.json({
    success: true,
    username: cleanUsername,
    message: `Username successfully updated to @${cleanUsername}`,
  });
}
