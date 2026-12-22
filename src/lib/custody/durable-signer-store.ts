import { createHash, randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { SignedTransactionEnvelope, SigningIntentContract } from '@/lib/custody/non-exportable-signer';
import { getSupabaseServiceClient, hasSupabaseServiceConfig } from '@/lib/supabase/service-role';

export type DurableSignerReservationOutcome =
  | {
      outcome: 'RESERVED';
      operationRowId: string;
      kytScreeningId: string;
    }
  | {
      outcome: 'IDEMPOTENT_REPLAY';
      operationRowId: string;
      status: string;
      txHash: string | null;
      signedEnvelopeSha256: string | null;
      signingSessionId: string | null;
      participatingPeers: number[];
    };

export interface ReserveCustodySignerInput {
  requestId: string;
  idempotencyKey: string;
  keyId: string;
  signerProvider: string;
  intentDigest: string;
  intent: SigningIntentContract;
  signingSessionId?: string;
  thresholdRequired?: number;
  attestationId?: string;
  attestorKeyId?: string;
}

export interface RecordCustodySignerOutcomeInput {
  operationRowId: string;
  status: 'SIGNING' | 'SIGNED' | 'BROADCASTED' | 'CONFIRMED' | 'REJECTED' | 'FAILED';
  txHash?: string | null;
  signedEnvelopeSha256?: string | null;
  signingSessionId?: string | null;
  participatingPeers?: number[];
  failureReason?: string | null;
}

export interface CustodySignerDurableStore {
  verifyReady?(): Promise<void>;
  retireInterruptedOperations?(operationId?: string): Promise<number>;
  reserveOperation(input: ReserveCustodySignerInput): Promise<DurableSignerReservationOutcome>;
  recordOutcome(input: RecordCustodySignerOutcomeInput): Promise<void>;
}

export function computeSignedEnvelopeSha256(envelope: Pick<SignedTransactionEnvelope, 'intentDigest' | 'rawSignedTxHex' | 'txHash'>): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        envelope.intentDigest.toLowerCase(),
        envelope.txHash.toLowerCase(),
        envelope.rawSignedTxHex.replace(/^0x/i, '').toLowerCase(),
      ]),
    )
    .digest('hex');
}

function normalizeNetworkForDb(networkCode: string): string {
  const upper = networkCode.trim().toUpperCase();
  if (upper === 'ETH') return 'ERC20';
  if (upper === 'BSC' || upper === 'BNB') return 'BEP20';
  if (upper === 'TRON' || upper === 'TRX') return 'TRC20';
  return upper;
}

export class SupabaseCustodySignerDurableStore implements CustodySignerDurableStore {
  constructor(private readonly clientFactory: () => SupabaseClient = getSupabaseServiceClient) {}

  async verifyReady(): Promise<void> {
    const client = this.clientFactory();
    const { data, error } = await client.rpc('check_custody_signer_durable_state_ready', {});
    if (error || !data || typeof data !== 'object' || (data as Record<string, unknown>).ready !== true) {
      throw new Error(
        `CUSTODY_SIGNER_DURABLE_STATE_NOT_READY: ${error?.message || JSON.stringify(data || null)}`,
      );
    }

    const { data: bindingData, error: bindingError } = await client.rpc(
      'check_custody_signer_withdrawal_kyt_binding_ready',
      {},
    );
    if (
      bindingError ||
      !bindingData ||
      typeof bindingData !== 'object' ||
      (bindingData as Record<string, unknown>).ready !== true
    ) {
      throw new Error(
        `CUSTODY_SIGNER_WITHDRAWAL_KYT_BINDING_NOT_READY: ${bindingError?.message || JSON.stringify(bindingData || null)}`,
      );
    }
  }

  async retireInterruptedOperations(operationId?: string): Promise<number> {
    const client = this.clientFactory();
    const { data, error } = await client.rpc('retire_interrupted_custody_signer_operations', {
      p_operation_id: operationId?.trim() || null,
    });
    if (error) {
      throw new Error(`CUSTODY_SIGNER_RETIRE_STALE_FAILED: ${error.message}`);
    }
    return typeof data === 'number' && Number.isFinite(data) ? data : 0;
  }

  async reserveOperation(input: ReserveCustodySignerInput): Promise<DurableSignerReservationOutcome> {
    const client = this.clientFactory();
    const kytRef = input.intent.policyContext?.kytScreeningId?.trim() || '';
    if (!kytRef) {
      throw new Error('CUSTODY_SIGNER_KYT_GATE_FAILED: kytScreeningId is required for durable signer reservation.');
    }

    const attId = (input.attestationId ?? input.intent.policyAuthorization?.payload?.attestationId ?? '').trim();
    const attKeyId = (input.attestorKeyId ?? input.intent.policyAuthorization?.attestorKeyId ?? '').trim();
    if (!attId || !attKeyId) {
      throw new Error(
        'CUSTODY_SIGNER_ATTESTATION_REQUIRED: Non-null attestationId and attestorKeyId are required for durable signer reservation.',
      );
    }

    // Controlled preflight: cleanly retire any expired interrupted RESERVED/SIGNING sessions
    // for this operation so safe reauthorization succeeds without touching SIGNED rows.
    await this.retireInterruptedOperations(input.intent.operationId.trim());

    const userIdRaw = input.intent.policyContext?.initiatorUserId?.trim() || '';
    const validUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userIdRaw)
      ? userIdRaw
      : null;

    const { data, error } = await client.rpc('reserve_custody_signer_operation_v2', {
      p_request_id: input.requestId,
      p_operation_id: input.intent.operationId.trim(),
      p_idempotency_key: input.idempotencyKey,
      p_operation_type: input.intent.operationType,
      p_user_id: validUuid,
      p_network_code: normalizeNetworkForDb(input.intent.networkCode),
      p_asset_code: input.intent.asset.trim().toUpperCase(),
      p_token_contract: input.intent.tokenContract ? input.intent.tokenContract.trim() : null,
      p_source_address: input.intent.sourceHotWalletAddress.trim(),
      p_destination_address: input.intent.destinationAddress.trim(),
      p_amount_base_units: input.intent.amountBaseUnits.trim(),
      p_max_fee_base_units: input.intent.maxFeeBaseUnits.trim(),
      p_intent_digest: input.intentDigest.trim().toLowerCase(),
      p_key_id: input.keyId.trim(),
      p_signer_provider: input.signerProvider,
      p_kyt_screening_ref: kytRef,
      p_expires_at: input.intent.expiresAtIso,
      p_signing_session_id: input.signingSessionId ?? randomUUID(),
      p_threshold_required: input.thresholdRequired ?? 2,
      p_attestation_id: attId,
      p_attestor_key_id: attKeyId,
    });

    if (error || !data || typeof data !== 'object') {
      const msg = error?.message || 'CUSTODY_SIGNER_DURABLE_RESERVATION_FAILED';
      throw new Error(msg);
    }

    const record = data as Record<string, unknown>;
    if (record.outcome === 'IDEMPOTENT_REPLAY') {
      if (input.intent.operationType === 'WITHDRAWAL') {
        const { data: replayKytCurrent, error: replayKytError } = await client.rpc(
          'assert_custody_signer_replay_kyt_current',
          { p_operation_row_id: String(record.id) },
        );
        if (replayKytError || replayKytCurrent !== true) {
          throw new Error(
            `CUSTODY_SIGNER_REPLAY_KYT_NOT_CURRENT: ${replayKytError?.message || String(replayKytCurrent)}`,
          );
        }
      }
      return {
        outcome: 'IDEMPOTENT_REPLAY',
        operationRowId: String(record.id),
        status: String(record.status),
        txHash: record.tx_hash ? String(record.tx_hash) : null,
        signedEnvelopeSha256: record.signed_envelope_sha256 ? String(record.signed_envelope_sha256) : null,
        signingSessionId: record.signing_session_id ? String(record.signing_session_id) : null,
        participatingPeers: Array.isArray(record.participating_peers)
          ? record.participating_peers.map((n) => Number(n)).filter(Number.isSafeInteger)
          : [],
      };
    }

    return {
      outcome: 'RESERVED',
      operationRowId: String(record.id),
      kytScreeningId: String(record.kyt_screening_id),
    };
  }

  async recordOutcome(input: RecordCustodySignerOutcomeInput): Promise<void> {
    const client = this.clientFactory();
    const { error } = await client.rpc('record_custody_signer_outcome', {
      p_operation_row_id: input.operationRowId,
      p_status: input.status,
      p_tx_hash: input.txHash ?? null,
      p_signed_envelope_sha256: input.signedEnvelopeSha256 ?? null,
      p_signing_session_id: input.signingSessionId ?? null,
      p_participating_peers: input.participatingPeers ?? null,
      p_failure_reason: input.failureReason ?? null,
    });
    if (error) {
      throw new Error(`CUSTODY_SIGNER_DURABLE_OUTCOME_FAILED: ${error.message}`);
    }
  }
}

export function resolveOptionalDurableSignerStore(
  env: Readonly<Record<string, string | undefined>> = process.env,
): CustodySignerDurableStore | undefined {
  const explicitlyEnabled =
    env.CUSTODY_SIGNER_DURABLE_STORE === 'true' ||
    env.CUSTODY_REQUIRE_DURABLE_STORE === 'true' ||
    env.NODE_ENV === 'production';
  if (explicitlyEnabled && hasSupabaseServiceConfig()) {
    return new SupabaseCustodySignerDurableStore();
  }
  return undefined;
}
