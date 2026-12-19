import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  computeCanonicalSigningIntentDigest,
  verifySigningIntentPolicy,
  type SigningIntentContract,
} from '@/lib/custody/non-exportable-signer';
import {
  deriveEd25519PublicKeyHex,
  issueServerVerifiedPolicyAuthorization,
  type SignedPolicyAuthorization,
} from '@/lib/custody/policy-authorization-attestor';

const MAX_ATTESTOR_BODY_BYTES = 128 * 1024;
const MAX_TIMESTAMP_DRIFT_SECONDS = 60;

export interface PolicyAttestorHttpRequest {
  method: string;
  path?: string;
  headers: Readonly<Record<string, string | undefined>>;
  rawBody: string;
}

export interface PolicyAttestorHttpResponse {
  status: number;
  body: Record<string, unknown>;
}

export interface PolicyAttestorServerOptions {
  callerHmacSecret: string;
  signerGatewayHmacSecret?: string;
  attestorKeyId: string;
  attestorPrivateKeyHex: string;
  supabaseClientFactory: () => SupabaseClient;
  ttlSeconds?: number;
  nowMs?: () => number;
  env?: Readonly<Record<string, string | undefined>>;
}

function headerValue(headers: Readonly<Record<string, string | undefined>>, target: string): string {
  const lower = target.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower && typeof v === 'string') {
      return v.trim();
    }
  }
  return '';
}

function safeHexHmacEquals(expectedHex: string, providedHex: string): boolean {
  if (!/^[0-9a-fA-F]{64}$/.test(expectedHex) || !/^[0-9a-fA-F]{64}$/.test(providedHex)) {
    return false;
  }
  return timingSafeEqual(
    Buffer.from(expectedHex.toLowerCase(), 'hex'),
    Buffer.from(providedHex.toLowerCase(), 'hex'),
  );
}

/**
 * Isolated Custody Policy Attestor Service.
 *
 * Holds its own caller-authentication HMAC key and Ed25519 attestation signing seed
 * independently from both the WAYONES web/worker runtime and the Custody Gateway HMAC secret.
 */
export class PolicyAttestorServerService {
  public readonly attestorPublicKeyHex: string;

  constructor(private readonly options: PolicyAttestorServerOptions) {
    const hmac = options.callerHmacSecret?.trim() || '';
    if (hmac.length < 32) {
      throw new Error('POLICY_ATTESTOR_HMAC_SECRET_TOO_WEAK');
    }
    const gwSecret = options.signerGatewayHmacSecret?.trim();
    if (gwSecret && gwSecret === hmac) {
      throw new Error('POLICY_ATTESTOR_SECRET_SEPARATION_REQUIRED');
    }
    if (!options.attestorKeyId?.trim()) {
      throw new Error('POLICY_ATTESTOR_KEY_ID_REQUIRED');
    }
    this.attestorPublicKeyHex = deriveEd25519PublicKeyHex(options.attestorPrivateKeyHex);
  }


  async handleHttpRequest(req: PolicyAttestorHttpRequest): Promise<PolicyAttestorHttpResponse> {
    const path = (req.path || '/v1/attest').split('?')[0];
    if (req.method.toUpperCase() === 'GET' && path === '/healthz') {
      return {
        status: 200,
        body: {
          ok: true,
          service: 'wayones-policy-attestor',
          attestorKeyId: this.options.attestorKeyId.trim(),
          attestorPublicKeyHex: this.attestorPublicKeyHex,
        },
      };
    }

    if (req.method.toUpperCase() !== 'POST' || (path !== '/v1/attest' && path !== '/')) {
      return { status: 405, body: { error: 'METHOD_OR_PATH_NOT_ALLOWED' } };
    }

    if (Buffer.byteLength(req.rawBody, 'utf8') > MAX_ATTESTOR_BODY_BYTES) {
      return { status: 413, body: { error: 'POLICY_ATTESTOR_PAYLOAD_TOO_LARGE' } };
    }

    const requestId = headerValue(req.headers, 'X-Wayones-Attestor-Request-Id');
    const timestampRaw = headerValue(req.headers, 'X-Wayones-Attestor-Timestamp');
    const providedSig = headerValue(req.headers, 'X-Wayones-Attestor-Signature');
    if (!requestId || !timestampRaw || !providedSig) {
      return { status: 401, body: { error: 'POLICY_ATTESTOR_AUTH_HEADERS_MISSING' } };
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {
      return { status: 401, body: { error: 'POLICY_ATTESTOR_REQUEST_ID_INVALID' } };
    }

    if (!/^[0-9]{10,12}$/.test(timestampRaw)) {
      return { status: 401, body: { error: 'POLICY_ATTESTOR_TIMESTAMP_INVALID' } };
    }
    const tsSec = Number(timestampRaw);
    const nowSec = Math.floor((this.options.nowMs?.() ?? Date.now()) / 1000);
    if (!Number.isSafeInteger(tsSec) || String(tsSec) !== timestampRaw || Math.abs(nowSec - tsSec) > MAX_TIMESTAMP_DRIFT_SECONDS) {
      return { status: 401, body: { error: 'POLICY_ATTESTOR_TIMESTAMP_OUT_OF_WINDOW' } };
    }

    let parsed: {
      requestId?: unknown;
      keyId?: unknown;
      intentDigest?: unknown;
      intent?: unknown;
      expectedTxHash?: unknown;
    };
    try {
      parsed = JSON.parse(req.rawBody) as typeof parsed;
    } catch {
      return { status: 400, body: { error: 'POLICY_ATTESTOR_INVALID_JSON' } };
    }

    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof parsed.requestId !== 'string' ||
      parsed.requestId !== requestId ||
      typeof parsed.keyId !== 'string' ||
      !parsed.keyId.trim() ||
      typeof parsed.intentDigest !== 'string' ||
      !/^[0-9a-f]{64}$/i.test(parsed.intentDigest) ||
      !parsed.intent ||
      typeof parsed.intent !== 'object'
    ) {
      return { status: 400, body: { error: 'POLICY_ATTESTOR_MALFORMED_REQUEST' } };
    }

    const expectedHmac = createHmac('sha256', this.options.callerHmacSecret.trim())
      .update(`${timestampRaw}.${requestId}.${parsed.intentDigest}.${req.rawBody}`)
      .digest('hex');
    if (!safeHexHmacEquals(expectedHmac, providedSig)) {
      return { status: 401, body: { error: 'POLICY_ATTESTOR_HMAC_INVALID' } };
    }

    // Durable, atomic replay claim. Never fall back to an in-process cache:
    // this claim remains effective across attestor restarts and multiple instances.
    let supabaseClient: SupabaseClient;
    try {
      supabaseClient = this.options.supabaseClientFactory();
      const { data: replayClaimed, error: replayClaimError } = await supabaseClient.rpc(
        'claim_custody_policy_attestor_request' as never,
        {
          p_request_id: requestId,
          p_key_id: parsed.keyId.trim(),
          p_intent_digest: parsed.intentDigest.toLowerCase(),
        } as never,
      );
      if (replayClaimError) {
        return { status: 503, body: { error: 'POLICY_ATTESTOR_REPLAY_STORE_UNAVAILABLE' } };
      }
      if (replayClaimed !== true) {
        return { status: 409, body: { error: 'POLICY_ATTESTOR_REPLAY_DETECTED' } };
      }
    } catch {
      return { status: 503, body: { error: 'POLICY_ATTESTOR_REPLAY_STORE_UNAVAILABLE' } };
    }

    const intent = parsed.intent as SigningIntentContract;
    let recomputedDigest: string;
    try {
      recomputedDigest = computeCanonicalSigningIntentDigest(intent);
    } catch {
      return { status: 422, body: { error: 'POLICY_ATTESTOR_INTENT_CANONICALIZATION_FAILED' } };
    }
    if (recomputedDigest.toLowerCase() !== parsed.intentDigest.trim().toLowerCase()) {
      return { status: 422, body: { error: 'POLICY_ATTESTOR_INTENT_DIGEST_MISMATCH' } };
    }

    const policyCheck = verifySigningIntentPolicy(intent, recomputedDigest);
    if (!policyCheck.valid) {
      return { status: 422, body: { error: policyCheck.reason || 'POLICY_ATTESTOR_INTENT_REJECTED' } };
    }

    try {
      const authorization: SignedPolicyAuthorization = await issueServerVerifiedPolicyAuthorization({
        supabaseClient,
        intent,
        intentDigest: recomputedDigest,
        keyId: parsed.keyId.trim(),
        attestorKeyId: this.options.attestorKeyId.trim(),
        attestorPrivateKeyHex: this.options.attestorPrivateKeyHex,
        expectedTxHash: typeof parsed.expectedTxHash === 'string' ? parsed.expectedTxHash : null,
        ttlSeconds: this.options.ttlSeconds,
      });
      return {
        status: 200,
        body: {
          requestId: randomUUID(),
          authorization,
        },
      };
    } catch (err: unknown) {
      const code = err instanceof Error ? err.message.split(':')[0] : 'POLICY_ATTESTOR_FAILED';
      const status =
        code.includes('NOT_FOUND') || code.includes('APPROVALS_INSUFFICIENT') || code.includes('MISMATCH')
          ? 403
          : code.includes('UNAVAILABLE')
            ? 503
            : 422;
      return { status, body: { error: code } };
    }
  }
}
