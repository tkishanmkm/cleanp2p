import { POST as initiateKyc } from "@/app/api/kyc/initiate/route";

export const dynamic = "force-dynamic";

/**
 * Backward-compatible alias for the retired KYC initiation endpoint.
 * Keep the same fail-closed provider-disabled response as the canonical route.
 */
export async function POST() {
  return initiateKyc();
}
