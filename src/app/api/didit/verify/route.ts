import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export async function POST() {
  return NextResponse.json(
    {
      error: 'KYC_PROVIDER_DISABLED',
      code: 'KYC_PROVIDER_DISABLED',
      message: 'Third-party KYC sessions are retired for WAYONES. The free self-hosted replacement is not yet certified, so no verification can be initiated and existing account restrictions remain in force.',
    },
    { status: 503, headers: { 'Cache-Control': 'no-store' } },
  );
}
