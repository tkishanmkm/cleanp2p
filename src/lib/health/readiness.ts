import { parseDepositAccountXpub } from '@/lib/crypto/hd-derivation';

type ReadinessEnvironment = Readonly<Record<string, string | undefined>>;

function isConfiguredValue(value: string | undefined): value is string {
  const normalized = value?.trim() || '';
  return normalized.length >= 20
    && normalized !== 'placeholder-key'
    && normalized !== 'placeholder-anon-key'
    && !normalized.toLowerCase().includes('placeholder');
}

/**
 * Production deposit provisioning must use public-only, account-level xpubs.
 * This validates key format/depth only; a separate offline ceremony must still
 * prove that the four xpubs belong to the approved root and derivation paths.
 */
export function isWalletDepositXpubConfigurationReady(
  env: ReadinessEnvironment = process.env
): boolean {
  if (env.NODE_ENV !== 'production') return true;
  if (env.PUBLIC_XPUB_DERIVATION_ENABLED !== 'true') return false;

  const configured: Array<[string, string | undefined]> = [
    ['EVM', env.EVM_XPUB],
    ['BTC', env.BTC_XPUB],
    ['TRON', env.TRON_XPUB],
    ['LTC', env.LTC_XPUB],
  ];

  for (const [label, xpub] of configured) {
    let parsed: ReturnType<typeof parseDepositAccountXpub> | null = null;
    try {
      parsed = parseDepositAccountXpub(xpub || '', label);
    } catch {
      return false;
    } finally {
      parsed?.wipePrivateData();
    }
  }

  return true;
}

/**
 * Configuration-only readiness for privileged Supabase server operations.
 * This does not test database connectivity or worker health.
 */
export function isRuntimeConfigurationReady(
  env: ReadinessEnvironment = process.env
): boolean {
  const supabaseUrl = (
    env.NEXT_PUBLIC_SUPABASE_URL
    || env.SUPABASE_URL
    || ''
  ).trim();
  const anonKey = (
    env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    || env.SUPABASE_ANON_KEY
    || ''
  ).trim();
  const serviceRoleKey = (env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

  let validUrl = false;
  try {
    const parsed = new URL(supabaseUrl);
    validUrl = parsed.protocol === 'https:' && Boolean(parsed.hostname)
      && !parsed.hostname.toLowerCase().includes('placeholder');
  } catch {
    validUrl = false;
  }

  return validUrl
    && isConfiguredValue(anonKey)
    && isConfiguredValue(serviceRoleKey)
    && serviceRoleKey !== anonKey;
}