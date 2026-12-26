import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer as createHttpsServer } from 'node:https';
import type { TLSSocket } from 'node:tls';
import type { AddressInfo } from 'node:net';
import { RemotePolicyAttestorClient } from '../src/lib/custody/policy-attestor-client';
import {
  extractPolicyAttestorClientSans,
  isAllowedPolicyAttestorClientSan,
} from '../src/lib/custody/policy-attestor-mtls';

const EXPECTED_CLIENT_SAN = 'spiffe://wayones/policy-attestor-client';
const HMAC_SECRET = 'mtls-integration-test-secret-with-more-than-32-bytes';

function resolveOpenSslExecutable(): string {
  const candidates = [
    process.env.OPENSSL_BIN?.trim(),
    ...(process.platform === 'win32'
      ? [
          join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'usr', 'bin', 'openssl.exe'),
          join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'mingw64', 'bin', 'openssl.exe'),
          join(process.env.ProgramFiles || 'C:\\Program Files', 'OpenSSL-Win64', 'bin', 'openssl.exe'),
        ]
      : []),
    'openssl',
  ].filter((candidate): candidate is string => Boolean(candidate));

  for (const candidate of candidates) {
    try {
      execFileSync(candidate, ['version'], { stdio: 'ignore', windowsHide: true });
      return candidate;
    } catch {
      // Try the next known OpenSSL installation; do not expose local paths in test output.
    }
  }
  throw new Error('OPENSSL_REQUIRED_FOR_POLICY_ATTESTOR_MTLS_INTEGRATION_TEST');
}

const OPENSSL_EXECUTABLE = resolveOpenSslExecutable();

function runOpenSsl(...args: string[]): void {
  execFileSync(OPENSSL_EXECUTABLE, args, {
    stdio: 'pipe',
    windowsHide: true,
  });
}

function issueTestCa(directory: string, prefix: string) {
  const keyPath = join(directory, `${prefix}-ca.key`);
  const certPath = join(directory, `${prefix}-ca.pem`);
  runOpenSsl(
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', keyPath, '-out', certPath,
    '-days', '3', '-sha256', '-subj', `/CN=${prefix}-test-ca`,
    '-addext', 'basicConstraints=critical,CA:TRUE',
    '-addext', 'keyUsage=critical,keyCertSign,cRLSign',
  );
  return { keyPath, certPath };
}

function issueLeafCertificate(
  directory: string,
  ca: { keyPath: string; certPath: string },
  name: string,
  san: string,
  usage: 'serverAuth' | 'clientAuth',
) {
  const keyPath = join(directory, `${name}.key`);
  const csrPath = join(directory, `${name}.csr`);
  const certPath = join(directory, `${name}.pem`);
  const extPath = join(directory, `${name}.ext`);
  writeFileSync(
    extPath,
    [
      'basicConstraints=critical,CA:FALSE',
      'keyUsage=critical,digitalSignature,keyEncipherment',
      `extendedKeyUsage=${usage}`,
      `subjectAltName=${san}`,
      '',
    ].join('\n'),
  );
  runOpenSsl(
    'req', '-new', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', keyPath, '-out', csrPath, '-sha256',
    '-subj', `/CN=${name}`,
  );
  runOpenSsl(
    'x509', '-req', '-in', csrPath,
    '-CA', ca.certPath, '-CAkey', ca.keyPath, '-CAcreateserial',
    '-out', certPath, '-days', '2', '-sha256', '-extfile', extPath,
  );
  return { keyPath, certPath };
}

async function createTestTlsServer(params: {
  directory: string;
  trustedCa: { keyPath: string; certPath: string };
  serverCertificate: { keyPath: string; certPath: string };
}) {
  const server = createHttpsServer(
    {
      key: readFileSync(params.serverCertificate.keyPath),
      cert: readFileSync(params.serverCertificate.certPath),
      ca: readFileSync(params.trustedCa.certPath),
      requestCert: true,
      rejectUnauthorized: true,
      minVersion: 'TLSv1.2',
    },
    (req, res) => {
      const socket = req.socket as TLSSocket;
      if (!socket.authorized) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'MTLS_CLIENT_CERT_REQUIRED' }));
        return;
      }
      const sans = extractPolicyAttestorClientSans(socket);
      if (!isAllowedPolicyAttestorClientSan(sans, [EXPECTED_CLIENT_SAN])) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'MTLS_CLIENT_SAN_UNAUTHORIZED' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        authorization: { payload: { attestationId: 'mtls-test-attestation' }, signatureHex: 'aa'.repeat(64) },
      }));
    },
  );
  server.listen(0, 'localhost');
  await once(server, 'listening');
  const address = server.address() as AddressInfo;
  return {
    endpoint: `https://localhost:${address.port}`,
    close: async () => {
      server.close();
      await once(server, 'close');
    },
  };
}

async function withTlsFixtures(
  callback: (fixtures: {
    endpoint: string;
    trustedCa: { keyPath: string; certPath: string };
    untrustedCa: { keyPath: string; certPath: string };
    serverCertificate: { keyPath: string; certPath: string };
    validClient: { keyPath: string; certPath: string };
    mismatchedSanClient: { keyPath: string; certPath: string };
    untrustedClient: { keyPath: string; certPath: string };
  }) => Promise<void>,
) {
  const directory = mkdtempSync(join(tmpdir(), 'wayones-policy-attestor-mtls-'));
  let server: Awaited<ReturnType<typeof createTestTlsServer>> | undefined;
  try {
    const trustedCa = issueTestCa(directory, 'trusted');
    const untrustedCa = issueTestCa(directory, 'untrusted');
    const serverCertificate = issueLeafCertificate(
      directory, trustedCa, 'policy-attestor-server',
      'DNS:localhost,IP:127.0.0.1', 'serverAuth',
    );
    const validClient = issueLeafCertificate(
      directory, trustedCa, 'policy-attestor-valid-client',
      `URI:${EXPECTED_CLIENT_SAN}`, 'clientAuth',
    );
    const mismatchedSanClient = issueLeafCertificate(
      directory, trustedCa, 'policy-attestor-wrong-san-client',
      'URI:spiffe://wayones/other-client', 'clientAuth',
    );
    const untrustedClient = issueLeafCertificate(
      directory, untrustedCa, 'policy-attestor-untrusted-client',
      `URI:${EXPECTED_CLIENT_SAN}`, 'clientAuth',
    );
    server = await createTestTlsServer({ directory, trustedCa, serverCertificate });
    await callback({
      endpoint: server.endpoint,
      trustedCa,
      untrustedCa,
      serverCertificate,
      validClient,
      mismatchedSanClient,
      untrustedClient,
    });
  } finally {
    if (server) await server.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

function makeClient(
  endpoint: string,
  ca: { certPath: string },
  client: { certPath: string; keyPath: string },
) {
  return new RemotePolicyAttestorClient({
    endpoint,
    callerHmacSecret: HMAC_SECRET,
    env: { NODE_ENV: 'test' },
    tlsClientCertPem: readFileSync(client.certPath, 'utf8'),
    tlsClientKeyPem: readFileSync(client.keyPath, 'utf8'),
    tlsServerCaPem: readFileSync(ca.certPath, 'utf8'),
  });
}

const request = {
  intent: {} as never,
  intentDigest: 'ab'.repeat(32),
  keyId: 'mtls-test-key',
};

test('attestor mTLS accepts a trusted client certificate with the configured SAN and verifies the server CA', async () => {
  await withTlsFixtures(async ({ endpoint, trustedCa, validClient }) => {
    const client = makeClient(endpoint, trustedCa, validClient);
    const result = await client.attestIntent(request);
    assert.equal(result.payload.attestationId, 'mtls-test-attestation');
    assert.equal(result.signatureHex, 'aa'.repeat(64));
  });
});

test('attestor mTLS rejects a trusted client certificate whose SAN is not allowlisted', async () => {
  await withTlsFixtures(async ({ endpoint, trustedCa, mismatchedSanClient }) => {
    const client = makeClient(endpoint, trustedCa, mismatchedSanClient);
    await assert.rejects(
      () => client.attestIntent(request),
      /CUSTODY_POLICY_ATTESTATION_FAILED: MTLS_CLIENT_SAN_UNAUTHORIZED/,
    );
  });
});

test('attestor mTLS rejects a client certificate issued by an untrusted CA', async () => {
  await withTlsFixtures(async ({ endpoint, trustedCa, untrustedClient }) => {
    const client = makeClient(endpoint, trustedCa, untrustedClient);
    await assert.rejects(() => client.attestIntent(request));
  });
});
