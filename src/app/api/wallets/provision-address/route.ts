import { readBoundedJsonObject } from '@/lib/security/bounded-json';
import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { createServerClient } from '@supabase/ssr';
import { SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseAdminClient } from '@/lib/supabase/server';
import {
  getOrDeriveUserDepositAddresses,
  isDepositAddressProvisioningEnabled,
} from '@/lib/hd-derivation-engine';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';

/**
 * Initializes Supabase Admin Client bypassing RLS policies
 */
function getAdminSupabaseClient(): SupabaseClient {
  return getSupabaseAdminClient();
}

/**
 * Authenticates user from request session cookies or Authorization Bearer header
 */
async function authenticateRequest(req: NextRequest, adminClient: SupabaseClient) {
  // A supplied Authorization header is authoritative. Do not switch to
  // a cookie identity when an explicit Bearer token is invalid or malformed.
  const authHeader = req.headers.get('authorization');
  if (authHeader !== null) {
    const bearerMatch = /^Bearer\s+(.+)$/i.exec(authHeader);
    const token = bearerMatch?.[1]?.trim() || null;
    if (!token) return null;
    try {
      const { data, error } = await adminClient.auth.getUser(token);
      return !error && data?.user ? data.user : null;
    } catch {
      return null;
    }
  }

  // 2. Authenticate via @supabase/ssr request cookies
  try {
    const cookieStore = await cookies();
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || '';
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';

    if (supabaseUrl && anonKey) {
      const supabaseUserClient = createServerClient(supabaseUrl, anonKey, {
        cookies: {
          getAll() {
            return cookieStore.getAll();
          },
          setAll(cookiesToSet: Array<{ name: string; value: string; options?: any }>) {
            try {
              cookiesToSet.forEach(({ name, value, options }) =>
                cookieStore.set(name, value, options)
              );
            } catch {
              // Ignore in route handler context
            }
          },
        },
      });

      const { data: { user }, error } = await supabaseUserClient.auth.getUser();
      if (!error && user) {
        return user;
      }
    }
  } catch (cookieErr) {
    console.warn("Cookie session resolution warning:", cookieErr);
  }

  // 3. Fallback: Parse Supabase session access tokens from cookies
  try {
    const cookieStore = await cookies();
    const allCookies = cookieStore.getAll();
    for (const c of allCookies) {
      if (c.name.includes('auth-token') || c.name.startsWith('sb-')) {
        try {
          const parsed = JSON.parse(decodeURIComponent(c.value));
          const accessToken = parsed.access_token || parsed[0];
          if (accessToken && typeof accessToken === 'string') {
            const { data, error } = await adminClient.auth.getUser(accessToken);
            if (!error && data?.user) {
              return data.user;
            }
          }
        } catch {
          // ignore parsing error
        }
      }
    }
  } catch {
    // ignore
  }

  return null;
}

/**
 * Normalizes input chain/asset into canonical chain category:
 * - BNB / ETH / ERC20 / BEP20 / EVM -> "EVM"
 * - BTC -> "BTC"
 * - LTC -> "LTC"
 * - TRX / USDT-TRC20 / TRON -> "TRON"
 */
function normalizeChain(input: string): 'EVM' | 'BTC' | 'LTC' | 'TRON' | null {
  const norm = (input || '').toUpperCase().trim();
  if (['BTC', 'BITCOIN'].includes(norm)) return 'BTC';
  if (['LTC', 'LITECOIN'].includes(norm)) return 'LTC';
  if (['TRON', 'TRX', 'TRC20', 'USDT-TRC20', 'USDT_TRC20'].includes(norm)) return 'TRON';
  if (['EVM', 'ETH', 'ETHEREUM', 'ERC20', 'BEP20', 'BSC', 'BNB', 'BINANCE'].includes(norm)) return 'EVM';
  return null;
}

/**
 * Main Provisioning Handler
 */
async function handleProvisioning(req: NextRequest) {
  try {
    // 1. Initialize Supabase Admin Client
    const adminClient = getAdminSupabaseClient();

    // 2. Authenticate Request
    const user = await authenticateRequest(req, adminClient);
    if (!user || !user.id) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Please sign in to view and provision deposit addresses.' },
        { status: 401 }
      );
    }

    const rateLimited = await enforceApiRateLimit(req, {
      scope: 'wallet:provision_address',
      userId: user.id,
      maxRequests: 20,
      windowSeconds: 300,
    });
    if (rateLimited) return rateLimited;

    // 3. Parse input body / params
    let rawChain = '';
    let rawAsset = '';
    let rawNetwork = '';

    if (req.method === 'POST') {
      const boundedJsonBody = await readBoundedJsonObject(req, 16 * 1024);
    if (!boundedJsonBody.ok) {
      return NextResponse.json({ error: boundedJsonBody.error }, { status: boundedJsonBody.status });
    }
    const body = boundedJsonBody.data;
      rawChain = typeof body.chain === 'string' ? body.chain : '';
      rawAsset = typeof body.asset === 'string' ? body.asset : '';
      rawNetwork = typeof body.network === 'string' ? body.network : '';
    } else {
      const url = new URL(req.url);
      rawChain = url.searchParams.get('chain') || '';
      rawAsset = url.searchParams.get('asset') || '';
      rawNetwork = url.searchParams.get('network') || '';
    }

    const chainCategory = normalizeChain(rawChain || rawNetwork || rawAsset);
    if (!chainCategory) {
      return NextResponse.json(
        { success: false, error: 'A supported asset or network is required.' },
        { status: 400 }
      );
    }

    // Return the same explicit locked response as the canonical deposit-address
    // endpoint. The derivation engine retains its own gate as defense in depth.
    if (!isDepositAddressProvisioningEnabled()) {
      return NextResponse.json(
        { success: false, error: 'Deposit address provisioning is not enabled.' },
        { status: 423, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    // Never return a legacy active address directly. Always run the canonical
    // xpub-guarded derivation and atomic ownership/index verification path.
    // This prevents orphaned or stale rows from bypassing custody derivation.
    const provisionResult = await getOrDeriveUserDepositAddresses(user.id);
    let targetAddress = provisionResult.addresses.ETH;
    if (chainCategory === 'BTC') targetAddress = provisionResult.addresses.BTC;
    if (chainCategory === 'LTC') targetAddress = provisionResult.addresses.LTC;
    if (chainCategory === 'TRON') targetAddress = provisionResult.addresses.USDT_TRC20;

    return NextResponse.json({
      success: true,
      address: targetAddress,
      chain: chainCategory,
      network: chainCategory,
      asset: rawAsset || chainCategory,
    }, { status: 200 });

  } catch (err: unknown) {
    if (err instanceof Error && err.message === 'DEPOSIT_ADDRESS_PROVISIONING_DISABLED') {
      return NextResponse.json(
        { success: false, error: 'Deposit address provisioning is not enabled.' },
        { status: 423, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    console.error("Error in /api/wallets/provision-address route:", err);
    return NextResponse.json(
      {
        success: false,
        error: 'Failed to provision deposit address. Please try again.',
      },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}

export async function POST(req: NextRequest) {
  return handleProvisioning(req);
}

export async function GET(req: NextRequest) {
  return handleProvisioning(req);
}
