import { isStrongInternalSecret } from '@/lib/security/worker-auth';

const DEFAULT_API_URL = 'https://verification.didit.me/v3';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type DiditConfigurationStatus = 'disabled' | 'missing_configuration' | 'invalid_configuration' | 'ready';

export type DiditConfigurationReadiness = {
  provider: 'didit';
  status: DiditConfigurationStatus;
  ready: boolean;
  environment: 'live' | 'sandbox';
  missing: string[];
  invalid: string[];
  configured: {
    api_key: boolean;
    workflow_id: boolean;
    application_id: boolean;
    webhook_secret: boolean;
    document_fingerprint_secret: boolean;
    response_minimization_confirmed: boolean;
    callback_origin: boolean;
    api_url: boolean;
  };
};

export type DiditServerConfig = {
  apiKey: string;
  workflowId: string;
  applicationId: string;
  environment: 'live' | 'sandbox';
  apiBaseUrl: string;
  sessionUrl: string;
  callbackUrl: string;
};

type Env = Record<string, string | undefined>;

function isDisabled(env: Env): boolean {
  return env.WAYONES_DISABLE_DIDIT_KYC?.trim().toLowerCase() === 'true';
}

function getAllowedAppBaseUrl(env: Env): string | null {
  const raw = env.NEXT_PUBLIC_SITE_URL?.trim() || env.NEXT_PUBLIC_APP_URL?.trim();
  if (!raw) return null;

  try {
    const parsed = new URL(raw);
    const isLocalHttp = parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
    if (parsed.protocol !== 'https:' && (!isLocalHttp || env.NODE_ENV === 'production')) return null;
    if (parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/') return null;
    if (parsed.port && parsed.port !== '443' && !isLocalHttp) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function getApiBaseUrl(env: Env): string | null {
  const raw = env.DIDIT_API_URL?.trim() || DEFAULT_API_URL;
  try {
    const parsed = new URL(raw);
    if (
      parsed.protocol !== 'https:' ||
      parsed.hostname !== 'verification.didit.me' ||
      parsed.port ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash ||
      (parsed.pathname !== '/v3' && parsed.pathname !== '/v3/')
    ) return null;
    return 'https://verification.didit.me/v3';
  } catch {
    return null;
  }
}

/**
 * Environment-only readiness. This does not make a billable provider call and
 * never returns credential values. "ready" means the WAYONES/DIDIT integration
 * configuration is complete; it does not attest workflow publication, billing
 * balance, live provider availability, or legal/compliance approval.
 */
export function getDiditConfigurationReadiness(env: Env = process.env): DiditConfigurationReadiness {
  const missing: string[] = [];
  const invalid: string[] = [];

  const apiKey = env.DIDIT_API_KEY?.trim() || '';
  const workflowId = env.DIDIT_WORKFLOW_ID?.trim() || '';
  const applicationId = env.DIDIT_APPLICATION_ID?.trim() || '';
  const webhookSecret = env.DIDIT_WEBHOOK_SECRET?.trim() || '';
  const fingerprintSecret = env.KYC_DOCUMENT_FINGERPRINT_SECRET?.trim() || '';
  const responseMinimizationConfirmed =
    env.DIDIT_RESPONSE_MINIMIZATION_CONFIRMED?.trim().toLowerCase() === 'true';
  const previousWebhookSecret = env.DIDIT_WEBHOOK_PREVIOUS_SECRET?.trim() || '';
  const callbackOrigin = getAllowedAppBaseUrl(env);
  const apiBaseUrl = getApiBaseUrl(env);
  const rawEnvironment = env.DIDIT_ENVIRONMENT?.trim().toLowerCase() || 'live';
  const environment = rawEnvironment === 'sandbox' ? 'sandbox' : 'live';

  if (!apiKey) missing.push('DIDIT_API_KEY');
  else if (apiKey.length < 16 || /\s/.test(apiKey) || /^(?:placeholder|changeme|change-me|replace-me)$/i.test(apiKey)) invalid.push('DIDIT_API_KEY');

  if (!workflowId) missing.push('DIDIT_WORKFLOW_ID');
  else if (!UUID_PATTERN.test(workflowId)) invalid.push('DIDIT_WORKFLOW_ID');

  if (!applicationId) missing.push('DIDIT_APPLICATION_ID');
  else if (!UUID_PATTERN.test(applicationId)) invalid.push('DIDIT_APPLICATION_ID');

  if (!webhookSecret) missing.push('DIDIT_WEBHOOK_SECRET');
  else if (!isStrongInternalSecret(webhookSecret)) invalid.push('DIDIT_WEBHOOK_SECRET');

  // The signed approval webhook must be able to fingerprint a provider-returned
  // document number before the database transition. Without this key, an
  // otherwise valid approval would be rejected after a paid session completes.
  if (!fingerprintSecret) missing.push('KYC_DOCUMENT_FINGERPRINT_SECRET');
  else if (!isStrongInternalSecret(fingerprintSecret)) invalid.push('KYC_DOCUMENT_FINGERPRINT_SECRET');

  // This is an owner-controlled release attestation, not provider verification.
  // It may only be true after the Didit Returned Data allow-list has been
  // published and a signed sandbox decision has confirmed media/extra fields
  // are absent. Keep it default-off so secrets alone cannot enable KYC.
  if (!responseMinimizationConfirmed) {
    missing.push('DIDIT_RESPONSE_MINIMIZATION_CONFIRMED');
  }

  if (previousWebhookSecret &&
      (!isStrongInternalSecret(previousWebhookSecret) || previousWebhookSecret === webhookSecret)) {
    invalid.push('DIDIT_WEBHOOK_PREVIOUS_SECRET');
  }

  if (!callbackOrigin) {
    if (!(env.NEXT_PUBLIC_SITE_URL?.trim() || env.NEXT_PUBLIC_APP_URL?.trim())) {
      missing.push('NEXT_PUBLIC_SITE_URL');
    } else {
      invalid.push('NEXT_PUBLIC_SITE_URL');
    }
  }

  if (!apiBaseUrl) invalid.push('DIDIT_API_URL');
  if (rawEnvironment !== 'live' && rawEnvironment !== 'sandbox') invalid.push('DIDIT_ENVIRONMENT');
  if (env.NODE_ENV === 'production' && environment !== 'live') invalid.push('DIDIT_ENVIRONMENT');

  const disabled = isDisabled(env);
  const ready = !disabled && missing.length === 0 && invalid.length === 0;
  const status: DiditConfigurationStatus = disabled
    ? 'disabled'
    : invalid.length > 0
      ? 'invalid_configuration'
      : missing.length > 0
        ? 'missing_configuration'
        : 'ready';

  return {
    provider: 'didit',
    status,
    ready,
    environment,
    missing: [...new Set(missing)],
    invalid: [...new Set(invalid)],
    configured: {
      api_key: Boolean(apiKey) && apiKey.length >= 16 && !/\s/.test(apiKey),
      workflow_id: UUID_PATTERN.test(workflowId),
      application_id: UUID_PATTERN.test(applicationId),
      webhook_secret: isStrongInternalSecret(webhookSecret),
      document_fingerprint_secret: isStrongInternalSecret(fingerprintSecret),
      response_minimization_confirmed: responseMinimizationConfirmed,
      callback_origin: Boolean(callbackOrigin),
      api_url: Boolean(apiBaseUrl),
    },
  };
}

/** Read Didit credentials only from the active server environment. */
export function getDiditServerConfig(env: Env = process.env): DiditServerConfig | null {
  const readiness = getDiditConfigurationReadiness(env);
  if (!readiness.ready) return null;

  const apiKey = env.DIDIT_API_KEY!.trim();
  const workflowId = env.DIDIT_WORKFLOW_ID!.trim();
  const applicationId = env.DIDIT_APPLICATION_ID!.trim();
  const environment = (env.DIDIT_ENVIRONMENT?.trim().toLowerCase() || 'live') as 'live' | 'sandbox';
  const apiBaseUrl = getApiBaseUrl(env);
  const appBaseUrl = getAllowedAppBaseUrl(env);

  if (!apiBaseUrl || !appBaseUrl) return null;

  return {
    apiKey,
    workflowId,
    applicationId,
    environment,
    apiBaseUrl,
    sessionUrl: new URL('/v3/session/', apiBaseUrl).toString(),
    callbackUrl: new URL('/dashboard/kyc/callback', appBaseUrl).toString(),
  };
}
