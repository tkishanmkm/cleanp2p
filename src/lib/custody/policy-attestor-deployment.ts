export function resolvePolicyAttestorListenConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): { host: string; port: number } {
  const explicitPort = env.CUSTODY_POLICY_ATTESTOR_PORT?.trim();
  const platformPort = env.PORT?.trim();
  const rawPort = explicitPort || platformPort || '9455';
  if (!/^[0-9]{1,5}$/.test(rawPort)) {
    throw new Error('POLICY_ATTESTOR_PORT_INVALID');
  }
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('POLICY_ATTESTOR_PORT_INVALID');
  }

  const explicitHost = env.CUSTODY_POLICY_ATTESTOR_HOST?.trim();
  // Render requires web services to bind to 0.0.0.0 and its injected PORT.
  // Local development remains loopback-only unless explicitly overridden.
  const host = explicitHost || (platformPort ? '0.0.0.0' : '127.0.0.1');
  return { host, port };
}

export type PolicyAttestorAuthMode = 'native-mtls' | 'cloudflare-mtls-edge-proxy';

export function resolvePolicyAttestorAuthMode(
  env: Readonly<Record<string, string | undefined>>,
  nativeTlsSettingsConfigured: boolean,
): PolicyAttestorAuthMode {
  const rawMode = env.CUSTODY_POLICY_ATTESTOR_EDGE_PROXY_MODE?.trim() || '';
  if (!rawMode) return 'native-mtls';
  if (rawMode !== 'cloudflare-mtls-v1') {
    throw new Error('POLICY_ATTESTOR_AUTH_MODE_INVALID');
  }
  if (nativeTlsSettingsConfigured) {
    throw new Error('POLICY_ATTESTOR_EDGE_PROXY_NATIVE_TLS_CONFLICT');
  }
  const secret = env.CUSTODY_POLICY_ATTESTOR_EDGE_PROXY_HMAC_SECRET?.trim() || '';
  if (secret.length < 32) throw new Error('POLICY_ATTESTOR_EDGE_PROXY_SECRET_REQUIRED');
  const fingerprints = (env.CUSTODY_POLICY_ATTESTOR_EDGE_ALLOWED_CERT_SHA256 || '')
    .split(',')
    .map((value) => value.replace(/:/g, '').trim().toLowerCase())
    .filter(Boolean);
  if (
    fingerprints.length === 0 ||
    fingerprints.some((value) => !/^[0-9a-f]{64}$/.test(value))
  ) {
    throw new Error('POLICY_ATTESTOR_EDGE_CERTIFICATE_ALLOWLIST_REQUIRED');
  }
  return 'cloudflare-mtls-edge-proxy';
}

export function assertPolicyAttestorTransportCompatible(
  env: Readonly<Record<string, string | undefined>>,
  tlsServerConfigured: boolean,
): void {
  // Render's edge terminates HTTPS and forwards plain HTTP to web services.
  // It cannot preserve a caller's TLS client certificate for this in-process
  // Node mTLS listener. Never start an mTLS-configured daemon behind that proxy.
  if (env.RENDER === 'true' && tlsServerConfigured) {
    throw new Error('POLICY_ATTESTOR_RENDER_TLS_TERMINATION_INCOMPATIBLE');
  }
}

export function shouldRequirePolicyAttestorMtls(
  method: string,
  requestUrl: string,
  isProd: boolean,
  clientCaConfigured: boolean,
  allowedSansConfigured: boolean,
): boolean {
  const path = requestUrl.split('?')[0];
  if (method.toUpperCase() === 'GET' && path === '/healthz') return false;
  return isProd || (clientCaConfigured && allowedSansConfigured);
}
