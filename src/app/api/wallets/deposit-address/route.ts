import { readBoundedJsonObject } from '@/lib/security/bounded-json';
import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { createServerClient } from '@supabase/ssr';
import { getSupabaseAdminClient } from '@/lib/supabase/server';
import {
  getOrDeriveUserDepositAddresses,
  isDepositAddressProvisioningEnabled,
} from '@/lib/hd-derivation-engine';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';

/**
 * Authenticate session via @supabase/ssr cookies or Authorization Bearer header
 */
async function getAuthenticatedUser(req: NextRequest) {
  // An explicit Authorization header is authoritative; invalid credentials
  // cannot fall back to a different cookie-authenticated account.
  const authHeader = req.headers.get('authorization');
  if (authHeader !== null) {
    const bearerMatch = /^Bearer\s+(.+)$/i.exec(authHeader);
    const token = bearerMatch?.[1]?.trim() || null;
    if (!token) return null;
    try {
      const admin = getSupabaseAdminClient();
      const { data, error } = await admin.auth.getUser(token);
      return !error && data?.user ? data.user : null;
    } catch {
      return null;
    }
  }

  // 2. Use @supabase/ssr with request cookies only when Authorization is absent
  try {
    const cookieStore = await cookies();
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || '';
    const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || '';

    if (supabaseUrl && supabaseAnonKey) {
      const supabaseServer = createServerClient(supabaseUrl, supabaseAnonKey, {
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

      const { data: { user }, error } = await supabaseServer.auth.getUser();
      if (!error && user) {
        return user;
      }
    }
  } catch (err) {
    console.warn("Deposit address cookie session auth check:", err);
  }

  // 3. Fallback: Parse Supabase session tokens stored in cookies
  try {
    const cookieStore = await cookies();
    const allCookies = cookieStore.getAll();
    for (const c of allCookies) {
      if (c.name.includes('auth-token') || c.name.startsWith('sb-')) {
        try {
          const parsed = JSON.parse(decodeURIComponent(c.value));
          const accessToken = parsed.access_token || parsed[0];
          if (accessToken && typeof accessToken === 'string') {
            const admin = getSupabaseAdminClient();
            const { data, error } = await admin.auth.getUser(accessToken);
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

async function handleDepositAddressRequest(req: NextRequest) {
  try {
    // 1. Authenticate user session
    const user = await getAuthenticatedUser(req);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const rateLimited = await enforceApiRateLimit(req, {
      scope: 'wallet:provision_address',
      userId: user.id,
      maxRequests: 30,
      windowSeconds: 300,
    });
    if (rateLimited) return rateLimited;

    // Provisioning creates ACTIVE wallet/address records; keep it independently
    // disabled until custody setup and production activation are explicitly approved.
    if (!isDepositAddressProvisioningEnabled()) {
      return NextResponse.json(
        { error: 'Deposit address provisioning is not enabled.' },
        { status: 423, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    // 2. Parse asset and network from query params or JSON body
    let assetParam = '';
    let networkParam = '';

    if (req.method === 'GET') {
      const url = new URL(req.url);
      assetParam = url.searchParams.get('asset') || url.searchParams.get('crypto') || url.searchParams.get('asset_code') || '';
      networkParam = url.searchParams.get('network') || url.searchParams.get('chain') || url.searchParams.get('network_code') || '';
    } else {
      const boundedJsonBody = await readBoundedJsonObject(req, 16 * 1024);
    if (!boundedJsonBody.ok) {
      return NextResponse.json({ error: boundedJsonBody.error }, { status: boundedJsonBody.status });
    }
    const body = boundedJsonBody.data;
      assetParam = [body.asset, body.crypto, body.asset_code].find((value): value is string => typeof value === 'string') || '';
      networkParam = [body.network, body.chain, body.network_code].find((value): value is string => typeof value === 'string') || '';
    }

    const asset = (assetParam || 'USDT').toUpperCase().trim();
    let network = (networkParam || (asset === 'ETH' ? 'ETH' : asset === 'BTC' ? 'BTC' : asset === 'LTC' ? 'LTC' : 'TRC20')).toUpperCase().trim();

    if (asset === 'ETH' && !network) network = 'ETH';
    if (asset === 'USDT' && (!network || network === 'USDT')) network = 'TRC20';

    const supportedRequest =
      (asset === 'BTC' && network === 'BTC') ||
      (asset === 'LTC' && network === 'LTC') ||
      (asset === 'ETH' && (network === 'ETH' || network === 'ERC20')) ||
      (asset === 'USDT' && ['ERC20', 'BEP20', 'TRC20'].includes(network)) ||
      (asset === 'TRX' && ['TRON', 'TRC20'].includes(network));

    if (!supportedRequest) {
      return NextResponse.json(
        { error: 'Unsupported asset and network combination.' },
        { status: 400 }
      );
    }

    // Always pass through canonical derivation and atomic provisioning.
    // Returning a legacy active row here would bypass the production xpub-only
    // guard and could serve an address that does not match the approved custody
    // derivation. The canonical path fails closed if any account xpub is invalid.
    const provisionResult = await getOrDeriveUserDepositAddresses(user.id);
    let derivedAddress = provisionResult.addresses.ETH;
    if (asset === 'BTC') derivedAddress = provisionResult.addresses.BTC;
    if (asset === 'LTC') derivedAddress = provisionResult.addresses.LTC;
    if (network === 'TRC20' || asset === 'TRX') derivedAddress = provisionResult.addresses.USDT_TRC20;

    return NextResponse.json({
      address: derivedAddress,
      network: network,
    }, { status: 200 });
  } catch (err: any) {
    console.error("Deposit address error:", err);
    return NextResponse.json(
      { error: 'An unexpected error occurred while generating deposit address.' },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  return handleDepositAddressRequest(req);
}

export async function POST(req: NextRequest) {
  return handleDepositAddressRequest(req);
}
