import { NextRequest, NextResponse } from 'next/server';
import { createClient, getSupabaseAdminClient } from '@/lib/supabase/server';
import { safeErrorLabel } from '@/lib/security/safe-log';

export const dynamic = 'force-dynamic';

function mapStatusToDbValues(statusInput: string): string[] {
  const norm = statusInput.trim().toUpperCase();
  switch (norm) {
    case 'PENDING':
    case 'PROCESSING':
      return ['pending', 'PENDING', 'processing', 'PROCESSING'];
    case 'CONFIRMED':
    case 'COMPLETED':
      return ['confirmed', 'CONFIRMED', 'completed', 'COMPLETED'];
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
      .from('transfers')
      .select('*', { count: 'exact' })
      .or(`sender_id.eq.${user.id},recipient_id.eq.${user.id}`);

    if (statusParam) {
      const allowedStatuses = mapStatusToDbValues(statusParam);
      query = query.in('status', allowedStatuses);
    }

    if (assetParam) {
      const assetClean = assetParam.trim();
      if (!/^[A-Za-z0-9_-]{1,24}$/.test(assetClean)) {
        return NextResponse.json({ error: 'Invalid asset filter.' }, { status: 400 });
      }
      query = query.or(`crypto.ilike.${assetClean},asset_symbol.ilike.${assetClean}`);
    }

    const { data, count, error } = await query
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (error) {
      console.error('Transfer history read failed safely.', { errorCode: safeErrorLabel(error) });
      return NextResponse.json({ error: 'Failed to fetch transfer history.' }, { status: 500 });
    }

    const totalCount = count ?? 0;
    const totalPages = Math.ceil(totalCount / limit);

    // Resolve display names only from the approved public trader projection.
    const userIdsToFetch = new Set<string>();
    (data || []).forEach((t: any) => {
      if (t.sender_id) userIdsToFetch.add(t.sender_id);
      if (t.recipient_id) userIdsToFetch.add(t.recipient_id);
    });

    const profileMap: Record<string, string> = {};
    if (userIdsToFetch.size > 0) {
      try {
        const { data: profs, error: profileError } = await admin
          .from('public_profiles')
          .select('id, username')
          .in('id', Array.from(userIdsToFetch));

        if (profileError) {
          console.error('Public trader-name lookup failed for transfer history:', profileError.code || 'UNKNOWN');
        } else if (profs) {
          profs.forEach((p: any) => {
            if (p.id && p.username) {
              profileMap[p.id] = p.username;
            }
          });
        }
      } catch (profErr) {
        console.warn('Transfer history profile lookup failed safely.', { errorCode: safeErrorLabel(profErr) });
      }
    }

    const formattedData = (data || []).map((transfer: any) => {
      const isSender = transfer.sender_id === user.id;
      const type: 'SENT' | 'RECEIVED' = isSender ? 'SENT' : 'RECEIVED';
      const amountStr = transfer.amount != null ? String(transfer.amount) : '0';
      const feeVal = transfer.fee != null ? transfer.fee : (transfer.fee_amount != null ? transfer.fee_amount : (Number(transfer.amount || 0) * 0.015));
      const feeStr = String(feeVal);
      const assetSymbol = (transfer.crypto || transfer.asset_symbol || transfer.coin || 'USDT').toUpperCase();

      // Strictly resolve usernames from profiles table map
      const senderUsername = profileMap[transfer.sender_id] || transfer.sender_username || (isSender ? 'You' : 'Trader');
      const recipientUsername = profileMap[transfer.recipient_id] || transfer.recipient_username || (!isSender ? 'You' : 'Trader');

      return {
        id: transfer.id,
        public_id: transfer.public_id || transfer.transfer_id || transfer.id,
        transferId: transfer.public_id || transfer.transfer_id || transfer.id,
        type,
        sender_id: transfer.sender_id,
        recipient_id: transfer.recipient_id,
        sender_username: senderUsername,
        recipient_username: recipientUsername,
        amount: amountStr,
        fee_amount: feeStr,
        fee: Number(feeVal),
        crypto: assetSymbol,
        asset_symbol: assetSymbol,
        status: (transfer.status || 'completed').toLowerCase(),
        created_at: transfer.created_at || new Date().toISOString(),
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
    console.error('Transfer history request failed safely.', { errorCode: safeErrorLabel(err) });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
