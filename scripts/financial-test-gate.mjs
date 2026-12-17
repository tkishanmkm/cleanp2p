const REQUIRED_VARIABLES = [
  'PAXONES_TEST_SUPABASE_URL',
  'PAXONES_TEST_SUPABASE_SERVICE_ROLE_KEY',
  'PAXONES_TEST_DB_ALLOW_MUTATIONS',
];

/** Return only readiness and missing variable names; never expose values. */
export function assessFinancialTestEnvironment(env = process.env) {
  const missing = REQUIRED_VARIABLES.filter((name) => {
    const value = env[name]?.trim();
    return !value || (name === 'PAXONES_TEST_DB_ALLOW_MUTATIONS' && value !== '1');
  });
  if (missing.length > 0) return { ready: false, missing };

  let parsed;
  try {
    parsed = new URL(env.PAXONES_TEST_SUPABASE_URL.trim());
  } catch {
    return { ready: false, missing: ['PAXONES_TEST_SUPABASE_URL (invalid URL)'] };
  }
  if (parsed.protocol !== 'https:' || !parsed.hostname) {
    return { ready: false, missing: ['PAXONES_TEST_SUPABASE_URL (must use HTTPS)'] };
  }
  if (parsed.hostname.includes('eaiwgfxoiwxepinvcykg')) {
    return { ready: false, missing: ['PAXONES_TEST_SUPABASE_URL (production project is prohibited)'] };
  }
  return { ready: true, missing: [] };
}
