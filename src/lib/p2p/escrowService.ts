import { getSupabaseAdminClient } from '@/lib/supabase/admin';
import { isProductionFundsMovementReleased } from '@/lib/security/production-funds-readiness';

export class P2PEscrowService {
  /**
   * Lock seller funds into trade escrow atomically.
   * This does not sign or broadcast an on-chain transaction.
   */
  static async lockTradeEscrow(tradeId: string, sellerId: string, amountUnits: number) {
    if (!isProductionFundsMovementReleased()) {
      throw new Error('PRODUCTION_P2P_SETTLEMENT_DISABLED: production escrow reservations are not released.');
    }
    const supabase = getSupabaseAdminClient();
    const { error } = await supabase.rpc('lock_p2p_escrow', {
      p_trade_id: tradeId,
      p_seller_id: sellerId,
      p_amount: amountUnits,
    });

    if (error) {
      throw new Error(`Escrow lock failed: ${error.message}`);
    }

    return { success: true };
  }

  /**
   * Direct P2P hot-wallet sends bypass durable payout intent and lease fencing.
   * Escrow release must be implemented through the separately audited settlement
   * worker and is deliberately unavailable through this legacy helper.
   */
  static async releaseTradeEscrow(_tradeId: string, _sellerUserId: string) {
    throw new Error('DIRECT_P2P_HOT_WALLET_RELEASE_DISABLED: use an audited escrow settlement worker.');
  }
}
