import { parseDepositAccountXpub } from '@/lib/crypto/hd-derivation';

type ReadinessEnvironment = Readonly<Record<string, string | undefined>>;

export interface ConfigurationAssessment {
  ready: boolean;
  missingVariables: string[];
  invalidVariables: string[];
}

function isConfiguredValue(value: string | undefined): value is string {
  const normalized = value?.trim() || '';
  return normalized.length >= 20
    && normalized !== 'placeholder-key'
    && normalized !== 'placeholder-anon-key'
    && !normalized.toLowerCase().includes('placeholder');
}

/**
 * Report configuration variable names only. Never return or log environment
 * values: callers may expose this assessment only through an authenticated
 * administrator diagnostics route.
 */
export function inspectRuntimeConfiguration(
  env: ReadinessEnvironment = process.env
): ConfigurationAssessment {
  const missingVariables: string[] = [];
  const invalidVariables: string[] = [];

  const supabaseUrl = (
    env.NEXT_PUBLIC_SUPABASE_URL
    || env.SUPABASE_URL
    || ''
  ).trim();
  if (!supabaseUrl) {
    missingVariables.push('NEXT_PUBLIC_SUPABASE_URL or SUPABASE_URL');
  } else {
    let validUrl = false;
    try {
      const parsed = new URL(supabaseUrl);
      validUrl = parsed.protocol === 'https:' && Boolean(parsed.hostname)
        && !parsed.hostname.toLowerCase().includes('placeholder');
    } catch {
      validUrl = false;
    }
    if (!validUrl) invalidVariables.push('NEXT_PUBLIC_SUPABASE_URL or SUPABASE_URL');
  }

  const anonKey = (
    env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    || env.SUPABASE_ANON_KEY
    || ''
  ).trim();
  if (!anonKey) {
    missingVariables.push('NEXT_PUBLIC_SUPABASE_ANON_KEY or SUPABASE_ANON_KEY');
  } else if (!isConfiguredValue(anonKey)) {
    invalidVariables.push('NEXT_PUBLIC_SUPABASE_ANON_KEY or SUPABASE_ANON_KEY');
  }

  const serviceRoleKey = (env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!serviceRoleKey) {
    missingVariables.push('SUPABASE_SERVICE_ROLE_KEY');
  } else if (!isConfiguredValue(serviceRoleKey)) {
    invalidVariables.push('SUPABASE_SERVICE_ROLE_KEY');
  } else if (serviceRoleKey === anonKey) {
    invalidVariables.push('SUPABASE_SERVICE_ROLE_KEY (must differ from anon key)');
  }

  return {
    ready: missingVariables.length === 0 && invalidVariables.length === 0,
    missingVariables,
    invalidVariables,
  };
}

/**
 * Production deposit provisioning must use public-only, account-level xpubs.
 * This validates key format/depth only; a separate offline ceremony must still
 * prove that the four xpubs belong to the approved root and derivation paths.
 */
export function inspectWalletDepositXpubConfiguration(
  env: ReadinessEnvironment = process.env
): ConfigurationAssessment {
  if (env.NODE_ENV !== 'production') {
    return { ready: true, missingVariables: [], invalidVariables: [] };
  }

  const missingVariables: string[] = [];
  const invalidVariables: string[] = [];

  if (env.PUBLIC_XPUB_DERIVATION_ENABLED !== 'true') {
    if (env.PUBLIC_XPUB_DERIVATION_ENABLED?.trim()) {
      invalidVariables.push('PUBLIC_XPUB_DERIVATION_ENABLED (must equal true)');
    } else {
      missingVariables.push('PUBLIC_XPUB_DERIVATION_ENABLED');
    }
  }

  const configured: Array<[string, string | undefined]> = [
    ['EVM', env.EVM_XPUB],
    ['BTC', env.BTC_XPUB],
    ['TRON', env.TRON_XPUB],
    ['LTC', env.LTC_XPUB],
  ];

  for (const [label, xpub] of configured) {
    const variableName = `${label === 'EVM' ? 'EVM' : label}_XPUB`;
    if (!xpub?.trim()) {
      missingVariables.push(variableName);
      continue;
    }

    let parsed: ReturnType<typeof parseDepositAccountXpub> | null = null;
    try {
      parsed = parseDepositAccountXpub(xpub, label);
    } catch {
      invalidVariables.push(variableName);
    } finally {
      parsed?.wipePrivateData();
    }
  }

  return {
    ready: missingVariables.length === 0 && invalidVariables.length === 0,
    missingVariables,
    invalidVariables,
  };
}

/**
 * Boolean aliases retained for existing readiness consumers.
 */
export function isWalletDepositXpubConfigurationReady(
  env: ReadinessEnvironment = process.env
): boolean {
  return inspectWalletDepositXpubConfiguration(env).ready;
}

/**
 * Configuration-only readiness for privileged Supabase server operations.
 * This does not test database connectivity or worker health.
 */
export function isRuntimeConfigurationReady(
  env: ReadinessEnvironment = process.env
): boolean {
  return inspectRuntimeConfiguration(env).ready;
}
