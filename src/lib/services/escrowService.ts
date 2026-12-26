import { createClient, getSupabaseAdminClient } from '@/lib/supabase/server';
import { assertPlatformControlAllowed } from '@/lib/platform-guard';
import { isProductionFundsMovementReleased } from '@/lib/security/production-funds-readiness';
import { safeErrorLabel } from '@/lib/security/safe-log';

export interface CreateTradeWithEscrowParams {
  adId: string;
  cryptoAmount: number;
  fiatAmount: number;
  fiatCurrency: string;
  price: number;
  paymentMethod: string;
  tradeRef?: string;
  idempotencyKey?: string;
}

/**
 * Canonical Atomic Escrow Lock and Trade Creation Service Handler
 * Delegates exclusively to the database RPC public.initiate_trade_with_escrow.
 * Fails closed without fallbacks or direct wallet mutations.
 */
export async function createTradeWithEscrow({
  adId,
  cryptoAmount,
  fiatAmount,
  fiatCurrency,
  price,
  paymentMethod,
  tradeRef,
  idempotencyKey,
}: CreateTradeWithEscrowParams) {
  if (!isProductionFundsMovementReleased()) {
    throw new Error('PRODUCTION_P2P_SETTLEMENT_DISABLED: escrow reservation is not released.');
  }

  // Bind the service-role database operation to the real signed-in user.
  // Never accept a caller ID from helper arguments or a request payload.
  const sessionClient = await createClient();
  const { data: { user }, error: authError } = await sessionClient.auth.getUser();
  if (authError || !user) {
    throw new Error('Authentication required to initiate trade with escrow.');
  }

  // Authoritative server-side platform guard: check if trading is allowed
  await assertPlatformControlAllowed('trade', { userId: user.id });

  const supabase = getSupabaseAdminClient();

  const resolvedIdempotencyKey = idempotencyKey?.trim();
  if (!resolvedIdempotencyKey) {
    throw new Error('Idempotency key is required to initiate trade with escrow.');
  }

  const { data, error } = await supabase.rpc('initiate_trade_with_escrow', {
    p_ad_id: String(adId),
    p_crypto_amount: Number(cryptoAmount),
    p_fiat_amount: Number(fiatAmount),
    p_fiat_currency: String(fiatCurrency),
    p_price: Number(price),
    p_payment_method: String(paymentMethod),
    p_trade_ref: tradeRef ?? null,
    p_idempotency_key: resolvedIdempotencyKey,
    p_caller_id: user.id,
  });

  if (error) {
    console.error('[EscrowService] initiate_trade_with_escrow RPC failed.', { errorCode: safeErrorLabel(error) });
    throw new Error('Failed to initiate trade with escrow.');
  }

  if (!data || data.success === false) {
    throw new Error('Failed to initiate trade with escrow.');
  }

  return data;
}
