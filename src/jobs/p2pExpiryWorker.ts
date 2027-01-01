import { safeErrorLabel } from '@/lib/security/safe-log';
import { getSupabaseAdminClient } from '../lib/supabase/admin';
import { resolveWorkerFeatureFlags } from './worker-config';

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
  // Trade expiry can return escrow balances, so it is a funds-moving operation.
  // Enforce the same source-controlled production signer/screening release gate
  // and the separate operational approval before obtaining a privileged client.
  if (!resolveWorkerFeatureFlags(process.env).p2pExpiry) {
    return { success: false, error: 'P2P_EXPIRY_NOT_APPROVED' };
  }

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


