/**
 * Reference Isolated Remote Custody Signer Gateway & Policy Co-Signer Verifier.
 *
 * Implements the exact server-side HTTP + HMAC-SHA256 + canonical-intent verification
 * boundary matching `RemoteKmsSignerAdapter` in `@/lib/custody/non-exportable-signer`.
 *
 * CRITICAL SECURITY NOTICE:
 *   This TypeScript service is an architectural gateway verifier and test harness
 *   boundary. In production, the inner `NonExportableSignerProvider` MUST run in an
 *   isolated external signing enclave (HSM / KMS / multi-host threshold MPC cluster)
 *   behind mutual TLS + HSM-resident HMAC verification, NOT inside the web/worker process.
 */

import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  CustodySignerOperationStore,
  NonExportableSignerProvider,
  SignedTransactionEnvelope,
  SigningIntentContract,
  verifyReconstructedSignedEnvelope,
  verifySigningIntentPolicy,
} from '@/lib/custody/non-exportable-signer';
import {
  type SignedPolicyAuthorization,
  verifySignedPolicyAuthorization,
} from '@/lib/custody/policy-authorization-attestor';

const MAX_GATEWAY_BODY_BYTES = 262_144;
const MAX_TIMESTAMP_DRIFT_SECONDS = 60;
const MAX_GATEWAY_REPLAY_RECORDS = 10_000;

export interface CustodySignerHttpRequest {
  method: string;
  headers: Readonly<Record<string, string | undefined>>;
  rawBody: string;
}

export interface CustodySignerHttpResponse {
  status: number;
  body: Record<string, unknown>;
}

export interface CustodySignerAuditEvent {
  eventId: string;
  timestampIso: string;
  requestId: string;
  idempotencyKey?: string;
  operationId: string;
  operationType: string;
  asset: string;
  networkCode: string;
  keyId: string;
  intentDigest: string;
  outcome: 'SIGNED' | 'REJECTED';
  reason?: string;
  txHash?: string;
}

export interface CustodySignerGatewayOptions {
  hmacSecret: string;
  allowedKeyIds: readonly string[];
  signer: NonExportableSignerProvider;
  maxTimestampDriftSeconds?: number;
  nowMs?: () => number;
  onAuditEvent?: (event: CustodySignerAuditEvent) => void;
  failInProductionIfNonProductionSigner?: boolean;
  env?: Readonly<Record<string, string | undefined>>;
  durableStore?: CustodySignerOperationStore;
  trustedAttestorPubkeys?: Readonly<Record<string, string>>;
}

function getHeaderCaseInsensitive(
  headers: Readonly<Record<string, string | undefined>>,
  name: string,
): string {
  const lowerTarget = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lowerTarget && typeof v === 'string') {
      return v.trim();
    }
  }
  return '';
}

function safeHexHmacEquals(expectedHex: string, providedHex: string): boolean {
  if (!/^[0-9a-fA-F]{64}$/.test(providedHex) || !/^[0-9a-fA-F]{64}$/.test(expectedHex)) {
    return false;
  }
  const a = Buffer.from(expectedHex.toLowerCase(), 'hex');
  const b = Buffer.from(providedHex.toLowerCase(), 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Isolated gateway request verifier + policy cosigner.
 * Reconstructs canonical signing intent, validates HMAC timestamp & replay nonces,
 * executes cryptographic threshold signing, and verifies returned signed transaction bytes.
 */
export class CustodySignerGatewayService {
  private readonly seenRequestIds = new Set<string>();
  private readonly seenOperations = new Set<string>();
  private readonly idempotencyRecords = new Map<
    string,
    { intentDigest: string; envelope: SignedTransactionEnvelope }
  >();
  private readonly auditLog: CustodySignerAuditEvent[] = [];

  constructor(private readonly options: CustodySignerGatewayOptions) {
    if (!options.hmacSecret || options.hmacSecret.trim().length < 32) {
      throw new Error('CUSTODY_GATEWAY_HMAC_SECRET_TOO_WEAK');
    }
    if (!options.allowedKeyIds.length) {
      throw new Error('CUSTODY_GATEWAY_ALLOWED_KEY_IDS_EMPTY');
    }
  }

  getAuditLog(): readonly CustodySignerAuditEvent[] {
    return [...this.auditLog];
  }

  private emitAudit(event: CustodySignerAuditEvent): void {
    if (this.auditLog.length >= 5_000) this.auditLog.shift();
    this.auditLog.push(event);
    this.options.onAuditEvent?.(event);
  }

  async handleSignRequest(req: CustodySignerHttpRequest): Promise<CustodySignerHttpResponse> {
    const env = this.options.env ?? process.env;
    const isNonProdPoc = this.options.signer.providerName.includes('NON_PRODUCTION');
    if (
      (this.options.failInProductionIfNonProductionSigner ?? true) &&
      env.NODE_ENV === 'production' &&
      isNonProdPoc
    ) {
      return {
        status: 503,
        body: { error: 'CUSTODY_SIGNER_POC_FORBIDDEN_IN_PRODUCTION' },
      };
    }
    if (env.NODE_ENV === 'production' && !this.options.durableStore) {
      return {
        status: 503,
        body: { error: 'CUSTODY_GATEWAY_DURABLE_STORE_REQUIRED' },
      };
    }

    // This class is a reference/test harness only: it has no durable replay store,
    // HTTP runtime, independent policy co-signer, or deployed HSM/MPC provider.
    // Never allow a configured production process to mistake it for the signer service.
    if (env.NODE_ENV === 'production') {
      return {
        status: 503,
        body: { error: 'CUSTODY_GATEWAY_REFERENCE_IMPLEMENTATION_NOT_FOR_PRODUCTION' },
      };
    }

    if (req.method.toUpperCase() !== 'POST') {
      return { status: 405, body: { error: 'CUSTODY_GATEWAY_METHOD_NOT_ALLOWED' } };
    }
    if (Buffer.byteLength(req.rawBody, 'utf8') > MAX_GATEWAY_BODY_BYTES) {
      return { status: 413, body: { error: 'CUSTODY_GATEWAY_PAYLOAD_TOO_LARGE' } };
    }

    const requestId = getHeaderCaseInsensitive(req.headers, 'X-Wayones-Signer-Request-Id');
    const timestampRaw = getHeaderCaseInsensitive(req.headers, 'X-Wayones-Signer-Timestamp');
    const signatureHex = getHeaderCaseInsensitive(req.headers, 'X-Wayones-Signer-Signature');
    const headerIdempKey = getHeaderCaseInsensitive(
      req.headers,
      'X-Wayones-Signer-Idempotency-Key',
    );

    if (!requestId || !timestampRaw || !signatureHex) {
      return { status: 401, body: { error: 'CUSTODY_GATEWAY_MISSING_AUTH_HEADERS' } };
    }

    const parsedTs = Number.parseInt(timestampRaw, 10);
    if (!Number.isSafeInteger(parsedTs)) {
      return { status: 401, body: { error: 'CUSTODY_GATEWAY_INVALID_TIMESTAMP' } };
    }
    const nowSec = Math.floor((this.options.nowMs?.() ?? Date.now()) / 1000);
    const maxDrift = this.options.maxTimestampDriftSeconds ?? MAX_TIMESTAMP_DRIFT_SECONDS;
    if (Math.abs(nowSec - parsedTs) > maxDrift) {
      return { status: 401, body: { error: 'CUSTODY_GATEWAY_TIMESTAMP_EXPIRED' } };
    }

    let parsedBody: {
      requestId?: string;
      idempotencyKey?: string;
      keyId?: string;
      intentDigest?: string;
      intent?: SigningIntentContract;
      policyAuthorization?: SignedPolicyAuthorization;
    };
    try {
      parsedBody = JSON.parse(req.rawBody);
    } catch {
      return { status: 400, body: { error: 'CUSTODY_GATEWAY_INVALID_JSON' } };
    }

    if (
      !parsedBody ||
      typeof parsedBody.requestId !== 'string' ||
      parsedBody.requestId !== requestId ||
      typeof parsedBody.keyId !== 'string' ||
      typeof parsedBody.intentDigest !== 'string' ||
      !parsedBody.intent
    ) {
      return { status: 400, body: { error: 'CUSTODY_GATEWAY_MALFORMED_BODY' } };
    }

    const expectedSig = createHmac('sha256', this.options.hmacSecret)
      .update(`${timestampRaw}.${requestId}.${parsedBody.intentDigest}.${req.rawBody}`)
      .digest('hex');

    if (!safeHexHmacEquals(expectedSig, signatureHex)) {
      return { status: 401, body: { error: 'CUSTODY_GATEWAY_INVALID_HMAC_SIGNATURE' } };
    }

    const intent = parsedBody.intent;
    const keyId = parsedBody.keyId.trim();
    const idempotencyKey = (headerIdempKey || parsedBody.idempotencyKey || '').trim() || undefined;

    if (!this.options.allowedKeyIds.includes(keyId)) {
      this.emitAudit({
        eventId: randomUUID(),
        timestampIso: new Date().toISOString(),
        requestId,
        idempotencyKey,
        operationId: intent.operationId || 'unknown',
        operationType: intent.operationType || 'unknown',
        asset: intent.asset || 'unknown',
        networkCode: intent.networkCode || 'unknown',
        keyId,
        intentDigest: parsedBody.intentDigest,
        outcome: 'REJECTED',
        reason: 'CUSTODY_GATEWAY_KEY_ID_UNAUTHORIZED',
      });
      return { status: 403, body: { error: 'CUSTODY_GATEWAY_KEY_ID_UNAUTHORIZED' } };
    }


    const policyCheck = verifySigningIntentPolicy(intent, parsedBody.intentDigest);
    if (!policyCheck.valid || !policyCheck.intentDigest) {
      this.emitAudit({
        eventId: randomUUID(),
        timestampIso: new Date().toISOString(),
        requestId,
        idempotencyKey,
        operationId: intent.operationId,
        operationType: intent.operationType,
        asset: intent.asset,
        networkCode: intent.networkCode,
        keyId,
        intentDigest: parsedBody.intentDigest,
        outcome: 'REJECTED',
        reason: policyCheck.reason || 'POLICY_REJECTED',
      });
      return {
        status: 422,
        body: { error: `CUSTODY_GATEWAY_POLICY_REJECTED:${policyCheck.reason || 'UNKNOWN'}` },
      };
    }

    if (idempotencyKey) {
      const prior = this.idempotencyRecords.get(idempotencyKey);
      if (prior) {
        if (prior.intentDigest !== parsedBody.intentDigest) {
          return { status: 409, body: { error: 'CUSTODY_GATEWAY_IDEMPOTENCY_DIGEST_CONFLICT' } };
        }
        return {
          status: 200,
          body: prior.envelope as unknown as Record<string, unknown>,
        };
      }
    }

    if (this.seenRequestIds.has(requestId)) {
      return { status: 409, body: { error: 'CUSTODY_GATEWAY_REQUEST_REPLAY_DETECTED' } };
    }
    if (this.options.trustedAttestorPubkeys || env.NODE_ENV === 'production') {
      const auth = parsedBody.policyAuthorization;
      const trustedKeys = this.options.trustedAttestorPubkeys ?? {};
      if (!auth) {
        return { status: 422, body: { error: 'CUSTODY_GATEWAY_POLICY_ATTESTATION_REQUIRED' } };
      }
      const authCheck = verifySignedPolicyAuthorization({
        authorization: auth,
        intent,
        expectedIntentDigest: policyCheck.intentDigest,
        expectedKeyId: keyId,
        trustedAttestorPubkeys: trustedKeys,
        nowMs: this.options.nowMs?.() ?? Date.now(),
      });
      if (!authCheck.valid) {
        return { status: 422, body: { error: `CUSTODY_GATEWAY_ATTESTATION_REJECTED:${authCheck.reason}` } };
      }
    }

    const opReplayKey = `${intent.operationId.trim()}:${policyCheck.intentDigest}`;
    if (this.seenOperations.has(opReplayKey)) {
      return { status: 409, body: { error: 'CUSTODY_GATEWAY_OPERATION_REPLAY_DETECTED' } };
    }

    if (
      this.seenRequestIds.size >= MAX_GATEWAY_REPLAY_RECORDS ||
      this.seenOperations.size >= MAX_GATEWAY_REPLAY_RECORDS ||
      (idempotencyKey && this.idempotencyRecords.size >= MAX_GATEWAY_REPLAY_RECORDS)
    ) {
      return { status: 503, body: { error: 'CUSTODY_GATEWAY_REPLAY_CAPACITY_REACHED' } };
    }
    let reservation:
      | Awaited<ReturnType<CustodySignerOperationStore['reserveOperation']>>
      | null = null;
    if (this.options.durableStore) {
      try {
        reservation = await this.options.durableStore.reserveOperation({
          requestId,
          idempotencyKey: idempotencyKey || `op:${intent.operationId.trim()}:${policyCheck.intentDigest}`,
          keyId,
          signerProvider: this.options.signer.providerName,
          intentDigest: policyCheck.intentDigest,
          intent,
          signingSessionId: requestId,
          thresholdRequired: 2,
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'CUSTODY_GATEWAY_RESERVATION_FAILED';
        const status = msg.includes('CONFLICT') || msg.includes('REPLAY') || msg.includes('IN_FLIGHT') ? 409 : 422;
        return { status, body: { error: msg } };
      }
      if (reservation.outcome === 'IDEMPOTENT_REPLAY') {
        const cached = idempotencyKey ? this.idempotencyRecords.get(idempotencyKey) : undefined;
        if (cached && cached.intentDigest === policyCheck.intentDigest) {
          return { status: 200, body: cached.envelope as unknown as Record<string, unknown> };
        }
        return {
          status: 409,
          body: { error: 'CUSTODY_GATEWAY_DURABLE_IDEMPOTENT_REPLAY_WITHOUT_LOCAL_CACHE' },
        };
      }
    }

    if (this.options.durableStore && reservation?.outcome === 'RESERVED') {
      await this.options.durableStore.recordOutcome({
        operationRowId: reservation.operationRowId,
        status: 'SIGNING',
        signingSessionId: requestId,
      });
    }
    this.seenRequestIds.add(requestId);
    this.seenOperations.add(opReplayKey);

    try {
      const envelope = await this.options.signer.signCanonicalIntent(
        intent,
        policyCheck.intentDigest,
      );
      const envelopeVerification = verifyReconstructedSignedEnvelope(intent, envelope);
      const peerEvidence = envelope.participatingPeers;
      const validQuorumEvidence =
        envelope.signingSessionId === requestId &&
        Array.isArray(peerEvidence) &&
        peerEvidence.length >= 2 &&
        peerEvidence.length <= 3 &&
        peerEvidence.every((peer) => Number.isSafeInteger(peer) && peer > 0) &&
        new Set(peerEvidence).size === peerEvidence.length;
      if (this.options.durableStore && !validQuorumEvidence) {
        if (reservation?.outcome === 'RESERVED') {
          await this.options.durableStore.recordOutcome({
            operationRowId: reservation.operationRowId,
            status: 'REJECTED',
            failureReason: 'CUSTODY_SIGNER_QUORUM_EVIDENCE_INVALID',
          });
        }
        return { status: 502, body: { error: 'CUSTODY_SIGNER_QUORUM_EVIDENCE_INVALID' } };
      }
      if (!envelopeVerification.valid) {
        if (this.options.durableStore && reservation?.outcome === 'RESERVED') {
          await this.options.durableStore.recordOutcome({
            operationRowId: reservation.operationRowId,
            status: 'REJECTED',
            failureReason: `ENVELOPE_VERIFICATION_FAILED:${envelopeVerification.reason}`,
          }).catch(() => {});
        }
        this.emitAudit({
          eventId: randomUUID(),
          timestampIso: new Date().toISOString(),
          requestId,
          idempotencyKey,
          operationId: intent.operationId,
          operationType: intent.operationType,
          asset: intent.asset,
          networkCode: intent.networkCode,
          keyId,
          intentDigest: policyCheck.intentDigest,
          outcome: 'REJECTED',
          reason: `ENVELOPE_VERIFICATION_FAILED:${envelopeVerification.reason}`,
        });
        return {
          status: 500,
          body: {
            error: `CUSTODY_GATEWAY_ENVELOPE_REJECTED:${envelopeVerification.reason || 'UNKNOWN'}`,
          },
        };
      }

      if (this.options.durableStore && reservation?.outcome === 'RESERVED') {
        const envSha = createHash('sha256')
          .update(
            JSON.stringify([
              envelope.intentDigest.toLowerCase(),
              envelope.txHash.toLowerCase(),
              envelope.rawSignedTxHex.replace(/^0x/i, '').toLowerCase(),
            ]),
          )
          .digest('hex');
        await this.options.durableStore.recordOutcome({
          operationRowId: reservation.operationRowId,
          status: 'SIGNED',
          txHash: envelope.txHash,
          signedEnvelopeSha256: envSha,
          signingSessionId: envelope.signingSessionId ?? null,
          participatingPeers: envelope.participatingPeers,
        });
      }

      if (idempotencyKey) {
        this.idempotencyRecords.set(idempotencyKey, {
          intentDigest: policyCheck.intentDigest,
          envelope,
        });
      }

      this.emitAudit({
        eventId: randomUUID(),
        timestampIso: new Date().toISOString(),
        requestId,
        idempotencyKey,
        operationId: intent.operationId,
        operationType: intent.operationType,
        asset: intent.asset,
        networkCode: intent.networkCode,
        keyId,
        intentDigest: policyCheck.intentDigest,
        outcome: 'SIGNED',
        txHash: envelope.txHash,
      });

      return {
        status: 200,
        body: envelope as unknown as Record<string, unknown>,
      };
    } catch (error) {
      const safeReason = error instanceof Error ? error.message.slice(0, 120) : 'SIGNER_FAILED';
      if (this.options.durableStore && reservation?.outcome === 'RESERVED') {
        await this.options.durableStore.recordOutcome({
          operationRowId: reservation.operationRowId,
          status: 'FAILED',
          failureReason: safeReason,
        }).catch(() => {});
      }
      this.emitAudit({
        eventId: randomUUID(),
        timestampIso: new Date().toISOString(),
        requestId,
        idempotencyKey,
        operationId: intent.operationId,
        operationType: intent.operationType,
        asset: intent.asset,
        networkCode: intent.networkCode,
        keyId,
        intentDigest: policyCheck.intentDigest,
        outcome: 'REJECTED',
        reason: safeReason,
      });
      return {
        status: 502,
        body: { error: `CUSTODY_GATEWAY_SIGNING_FAILED:${safeReason}` },
      };
    }
  }
}

/**
 * Helper wiring `CustodySignerGatewayService` as an injected `fetch` implementation
 * for end-to-end tests of `RemoteKmsSignerAdapter` without bypassing HTTPS/HMAC validation.
 */
export function createInProcessRemoteGatewayFetch(
  gateway: CustodySignerGatewayService,
): typeof fetch {
  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const rawHeaders = (init?.headers ?? {}) as Record<string, string | undefined>;
    const method = (init?.method ?? 'GET').toUpperCase();
    const rawBody = typeof init?.body === 'string' ? init.body : '';
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!urlStr.startsWith('https://')) {
      throw new Error('CUSTODY_GATEWAY_FETCH_REQUIRES_HTTPS');
    }
    const result = await gateway.handleSignRequest({
      method,
      headers: rawHeaders,
      rawBody,
    });
    return new Response(JSON.stringify(result.body), {
      status: result.status,
      headers: { 'Content-Type': 'application/json' },
    });
  };
}
