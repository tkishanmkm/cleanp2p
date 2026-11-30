import { safeErrorLabel } from '@/lib/security/safe-log';
import { getSupabaseAdminClient } from '../lib/supabase/admin';

/**
 * Canonical P2P Trade Expiry Worker
 *
 * Invokes the canonical database RPC cancel_expired_p2p_trades().
 * No direct table mutations, ensuring strict double-entry ledger integrity.
 */
export async function processExpiredP2PTrades(): Promise<{
  success: boolean;
  data?: any;
  error?: string;
}> {
  const supabase = getSupabaseAdminClient();

  try {
    const { data, error } = await supabase.rpc('cancel_expired_p2p_trades');
    if (error) {
      console.error('[P2P Expiry Worker] cancel_expired_p2p_trades failed.', { errorCode: safeErrorLabel(error) });
      return { success: false, error: safeErrorLabel(error) };
    }
    return { success: true, data };
  } catch (err: any) {
    console.error('[P2P Expiry Worker] Execution exception.', { errorCode: safeErrorLabel(err) });
    return { success: false, error: safeErrorLabel(err) };
  }
}


