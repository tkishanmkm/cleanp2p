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
    callback_origin: boolean;
    api_url: boolean;
    workflow_settings_uuid: boolean;
    response_minimization_confirmed: boolean;
    document_fingerprint_secret: boolean;
  };
};

export type DiditServerConfig = {
  apiKey: string;
  workflowId: string;
  workflowSettingsUuid: string;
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
  const workflowSettingsUuid = env.DIDIT_WORKFLOW_SETTINGS_UUID?.trim() || '';
  const applicationId = env.DIDIT_APPLICATION_ID?.trim() || '';
  const webhookSecret = env.DIDIT_WEBHOOK_SECRET?.trim() || '';
  const previousWebhookSecret = env.DIDIT_WEBHOOK_PREVIOUS_SECRET?.trim() || '';
  const responseMinimizationConfirmed =
    env.DIDIT_RESPONSE_MINIMIZATION_CONFIRMED?.trim().toLowerCase() === 'true';
  const documentFingerprintSecret = env.KYC_DOCUMENT_FINGERPRINT_SECRET?.trim() || '';
  const callbackOrigin = getAllowedAppBaseUrl(env);
  const apiBaseUrl = getApiBaseUrl(env);
  const rawEnvironment = env.DIDIT_ENVIRONMENT?.trim().toLowerCase() || 'live';
  const environment = rawEnvironment === 'sandbox' ? 'sandbox' : 'live';

  if (!apiKey) missing.push('DIDIT_API_KEY');
  else if (apiKey.length < 16 || /\s/.test(apiKey) || /^(?:placeholder|changeme|change-me|replace-me)$/i.test(apiKey)) invalid.push('DIDIT_API_KEY');

  if (!workflowId) missing.push('DIDIT_WORKFLOW_ID');
  else if (!UUID_PATTERN.test(workflowId)) invalid.push('DIDIT_WORKFLOW_ID');

  if (!workflowSettingsUuid) missing.push('DIDIT_WORKFLOW_SETTINGS_UUID');
  else if (!UUID_PATTERN.test(workflowSettingsUuid)) invalid.push('DIDIT_WORKFLOW_SETTINGS_UUID');

  if (!responseMinimizationConfirmed) missing.push('DIDIT_RESPONSE_MINIMIZATION_CONFIRMED');

  if (!documentFingerprintSecret) missing.push('KYC_DOCUMENT_FINGERPRINT_SECRET');
  else if (!isStrongInternalSecret(documentFingerprintSecret)) invalid.push('KYC_DOCUMENT_FINGERPRINT_SECRET');

  if (!applicationId) missing.push('DIDIT_APPLICATION_ID');
  else if (!UUID_PATTERN.test(applicationId)) invalid.push('DIDIT_APPLICATION_ID');

  if (!webhookSecret) missing.push('DIDIT_WEBHOOK_SECRET');
  else if (!isStrongInternalSecret(webhookSecret)) invalid.push('DIDIT_WEBHOOK_SECRET');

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
      callback_origin: Boolean(callbackOrigin),
      api_url: Boolean(apiBaseUrl),
      workflow_settings_uuid: UUID_PATTERN.test(workflowSettingsUuid),
      response_minimization_confirmed: responseMinimizationConfirmed,
      document_fingerprint_secret: isStrongInternalSecret(documentFingerprintSecret),
    },
  };
}

export type DiditKytServerConfig = {
  apiKey: string;
  applicationId: string;
  environment: 'live' | 'sandbox';
  apiBaseUrl: string;
};

/**
 * Independent KYT configuration. KYC may be disabled while crypto address
 * screening remains separately enabled. The separate provider-configured flag
 * is an explicit operator attestation that managed screening is enabled in Didit.
 */
export function getDiditKytServerConfig(env: Env = process.env): DiditKytServerConfig | null {
  if (env.DIDIT_KYT_ENABLED?.trim().toLowerCase() !== 'true' || env.DIDIT_KYT_PROVIDER_CONFIGURED?.trim().toLowerCase() !== 'true') return null;

  const apiKey = env.DIDIT_API_KEY?.trim() || '';
  const applicationId = env.DIDIT_APPLICATION_ID?.trim() || '';
  const apiBaseUrl = getApiBaseUrl(env);
  const rawEnvironment = env.DIDIT_ENVIRONMENT?.trim().toLowerCase() || 'live';
  const environment = rawEnvironment === 'sandbox' ? 'sandbox' : 'live';

  if (
    apiKey.length < 16 ||
    /\s/.test(apiKey) ||
    /^(?:placeholder|changeme|change-me|replace-me)$/i.test(apiKey) ||
    !UUID_PATTERN.test(applicationId) ||
    !apiBaseUrl ||
    (rawEnvironment !== 'live' && rawEnvironment !== 'sandbox') ||
    (env.NODE_ENV === 'production' && environment !== 'live')
  ) return null;

  return { apiKey, applicationId, environment, apiBaseUrl };
}

/** Read Didit credentials only from the active server environment. */
export function getDiditServerConfig(env: Env = process.env): DiditServerConfig | null {
  const readiness = getDiditConfigurationReadiness(env);
  if (!readiness.ready) return null;

  const apiKey = env.DIDIT_API_KEY!.trim();
  const workflowId = env.DIDIT_WORKFLOW_ID!.trim();
  const workflowSettingsUuid = env.DIDIT_WORKFLOW_SETTINGS_UUID!.trim();
  const applicationId = env.DIDIT_APPLICATION_ID!.trim();
  const environment = (env.DIDIT_ENVIRONMENT?.trim().toLowerCase() || 'live') as 'live' | 'sandbox';
  const apiBaseUrl = getApiBaseUrl(env);
  const appBaseUrl = getAllowedAppBaseUrl(env);

  if (!apiBaseUrl || !appBaseUrl) return null;

  return {
    apiKey,
    workflowId,
    workflowSettingsUuid,
    applicationId,
    environment,
    apiBaseUrl,
    sessionUrl: new URL('/v3/session/', apiBaseUrl).toString(),
    callbackUrl: new URL('/dashboard/kyc/callback', appBaseUrl).toString(),
  };
}
