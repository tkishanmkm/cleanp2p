'use client';

import React, { useEffect } from 'react';
import { createClient } from '@/utils/supabase/client';

async function updateCurrentUserPresence(
  supabase: ReturnType<typeof createClient>,
  isOnline: boolean,
): Promise<void> {
  try {
    const { data: { session }, error: sessionError } = await supabase.auth.getSession();
    if (sessionError || !session?.user?.id) return;

    const { error } = await supabase.rpc('set_my_presence', { p_is_online: isOnline });
    if (error && process.env.NODE_ENV !== 'production') {
      console.warn('Presence update was not accepted:', error.code);
    }
  } catch {
    if (process.env.NODE_ENV !== 'production') console.warn('Presence update failed.');
  }
}

/** Optional heartbeat hook for feature areas that need a local presence lease. */
export function useUserPresence(userId?: string | null) {
  useEffect(() => {
    if (!userId) return;
    const supabase = createClient();
    let active = true;

    const heartbeat = () => {
      if (active) void updateCurrentUserPresence(supabase, true);
    };
    heartbeat();

    const interval = window.setInterval(heartbeat, 30_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') heartbeat();
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      active = false;
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
      // A tab unmount is not proof that every tab for the account is offline.
      // The database expiry job owns stale-session cleanup.
    };
  }, [userId]);
}

export default function UserPresenceProvider({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    const supabase = createClient();
    let isSyncing = false;
    let active = true;

    const syncPresence = async () => {
      if (!active || isSyncing || document.visibilityState === 'hidden') return;
      isSyncing = true;
      try {
        const { data: { session }, error } = await supabase.auth.getSession();
        if (error || !session?.user?.id || !active) return;
        const { error: presenceError } = await supabase.rpc('set_my_presence', { p_is_online: true });
        if (presenceError && process.env.NODE_ENV !== 'production') {
          console.warn('Presence update was not accepted:', presenceError.code);
        }
      } catch {
        if (process.env.NODE_ENV !== 'production') console.warn('Presence update failed.');
      } finally {
        isSyncing = false;
      }
    };

    void syncPresence();

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (['SIGNED_IN', 'INITIAL_SESSION', 'TOKEN_REFRESHED'].includes(event) && session?.user?.id) {
        window.setTimeout(() => void syncPresence(), 0);
      }
    });

    const interval = window.setInterval(() => void syncPresence(), 30_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void syncPresence();
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      active = false;
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
      subscription.unsubscribe();
      // Do not mark offline here; Strict Mode and parallel browser tabs may remount.
    };
  }, []);

  return <>{children}</>;
}
