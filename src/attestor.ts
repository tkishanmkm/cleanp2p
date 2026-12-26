import 'dotenv/config';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer, type ServerOptions as HttpsServerOptions } from 'node:https';
import type { TLSSocket } from 'node:tls';
import { extractPolicyAttestorClientSans, isAllowedPolicyAttestorClientSan } from './lib/custody/policy-attestor-mtls';
import { getSupabaseAdminClient } from './lib/supabase/server';
import { PolicyAttestorServerService } from './lib/custody/policy-attestor-service';
import {
  assertPolicyAttestorTransportCompatible,
  resolvePolicyAttestorAuthMode,
  resolvePolicyAttestorListenConfig,
  shouldRequirePolicyAttestorMtls,
} from './lib/custody/policy-attestor-deployment';
import { verifyPolicyAttestorEdgeProxyRequest } from './lib/custody/policy-attestor-edge-proxy-auth';

const MAX_REQUEST_BYTES = 128 * 1024;

function isPathWithinSecretRoot(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}

function resolveSecretFilePath(filePath: string, isProd: boolean): string {
  const input = filePath.trim();
  if (!input || !isAbsolute(input)) {
    throw new Error('POLICY_ATTESTOR_SECRET_FILE_INVALID');
  }
  const rootRaw = isProd
    ? '/etc/secrets'
    : (process.env.CUSTODY_POLICY_ATTESTOR_SECRET_DIR?.trim() || process.cwd());
  try {
    if (!isAbsolute(rootRaw)) throw new Error('POLICY_ATTESTOR_SECRET_FILE_INVALID');
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- configured root is canonicalized before any candidate is checked.
    const root = realpathSync(rootRaw);
    const candidate = resolve(input);
    if (!isPathWithinSecretRoot(root, candidate)) {
      throw new Error('POLICY_ATTESTOR_SECRET_FILE_OUTSIDE_ROOT');
    }
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- candidate is confined lexically below the canonical secret root.
    const stat = lstatSync(candidate);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error('POLICY_ATTESTOR_SECRET_FILE_INVALID');
    }
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- resolves symlinks before the final canonical-root containment check.
    const canonical = realpathSync(candidate);
    if (!isPathWithinSecretRoot(root, canonical)) {
      throw new Error('POLICY_ATTESTOR_SECRET_FILE_OUTSIDE_ROOT');
    }
    return canonical;
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('POLICY_ATTESTOR_SECRET_FILE_')) {
      throw err;
    }
    throw new Error('POLICY_ATTESTOR_SECRET_FILE_INVALID');
  }
}

function readSecretFile(filePath: string, isProd: boolean): Buffer {
  const safePath = resolveSecretFilePath(filePath, isProd);
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- canonical path is confined to secret root and symlinks are rejected.
  return readFileSync(safePath);
}

function readSecretFromEnvOrFile(envVar: string, fileEnvVar: string, isProd: boolean): string {
  const filePath = process.env[fileEnvVar]?.trim();
  if (filePath) return readSecretFile(filePath, isProd).toString('utf8').trim();
  return process.env[envVar]?.trim() || '';
}

function readRequestBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_REQUEST_BYTES) {
        req.destroy(new Error('PAYLOAD_TOO_LARGE'));
        reject(new Error('PAYLOAD_TOO_LARGE'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}



export async function startPolicyAttestorDaemon(): Promise<void> {
  const isProd = process.env.NODE_ENV === 'production';
  const { host, port } = resolvePolicyAttestorListenConfig();

  const callerHmacSecret = readSecretFromEnvOrFile(
    'CUSTODY_POLICY_ATTESTOR_HMAC_SECRET',
    'CUSTODY_POLICY_ATTESTOR_HMAC_SECRET_FILE',
    isProd,
  );
  const signerGatewayHmacSecret = process.env.CUSTODY_SIGNER_HMAC_SECRET?.trim() || undefined;
  const attestorKeyId = process.env.CUSTODY_POLICY_ATTESTOR_KEY_ID?.trim() || '';
  const attestorPrivateKeyHex = readSecretFromEnvOrFile(
    'CUSTODY_POLICY_ATTESTOR_PRIVATE_KEY_HEX',
    'CUSTODY_POLICY_ATTESTOR_PRIVATE_KEY_FILE',
    isProd,
  );

  const certPathRaw = process.env.CUSTODY_POLICY_ATTESTOR_TLS_CERT_PEM_PATH?.trim() || '';
  const keyPathRaw = process.env.CUSTODY_POLICY_ATTESTOR_TLS_KEY_PEM_PATH?.trim() || '';
  const caPathRaw = process.env.CUSTODY_POLICY_ATTESTOR_TLS_CLIENT_CA_PEM_PATH?.trim() || '';
  const certPath = certPathRaw ? resolveSecretFilePath(certPathRaw, isProd) : '';
  const keyPath = keyPathRaw ? resolveSecretFilePath(keyPathRaw, isProd) : '';
  const caPath = caPathRaw ? resolveSecretFilePath(caPathRaw, isProd) : '';
  const allowedSans = (process.env.CUSTODY_POLICY_ATTESTOR_ALLOWED_CLIENT_SANS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const nativeTlsSettingsConfigured = Boolean(certPath || keyPath || caPath || allowedSans.length > 0);
  const authMode = resolvePolicyAttestorAuthMode(process.env, nativeTlsSettingsConfigured);
  if (isProd && authMode === 'native-mtls' && (!certPath || !keyPath || !caPath || allowedSans.length === 0)) {
    throw new Error('POLICY_ATTESTOR_PRODUCTION_MTLS_REQUIRED');
  }
  if (
    !isProd &&
    authMode === 'native-mtls' &&
    nativeTlsSettingsConfigured &&
    (!certPath || !keyPath || !caPath || allowedSans.length === 0)
  ) {
    throw new Error('POLICY_ATTESTOR_MTLS_CONFIGURATION_INCOMPLETE');
  }

  assertPolicyAttestorTransportCompatible(process.env, Boolean(certPath && keyPath));

  const service = new PolicyAttestorServerService({
    callerHmacSecret,
    signerGatewayHmacSecret,
    attestorKeyId,
    attestorPrivateKeyHex,
    supabaseClientFactory: () => getSupabaseAdminClient(),
  });

  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const rawBody = req.method === 'GET' ? '' : await readRequestBody(req);
      const headers: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        headers[k] = Array.isArray(v) ? v[0] : v;
      }

      const isHealthProbe =
        (req.method || 'GET').toUpperCase() === 'GET' &&
        (req.url || '/').split('?')[0] === '/healthz';

      if (!isHealthProbe && authMode === 'cloudflare-mtls-edge-proxy') {
        const verification = verifyPolicyAttestorEdgeProxyRequest(
          {
            method: req.method || 'GET',
            path: req.url || '/',
            headers,
            rawBody,
          },
          {
            secret: process.env.CUSTODY_POLICY_ATTESTOR_EDGE_PROXY_HMAC_SECRET || '',
            allowedCertificateSha256: process.env.CUSTODY_POLICY_ATTESTOR_EDGE_ALLOWED_CERT_SHA256 || '',
          },
        );
        if (!verification.valid) {
          const status = verification.reason === 'EDGE_CERTIFICATE_NOT_ALLOWLISTED' ? 403 : 401;
          res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ error: verification.reason }));
          return;
        }
      } else if (
        !isHealthProbe &&
        authMode === 'native-mtls' &&
        shouldRequirePolicyAttestorMtls(
          req.method || 'GET',
          req.url || '/',
          isProd,
          Boolean(caPath),
          allowedSans.length > 0,
        )
      ) {
        const tlsSocket = req.socket as TLSSocket;
        if (!tlsSocket.authorized) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'POLICY_ATTESTOR_MTLS_CLIENT_REQUIRED' }));
          return;
        }
        const sans = extractPolicyAttestorClientSans(tlsSocket);
        if (!isAllowedPolicyAttestorClientSan(sans, allowedSans)) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'POLICY_ATTESTOR_MTLS_SAN_UNAUTHORIZED' }));
          return;
        }
      }

      const result = await service.handleHttpRequest({
        method: req.method || 'GET',
        path: req.url || '/v1/attest',
        headers,
        rawBody,
      });

      res.writeHead(result.status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(result.body));
    } catch (err: unknown) {
      const code = err instanceof Error && err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 500;
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: code === 413 ? 'PAYLOAD_TOO_LARGE' : 'INTERNAL_ERROR' }));
    }
  };

  const server =
    certPath && keyPath
      ? createHttpsServer(
          {
            cert: readSecretFile(certPath, isProd),
            key: readSecretFile(keyPath, isProd),
            // Allow unauthenticated TLS handshakes only so the platform health probe can
            // reach GET /healthz. Every non-health route still checks tlsSocket.authorized
            // and the pinned client SAN before the request is processed.
            ...(caPath ? { ca: readSecretFile(caPath, isProd), requestCert: true, rejectUnauthorized: false } : {}),
          } satisfies HttpsServerOptions,
          handler,
        )
      : createHttpServer(handler);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });

  console.log(
    `[PolicyAttestor] Listening on ${certPath && keyPath ? 'https' : 'http'}://${host}:${port} (keyId=${attestorKeyId})`,
  );

  const shutdown = () => {
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (require.main === module) {
  startPolicyAttestorDaemon().catch((err) => {
    console.error('[PolicyAttestor] Fatal startup failure:', err instanceof Error ? err.message : 'UNKNOWN');
    process.exit(1);
  });
}
