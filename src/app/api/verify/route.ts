import { NextRequest } from 'next/server';
import { POST as initiateKyc } from '@/app/api/kyc/initiate/route';

export const dynamic = 'force-dynamic';

/** Legacy alias; all sessions use the canonical Didit V3 route. */
export async function POST(req: NextRequest) {
  return initiateKyc(req);
}
