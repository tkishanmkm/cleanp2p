import { createHmac, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { request as httpsRequest, type RequestOptions } from 'node:https';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { readBoundedResponseText } from '@/lib/security/bounded-hex';
import type { SigningIntentContract } from '@/lib/custody/non-exportable-signer';
import type { SignedPolicyAuthorization } from '@/lib/custody/policy-authorization-attestor';

const MAX_ATTESTOR_RESPONSE_BYTES = 128 * 1024;

export interface PolicyAttestorClientRequest {
  intent: SigningIntentContract;
  intentDigest: string;
  keyId: string;
  expectedTxHash?: string | null;
}

export interface PolicyAttestorClient {
  attestIntent(params: PolicyAttestorClientRequest): Promise<SignedPolicyAuthorization>;
}

export interface RemotePolicyAttestorClientOptions {
  endpoint: string;
  callerHmacSecret: string;
  signerGatewayHmacSecret?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  allowInsecureHttpForTests?: boolean;
  env?: Readonly<Record<string, string | undefined>>;
  tlsClientCertPem?: string;
  tlsClientKeyPem?: string;
  tlsServerCaPem?: string;
}

/**
 * Authenticated HTTP/mTLS client for the isolated Policy Attestor service.
 * Workers call this boundary without ever possessing `CUSTODY_POLICY_ATTESTOR_PRIVATE_KEY_HEX`.
 */
function createMutualTlsFetch(params: { cert: string; key: string; ca: string }): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = input instanceof URL ? input : typeof input === 'string' ? new URL(input) : new URL(input.url);
    if (url.protocol !== 'https:') throw new Error('CUSTODY_POLICY_ATTESTOR_HTTPS_REQUIRED');
    const inputHeaders = typeof input === 'object' && 'headers' in input ? input.headers : undefined;
    const headers = new Headers(init?.headers ?? inputHeaders);
    const requestHeaders: Record<string, string> = {};
    headers.forEach((value, name) => { requestHeaders[name] = value; });
    const options: RequestOptions = { protocol:'https:', hostname:url.hostname, port:url.port ? Number(url.port) : 443, path:`${url.pathname}${url.search}`, method:init?.method ?? 'GET', headers:requestHeaders, cert:params.cert, key:params.key, ca:params.ca, rejectUnauthorized:true, servername:url.hostname, signal:init?.signal ?? undefined };
    return await new Promise<Response>((resolve, reject) => {
      const request = httpsRequest(url, options, (response) => {
        const chunks: Buffer[] = [];
        let responseBytes = 0;
        response.on('data', (chunk: Buffer | string) => {
          const buffer = Buffer.from(chunk);
          responseBytes += buffer.length;
          if (responseBytes > MAX_ATTESTOR_RESPONSE_BYTES) {
            const error = new Error('CUSTODY_POLICY_ATTESTOR_RESPONSE_TOO_LARGE');
            request.destroy(error);
            reject(error);
            return;
          }
          chunks.push(buffer);
        });
        response.once('error', reject);
        response.once('end', () => {
          const responseHeaders = new Headers();
          for (const [name, value] of Object.entries(response.headers)) {
            if (value === undefined) continue;
            if (Array.isArray(value)) value.forEach((item) => responseHeaders.append(name, item));
            else responseHeaders.set(name, String(value));
          }
          resolve(new Response(Buffer.concat(chunks), { status:response.statusCode ?? 502, statusText:response.statusMessage, headers:responseHeaders }));
        });
      });
      request.once('error', reject);
      const body = init?.body;
      if (typeof body === 'string' || body instanceof Uint8Array) request.write(body);
      else if (body !== undefined && body !== null) { const error = new Error('CUSTODY_POLICY_ATTESTOR_BODY_TYPE_UNSUPPORTED'); request.destroy(error); reject(error); return; }
      request.end();
    });
  }) as typeof fetch;
}

function isPathWithinRoot(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}

function resolveAttestorSecretFilePath(filePath: string, env: Readonly<Record<string, string | undefined>>): string {
  const input = filePath.trim();
  if (!input || !isAbsolute(input)) {
    throw new Error('CUSTODY_POLICY_ATTESTOR_SECRET_FILE_INVALID');
  }
  const isProd = env.NODE_ENV === 'production';
  const secretRoot = isProd
    ? '/etc/secrets'
    : (env.CUSTODY_POLICY_ATTESTOR_SECRET_DIR?.trim() || process.cwd());
  try {
    if (!isAbsolute(secretRoot)) throw new Error('CUSTODY_POLICY_ATTESTOR_SECRET_FILE_INVALID');
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- configured root is canonicalized before any candidate is checked.
    const root = realpathSync(secretRoot);
    const candidate = resolve(input);
    if (!isPathWithinRoot(root, candidate)) {
      throw new Error('CUSTODY_POLICY_ATTESTOR_SECRET_FILE_OUTSIDE_ROOT');
    }
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- candidate is confined lexically below the canonical secret root.
    const stat = lstatSync(candidate);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error('CUSTODY_POLICY_ATTESTOR_SECRET_FILE_INVALID');
    }
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- resolves symlinks before the final canonical-root containment check.
    const canonical = realpathSync(candidate);
    if (!isPathWithinRoot(root, canonical)) {
      throw new Error('CUSTODY_POLICY_ATTESTOR_SECRET_FILE_OUTSIDE_ROOT');
    }
    return canonical;
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('CUSTODY_POLICY_ATTESTOR_SECRET_FILE_')) {
      throw err;
    }
    throw new Error('CUSTODY_POLICY_ATTESTOR_SECRET_FILE_INVALID');
  }
}

function readPemFromEnvOrFile(
  env: Readonly<Record<string, string | undefined>>,
  valueName: string,
  fileName: string,
): string {
  const filePath = env[fileName]?.trim();
  if (filePath) {
    const safePath = resolveAttestorSecretFilePath(filePath, env);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- canonical path is confined to secret root and symlinks are rejected.
    return readFileSync(safePath, 'utf8').trim();
  }
  return env[valueName]?.trim() ?? '';
}
export class RemotePolicyAttestorClient implements PolicyAttestorClient {
  private readonly endpointUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly options: RemotePolicyAttestorClientOptions) {
    const rawEndpoint = options.endpoint?.trim().replace(/\/+$/, '');
    if (!rawEndpoint) {
      throw new Error('CUSTODY_POLICY_ATTESTOR_ENDPOINT_MISSING');
    }
    const parsed = new URL(rawEndpoint);
    const env = options.env ?? process.env;
    const isProd = env.NODE_ENV === 'production';
    if (isProd && options.allowInsecureHttpForTests) throw new Error('CUSTODY_POLICY_ATTESTOR_INSECURE_TEST_OVERRIDE_FORBIDDEN');
    if (isProd && !options.allowInsecureHttpForTests && parsed.protocol !== 'https:') throw new Error('CUSTODY_POLICY_ATTESTOR_HTTPS_REQUIRED');
    if (parsed.username || parsed.password || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')) throw new Error('CUSTODY_POLICY_ATTESTOR_PROTOCOL_INVALID');
    const secret = options.callerHmacSecret?.trim() || '';
    if (secret.length < 32) throw new Error('CUSTODY_POLICY_ATTESTOR_HMAC_SECRET_TOO_WEAK');
    const gwSecret = options.signerGatewayHmacSecret?.trim();
    if (gwSecret && gwSecret === secret) throw new Error('CUSTODY_POLICY_ATTESTOR_SECRET_SEPARATION_REQUIRED');
    const cert = options.tlsClientCertPem?.trim() || '';
    const key = options.tlsClientKeyPem?.trim() || '';
    const ca = options.tlsServerCaPem?.trim() || '';
    const tlsValuesPresent = [cert,key,ca].filter(Boolean).length;
    if (tlsValuesPresent !== 0 && tlsValuesPresent !== 3) throw new Error('CUSTODY_POLICY_ATTESTOR_MTLS_CONFIGURATION_INCOMPLETE');
    if (isProd && (!cert || !key || !ca)) throw new Error('CUSTODY_POLICY_ATTESTOR_MTLS_REQUIRED');
    if (isProd && options.fetchImpl) throw new Error('CUSTODY_POLICY_ATTESTOR_MTLS_CUSTOM_FETCH_FORBIDDEN');
    this.endpointUrl = rawEndpoint.endsWith('/v1/attest') ? rawEndpoint : `${rawEndpoint}/v1/attest`;
    this.fetchImpl = cert && key && ca ? createMutualTlsFetch({ cert, key, ca }) : (options.fetchImpl ?? fetch);
    this.timeoutMs = options.timeoutMs ?? 8_000;
  }

  async attestIntent(params: PolicyAttestorClientRequest): Promise<SignedPolicyAuthorization> {
    const requestId = randomUUID();
    const timestamp = String(Math.floor(Date.now() / 1000));
    const rawBody = JSON.stringify({
      requestId,
      keyId: params.keyId.trim(),
      intentDigest: params.intentDigest.trim().toLowerCase(),
      intent: params.intent,
      ...(params.expectedTxHash ? { expectedTxHash: params.expectedTxHash } : {}),
    });
    const sig = createHmac('sha256', this.options.callerHmacSecret.trim())
      .update(`${timestamp}.${requestId}.${params.intentDigest.trim().toLowerCase()}.${rawBody}`)
      .digest('hex');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response: Response;
    try {
      response = await this.fetchImpl(this.endpointUrl, {
        method: 'POST',
        redirect: 'error',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          'X-Wayones-Attestor-Request-Id': requestId,
          'X-Wayones-Attestor-Timestamp': timestamp,
          'X-Wayones-Attestor-Signature': sig,
        },
        body: rawBody,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    const text = await readBoundedResponseText(response, MAX_ATTESTOR_RESPONSE_BYTES);
    let parsed: { authorization?: SignedPolicyAuthorization; error?: string } | null = null;
    try {
      parsed = JSON.parse(text) as { authorization?: SignedPolicyAuthorization; error?: string };
    } catch {
      parsed = null;
    }

    if (!response.ok || !parsed?.authorization?.payload || !parsed.authorization.signatureHex) {
      const candidate = typeof parsed?.error === 'string' ? parsed.error.trim() : '';
      const safeCode = /^[A-Z0-9_:-]{1,128}$/.test(candidate)
        ? candidate
        : `HTTP_${response.status}`;
      throw new Error(`CUSTODY_POLICY_ATTESTATION_FAILED: ${safeCode}`);
    }

    return parsed.authorization;
  }
}

export function resolvePolicyAttestorClient(
  env: Readonly<Record<string, string | undefined>> = process.env,
  override?: PolicyAttestorClient,
): PolicyAttestorClient | undefined {
  if (env.NODE_ENV === 'production' && override) throw new Error('CUSTODY_POLICY_ATTESTOR_OVERRIDE_FORBIDDEN_IN_PRODUCTION');
  if (override) return override;
  const endpoint = env.CUSTODY_POLICY_ATTESTOR_ENDPOINT?.trim() || '';
  const hmac = env.CUSTODY_POLICY_ATTESTOR_HMAC_SECRET?.trim() || '';
  const requireAttestation =
    env.NODE_ENV === 'production' || env.CUSTODY_REQUIRE_POLICY_ATTESTATION === 'true';

  if (!endpoint || !hmac) {
    if (requireAttestation) {
      throw new Error(
        'CUSTODY_POLICY_ATTESTOR_UNAVAILABLE: CUSTODY_POLICY_ATTESTOR_ENDPOINT and CUSTODY_POLICY_ATTESTOR_HMAC_SECRET are required.',
      );
    }
    return undefined;
  }

  return new RemotePolicyAttestorClient({
    endpoint,
    callerHmacSecret: hmac,
    signerGatewayHmacSecret: env.CUSTODY_SIGNER_HMAC_SECRET,
    tlsClientCertPem: readPemFromEnvOrFile(env, 'CUSTODY_POLICY_ATTESTOR_CLIENT_CERT_PEM', 'CUSTODY_POLICY_ATTESTOR_CLIENT_CERT_PEM_FILE'),
    tlsClientKeyPem: readPemFromEnvOrFile(env, 'CUSTODY_POLICY_ATTESTOR_CLIENT_KEY_PEM', 'CUSTODY_POLICY_ATTESTOR_CLIENT_KEY_PEM_FILE'),
    tlsServerCaPem: readPemFromEnvOrFile(env, 'CUSTODY_POLICY_ATTESTOR_SERVER_CA_PEM', 'CUSTODY_POLICY_ATTESTOR_SERVER_CA_PEM_FILE'),
    env,
  });
}
