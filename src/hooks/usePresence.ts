'use client';

import { useEffect } from 'react';
import { createClient } from '@/lib/supabase/client';

/** Compatibility heartbeat hook. The root provider is the primary owner; do not
 * mark offline on pagehide or unmount because another browser tab may still be active.
 * The database 120-second lease expires abandoned sessions. */
export function usePresence(userId?: string) {
  useEffect(() => {
    if (!userId) return;
    const supabase = createClient();
    let active = true;
    let syncing = false;
    const sendHeartbeat = async () => {
      if (!active || syncing || document.visibilityState === 'hidden') return;
      syncing = true;
      try {
        const { data: { session }, error: sessionError } = await supabase.auth.getSession();
        if (sessionError || !session?.user?.id || !active) return;
        const { error } = await supabase.rpc('set_my_presence', { p_is_online: true });
        if (error && process.env.NODE_ENV !== 'production') console.warn('Presence update was not accepted:', error.code);
      } catch {
        if (process.env.NODE_ENV !== 'production') console.warn('Presence update failed.');
      } finally { syncing = false; }
    };
    void sendHeartbeat();
    const interval = window.setInterval(() => void sendHeartbeat(), 30_000);
    const onVisible = () => { if (document.visibilityState === 'visible') void sendHeartbeat(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { active = false; window.clearInterval(interval); document.removeEventListener('visibilitychange', onVisible); };
  }, [userId]);
}

export function isUserOnline(lastSeenTimestamp?: string | Date | null): boolean {
  if (!lastSeenTimestamp) return false;
  const timestamp = new Date(lastSeenTimestamp).getTime();
  const age = Date.now() - timestamp;
  return Number.isFinite(timestamp) && age >= 0 && age < 120_000;
}

export default usePresence;