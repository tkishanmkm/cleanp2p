import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { createServerClient } from '@supabase/ssr';
import { createClient } from '@supabase/supabase-js';
export const dynamic = 'force-dynamic';

function getAuthClient() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const authKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY;
  if (!supabaseUrl || !authKey) return null;

  return createClient(supabaseUrl, authKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function resolveUserId(req: NextRequest): Promise<string | null> {
  // An explicit Authorization header is the sole credential source for this
  // request. Invalid/malformed Bearer credentials must not fall back to cookies.
  const authHeader = req.headers.get('authorization');
  if (authHeader !== null) {
    const authClient = getAuthClient();
    const bearerMatch = /^Bearer\s+(.+)$/i.exec(authHeader);
    const token = bearerMatch?.[1]?.trim() || null;
    if (!authClient || !token) return null;
    try {
      const { data, error } = await authClient.auth.getUser(token);
      return !error && data?.user?.id ? data.user.id : null;
    } catch {
      return null;
    }
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || '';
  if (supabaseUrl && supabaseAnonKey) {
    try {
      const cookieStore = await cookies();
      const ssrSupabase = createServerClient(supabaseUrl, supabaseAnonKey, {
        cookies: { getAll: () => cookieStore.getAll() },
      });
      const { data: { user }, error } = await ssrSupabase.auth.getUser();
      if (!error && user?.id) return user.id;
    } catch {}
  }

  // Do not accept user_id query parameters as an authentication substitute.
  return null;
}

import { getOrDeriveUserDepositAddresses } from '@/lib/hd-derivation-engine';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';

export async function GET(req: NextRequest): Promise<NextResponse> {
  try {
    const userId = await resolveUserId(req);
    if (!userId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const rateLimited = await enforceApiRateLimit(req, {
      scope: 'wallet:get_deposit_address',
      userId,
      maxRequests: 30,
      windowSeconds: 300,
    });
    if (rateLimited) return rateLimited;

    const result = await getOrDeriveUserDepositAddresses(userId);

    return NextResponse.json({
      success: true,
      wallet_index: result.walletIndex,
      addresses: {
        evm: result.addresses.ETH,
        tron: result.addresses.USDT_TRC20,
        btc: result.addresses.BTC,
        ltc: result.addresses.LTC,
        // Standard uppercase mappings for all frontend components
        BTC: result.addresses.BTC,
        ETH: result.addresses.ETH,
        LTC: result.addresses.LTC,
        USDT_ERC20: result.addresses.USDT_ERC20,
        USDT_BEP20: result.addresses.USDT_BEP20,
        USDT_TRC20: result.addresses.USDT_TRC20,
      },
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to retrieve deposit address' }, { status: 500 });
  }
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  return GET(req);
}
