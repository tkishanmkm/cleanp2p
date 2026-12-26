import {
  computeCanonicalSigningIntentDigest,
  verifyReconstructedSignedEnvelope,
  verifySigningIntentPolicy,
  type NonExportableSignerProvider,
  type SignedTransactionEnvelope,
  type SigningIntentContract,
} from '@/lib/custody/non-exportable-signer';
import {
  resolveOptionalDurableSignerStore,
  type CustodySignerDurableStore,
} from '@/lib/custody/durable-signer-store';
import {
  resolvePolicyAttestorClient,
  type PolicyAttestorClient,
} from '@/lib/custody/policy-attestor-client';

/**
 * Resolves the mandatory durable custody store in production / when `CUSTODY_REQUIRE_DURABLE_STORE=true`.
 * Fails closed (`CUSTODY_SIGNER_DURABLE_STORE_REQUIRED`) rather than allowing silent in-memory fallback.
 */
export function resolveWorkerDurableSignerStore(
  env: Readonly<Record<string, string | undefined>> = process.env,
): CustodySignerDurableStore | undefined {
  const store = resolveOptionalDurableSignerStore(env);
  const requireDurable =
    env.NODE_ENV === 'production' || env.CUSTODY_REQUIRE_DURABLE_STORE === 'true';
  if (requireDurable && !store) {
    throw new Error(
      'CUSTODY_SIGNER_DURABLE_STORE_REQUIRED: Worker custody operations require verified Supabase durable storage.',
    );
  }
  return store;
}

/**
 * Canonical worker-side signing boundary:
 * 1. Computes canonical `intentDigest` and verifies local signing policy.
 * 2. Calls the isolated Policy Attestor service (`attestorClient`) to obtain a fresh
 *    Ed25519 `SignedPolicyAuthorization` bound strictly to DB records and `intentDigest`.
 * 3. Attaches `policyAuthorization` onto `intent` and executes `signer.signCanonicalIntent`.
 * 4. Independently verifies reconstructed signed transaction bytes before return.
 */
export async function signCanonicalIntentWithAttestor(params: {
  signer: NonExportableSignerProvider;
  intent: SigningIntentContract;
  attestorClient?: PolicyAttestorClient;
  expectedTxHash?: string | null;
  env?: Readonly<Record<string, string | undefined>>;
}): Promise<SignedTransactionEnvelope> {
  const env = params.env ?? process.env;
  const intentDigest = computeCanonicalSigningIntentDigest(params.intent);
  const policyCheck = verifySigningIntentPolicy(params.intent, intentDigest);
  if (!policyCheck.valid || !policyCheck.intentDigest) {
    throw new Error(`CUSTODY_SIGNING_POLICY_REJECTED: ${policyCheck.reason || 'INVALID_INTENT'}`);
  }

  let intentToSign = params.intent;
  if (!intentToSign.policyAuthorization) {
    const client = resolvePolicyAttestorClient(env, params.attestorClient);
    const requireAttestation =
      env.NODE_ENV === 'production' || env.CUSTODY_REQUIRE_POLICY_ATTESTATION === 'true';

    if (client) {
      const keyId = intentToSign.keyId?.trim() || env.CUSTODY_SIGNER_KEY_ID?.trim() || '';
      if (!keyId) {
        throw new Error('CUSTODY_SIGNER_KEY_ID_REQUIRED_FOR_POLICY_ATTESTATION');
      }
      const authorization = await client.attestIntent({
        intent: intentToSign,
        intentDigest: policyCheck.intentDigest,
        keyId,
        expectedTxHash: params.expectedTxHash ?? null,
      });
      intentToSign = { ...intentToSign, policyAuthorization: authorization };
    } else if (requireAttestation) {
      throw new Error(
        'CUSTODY_SIGNER_POLICY_ATTESTATION_REQUIRED: Isolated Policy Attestor client is required.',
      );
    }
  }

  const envelope = await params.signer.signCanonicalIntent(intentToSign, policyCheck.intentDigest);
  const verification = verifyReconstructedSignedEnvelope(intentToSign, envelope);
  if (!verification.valid) {
    throw new Error(`CUSTODY_SIGNER_ENVELOPE_REJECTED: ${verification.reason || 'INVALID_ENVELOPE'}`);
  }
  return envelope;
}
