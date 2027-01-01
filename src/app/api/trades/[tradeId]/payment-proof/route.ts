import { NextRequest, NextResponse } from 'next/server';
import { createClient, getSupabaseAdminClient } from '@/utils/supabase/server';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';
import { readBoundedJsonObject } from '@/lib/security/bounded-json';
import {
  analyzeP2PMessageFraudSignals,
  normalizeAndHashPaymentReference,
} from '@/lib/p2p-safety/p2p-policy';

export const dynamic = 'force-dynamic';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256_RE = /^[0-9a-f]{64}$/i;

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ tradeId: string }> },
) {
  try {
    const { tradeId } = await params;
    if (!tradeId || !UUID_RE.test(tradeId.trim())) {
      return NextResponse.json({ error: 'Valid trade UUID required.' }, { status: 400 });
    }

    const supabase = await createClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const rateLimited = await enforceApiRateLimit(req, {
      scope: 'p2p:payment_proof',
      userId: user.id,
      maxRequests: 20,
      windowSeconds: 300,
    });
    if (rateLimited) return rateLimited;

    const bounded = await readBoundedJsonObject(req, 16 * 1024);
    if (!bounded.ok) {
      return NextResponse.json({ error: bounded.error }, { status: bounded.status });
    }
    const body = bounded.data;

    const referenceNumber = typeof body.referenceNumber === 'string' ? body.referenceNumber.trim() : '';
    const claimedPayerName = typeof body.claimedPayerName === 'string' ? body.claimedPayerName.trim() : '';
    const noteText = typeof body.note === 'string' ? body.note.trim() : '';
    const fileSha256 = typeof body.proofFileSha256 === 'string' && SHA256_RE.test(body.proofFileSha256.trim())
      ? body.proofFileSha256.trim().toLowerCase()
      : null;

    if (!referenceNumber && !fileSha256 && !claimedPayerName) {
      return NextResponse.json(
        { error: 'Provide a UTR/reference number, claimed payer name, or receipt SHA-256.' },
        { status: 400 },
      );
    }

    const admin = getSupabaseAdminClient();
    const { data: trade, error: tradeErr } = await admin
      .from('trades')
      .select('id, buyer_id, seller_id, status, escrow_status')
      .eq('id', tradeId.trim())
      .maybeSingle();

    if (tradeErr || !trade) {
      return NextResponse.json({ error: 'Trade not found.' }, { status: tradeErr ? 503 : 404 });
    }

    if (trade.buyer_id !== user.id && trade.seller_id !== user.id) {
      return NextResponse.json({ error: 'Only trade participants can record payment proof checks.' }, { status: 403 });
    }

    const { data: buyerProfile } = await admin
      .from('profiles')
      .select('full_name, legal_name')
      .eq('id', trade.buyer_id)
      .maybeSingle();

    const verifiedCounterpartyName = String(buyerProfile?.legal_name || buyerProfile?.full_name || '').trim();
    const normalizedUtrHash = referenceNumber.length >= 6
      ? normalizeAndHashPaymentReference(referenceNumber)
      : null;

    const fraudSignals = analyzeP2PMessageFraudSignals(`${referenceNumber} ${claimedPayerName} ${noteText}`);

    const { data: claimResult, error: claimErr } = await admin.rpc('record_p2p_payment_proof_claim', {
      p_trade_id: trade.id,
      p_submitter_id: user.id,
      p_normalized_utr_hash: normalizedUtrHash,
      p_proof_file_sha256: fileSha256,
      p_claimed_payer_name: claimedPayerName || null,
      p_verified_counterparty_name: verifiedCounterpartyName || null,
    });

    if (claimErr) {
      console.error('[POST /api/trades/[tradeId]/payment-proof] RPC error:', claimErr.code || 'UNKNOWN');
      return NextResponse.json({ error: 'Unable to record payment verification evidence.' }, { status: 503 });
    }

    const escalate = Boolean(claimResult?.escalate_manual_review) || fraudSignals.length > 0;

    return NextResponse.json({
      success: true,
      claim: claimResult,
      fraudSignals,
      manualReleaseWarning: 'Screenshots, UTR strings, and messages NEVER authorize escrow release. Always confirm settled funds directly inside your official banking app with matching verified sender name.',
      escalateManualReview: escalate,
    });
  } catch (err: any) {
    console.error('[POST /api/trades/[tradeId]/payment-proof] error:', { name: err?.name || 'Error' });
    return NextResponse.json({ error: 'Unable to verify payment proof.' }, { status: 500 });
  }
}
