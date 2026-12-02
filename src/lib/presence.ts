'use client';

import { useEffect, useState } from 'react';
import { createClient } from '@/utils/supabase/client';
import { getPresenceStatus, resolveUserLastSeen, type PresenceStatus } from '@/lib/presence-core';
export { getPresenceStatus, resolveUserLastSeen } from '@/lib/presence-core';
export type { PresenceStatus } from '@/lib/presence-core';

const PUBLIC_PRESENCE_CACHE_MS = 25_000;
const publicPresenceCache = new Map<string, { online: boolean; checkedAt: number }>();
const publicPresenceRequests = new Map<string, Promise<boolean | null>>();

async function readPublicOnlineState(
  userId: string,
  supabase: ReturnType<typeof createClient>,
): Promise<boolean | null> {
  const now = Date.now();
  const cached = publicPresenceCache.get(userId);
  if (cached && now - cached.checkedAt < PUBLIC_PRESENCE_CACHE_MS) return cached.online;

  const pending = publicPresenceRequests.get(userId);
  if (pending) return pending;

  const request = (async (): Promise<boolean | null> => {
    try {
      const { data, error } = await supabase
        .from('public_profiles')
        .select('is_online')
        .eq('id', userId)
        .maybeSingle();

      if (error || !data || typeof data.is_online !== 'boolean') return null;
      publicPresenceCache.set(userId, { online: data.is_online, checkedAt: Date.now() });
      return data.is_online;
    } catch {
      return null;
    } finally {
      publicPresenceRequests.delete(userId);
    }
  })();

  publicPresenceRequests.set(userId, request);
  return request;
}

/**
 * Refresh timestamp-based presence locally. Public-profile cards use only the
 * privacy-safe is_online boolean and refresh it from public_profiles. Requests
 * are deduplicated for cards displaying the same trader.
 */
export function usePresenceStatus(userOrLastSeen: unknown, intervalMs = 30_000): PresenceStatus {
  const resolvedTimestamp = resolveUserLastSeen(userOrLastSeen);
  const record = userOrLastSeen && typeof userOrLastSeen === 'object' && !(userOrLastSeen instanceof Date)
    ? userOrLastSeen as Record<string, unknown>
    : null;
  const profileIdValue = record?.id ?? record?.user_id ?? record?.userId;
  const profileId = typeof profileIdValue === 'string' && profileIdValue.length > 0 ? profileIdValue : null;
  const fallbackOnline = record?.is_online === true;
  const refreshInterval = Math.max(30_000, Number.isFinite(intervalMs) ? intervalMs : 30_000);

  const [presence, setPresence] = useState<PresenceStatus>(() => getPresenceStatus({
    is_online: record?.is_online,
    last_seen: resolvedTimestamp,
  }));

  useEffect(() => {
    let active = true;
    const supabase = createClient();

    const refresh = async () => {
      const fallback = getPresenceStatus({ is_online: fallbackOnline, last_seen: resolvedTimestamp });
      if (resolvedTimestamp || !profileId) {
        if (active) setPresence(fallback);
        return;
      }

      const online = await readPublicOnlineState(profileId, supabase);
      if (!active) return;
      setPresence(online === null
        ? fallback
        : { isOnline: online, label: online ? 'Online' : 'Offline' });
    };

    void refresh();
    const timer = window.setInterval(() => void refresh(), refreshInterval);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [profileId, resolvedTimestamp, fallbackOnline, refreshInterval]);

  return presence;
}

// Relative join date formatter.
export function formatJoinedDate(createdAt: string | Date | null | undefined): string {
  if (!createdAt) return 'Joined recently';

  const created = new Date(createdAt);
  if (Number.isNaN(created.getTime())) return 'Joined recently';

  const diffInDays = Math.floor((Date.now() - created.getTime()) / (1000 * 3600 * 24));
  if (diffInDays < 1) return 'Joined today';
  if (diffInDays === 1) return 'Joined 1 day ago';
  if (diffInDays < 30) return 'Joined ' + diffInDays + ' days ago';

  const diffInMonths = Math.floor(diffInDays / 30);
  if (diffInMonths < 12) return 'Joined ' + diffInMonths + ' month' + (diffInMonths > 1 ? 's' : '') + ' ago';

  const diffInYears = Math.floor(diffInDays / 365);
  return 'Joined ' + diffInYears + ' year' + (diffInYears > 1 ? 's' : '') + ' ago';
}
