import { NextRequest, NextResponse } from 'next/server';
import { createClient, getSupabaseAdminClient } from '@/lib/supabase/server';
import { safeErrorLabel } from '@/lib/security/safe-log';

export const dynamic = 'force-dynamic';

function mapStatusToDbValues(statusInput: string): string[] {
  const norm = statusInput.trim().toUpperCase();
  switch (norm) {
    case 'PENDING':
    case 'PROCESSING':
    case 'QUEUED':
      return ['pending', 'PENDING', 'processing', 'PROCESSING', 'queued', 'QUEUED'];
    case 'CONFIRMED':
    case 'COMPLETED':
      return ['confirmed', 'CONFIRMED', 'completed', 'COMPLETED', 'processed', 'PROCESSED'];
    case 'FAILED':
    case 'REJECTED':
    case 'CANCELLED':
      return ['failed', 'FAILED', 'rejected', 'REJECTED', 'cancelled', 'CANCELLED'];
    default:
      return [statusInput.toLowerCase(), statusInput.toUpperCase()];
  }
}

export async function GET(req: NextRequest) {
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const rawPage = parseInt(searchParams.get('page') || '1', 10);
    const rawLimit = parseInt(searchParams.get('limit') || '20', 10);

    const page = Math.max(1, isNaN(rawPage) ? 1 : rawPage);
    const limit = Math.min(100, Math.max(1, isNaN(rawLimit) ? 20 : rawLimit));
    const offset = (page - 1) * limit;

    const statusParam = searchParams.get('status');
    const assetParam = searchParams.get('asset');

    const admin = getSupabaseAdminClient();

    let query = admin
      .from('withdrawals')
      .select('id, user_id, asset_symbol, asset_code, amount, network_fee, destination_address, tx_hash, txid, status, created_at, updated_at', { count: 'exact' })
      .eq('user_id', user.id);

    if (statusParam) {
      const allowedStatuses = mapStatusToDbValues(statusParam);
      query = query.in('status', allowedStatuses);
    }

    if (assetParam) {
      const assetClean = assetParam.trim();
      if (!/^[A-Za-z0-9_-]{1,24}$/.test(assetClean)) {
        return NextResponse.json({ error: 'Invalid asset filter.' }, { status: 400 });
      }
      query = query.or(`asset_symbol.ilike.${assetClean},asset_code.ilike.${assetClean}`);
    }

    const { data, count, error } = await query
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (error) {
      console.error('Withdrawal history read failed safely.', { errorCode: safeErrorLabel(error) });
      return NextResponse.json({ error: 'Failed to fetch withdrawal history.' }, { status: 500 });
    }

    const totalCount = count ?? 0;
    const totalPages = Math.ceil(totalCount / limit);

    const formattedData = (data || []).map((withdrawal: any) => {
      const amountStr = withdrawal.amount != null ? String(withdrawal.amount) : '0';
      const gasFeeStr = withdrawal.network_fee != null ? String(withdrawal.network_fee) : (withdrawal.gas_fee != null ? String(withdrawal.gas_fee) : '0');

      return {
        id: withdrawal.id,
        user_id: withdrawal.user_id,
        asset_symbol: (withdrawal.asset_symbol || withdrawal.asset_code || 'USDT').toUpperCase(),
        amount: amountStr,
        gas_fee: gasFeeStr,
        to_address: withdrawal.destination_address || withdrawal.to_address || '',
        tx_hash: withdrawal.tx_hash || withdrawal.txid || 'processing',
        status: (withdrawal.status || 'pending').toLowerCase(),
        raw_status: withdrawal.status || 'pending',
        created_at: withdrawal.created_at || new Date().toISOString(),
        updated_at: withdrawal.updated_at || null,
      };
    });

    return NextResponse.json({
      data: formattedData,
      page,
      limit,
      total_count: totalCount,
      total_pages: totalPages,
    });
  } catch (err: any) {
    console.error('Withdrawal history request failed safely.', { errorCode: safeErrorLabel(err) });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
