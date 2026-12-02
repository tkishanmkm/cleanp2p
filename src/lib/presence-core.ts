export type PresenceStatus = {
  isOnline: boolean;
  label: string;
};

const PUBLIC_PRESENCE_CACHE_MS = 25_000;
const publicPresenceCache = new Map<string, { online: boolean; checkedAt: number }>();
const publicPresenceRequests = new Map<string, Promise<boolean | null>>();

/**
 * Resolve a unified heartbeat timestamp from a profile-like object.
 * updated_at is deliberately excluded: unrelated profile edits must never
 * make an inactive account appear online.
 */
export function resolveUserLastSeen(userOrTimestamp: unknown): string | Date | null {
  if (!userOrTimestamp) return null;
  if (typeof userOrTimestamp === 'string' || userOrTimestamp instanceof Date) return userOrTimestamp;
  if (typeof userOrTimestamp !== 'object') return null;

  const record = userOrTimestamp as Record<string, unknown>;
  const value = record.last_seen_at ?? record.last_seen ?? record.seller_last_seen ?? record.last_active ?? record.lastActive ?? null;
  return typeof value === 'string' || value instanceof Date ? value : null;
}

/**
 * A fresh timestamp is authoritative. If privacy-safe public profile data has
 * no timestamp, use its strict boolean, which the database expires on a TTL.
 */
export function getPresenceStatus(userOrTimestamp: unknown): PresenceStatus {
  const resolved = resolveUserLastSeen(userOrTimestamp);
  const isRecord = Boolean(userOrTimestamp && typeof userOrTimestamp === 'object' && !(userOrTimestamp instanceof Date));
  const record = isRecord ? userOrTimestamp as Record<string, unknown> : null;
  const explicitlyOffline = record?.is_online === false;

  if (!resolved) {
    const online = record?.is_online === true;
    return { isOnline: online, label: online ? 'Online' : 'Offline' };
  }

  const lastSeenDate = resolved instanceof Date ? resolved : new Date(resolved);
  const timestamp = lastSeenDate.getTime();
  if (!Number.isFinite(timestamp)) return { isOnline: false, label: 'Offline' };

  const rawDifference = Math.floor((Date.now() - timestamp) / 1000);
  if (rawDifference < 0) return { isOnline: false, label: 'Offline' };
  const diffInSeconds = Math.max(0, rawDifference);

  if (diffInSeconds < 120 && !explicitlyOffline) {
    return { isOnline: true, label: 'Online' };
  }
  if (diffInSeconds < 60) return { isOnline: false, label: 'Offline' };

  if (diffInSeconds < 3600) {
    const minutes = Math.max(1, Math.floor(diffInSeconds / 60));
    return { isOnline: false, label: 'Last seen ' + minutes + 'm ago' };
  }
  if (diffInSeconds < 86400) {
    const hours = Math.floor(diffInSeconds / 3600);
    return { isOnline: false, label: 'Last seen ' + hours + 'h ago' };
  }

  const days = Math.floor(diffInSeconds / 86400);
  return { isOnline: false, label: 'Last seen ' + days + 'd ago' };
}
