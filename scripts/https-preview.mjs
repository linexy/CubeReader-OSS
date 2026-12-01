import { createServer } from 'node:https';
import { request as httpRequest } from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile, chmod, access, mkdtemp, rm } from 'node:fs/promises';
import { X509Certificate } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const argv = process.argv.slice(2);
const option = (name, fallback) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : fallback);
const host = option('--host', 'localhost');
const port = Number(option('--port', '9443'));
const apiPort = Number(option('--api-port', '18787'));
if (
  !host ||
  !/^[a-z\d.:[\]-]+$/i.test(host) ||
  !Number.isInteger(port) ||
  !Number.isInteger(apiPort) ||
  port < 1 ||
  port > 65535 ||
  apiPort < 1 ||
  apiPort > 65535 ||
  port === apiPort
)
  throw new Error('Invalid preview host or port');
const origin = new URL(`https://${host}:${port}`).origin;
await access(path.join(root, 'apps/web/dist/index.html'));
await access(path.join(root, 'apps/server/dist/main.js'));
const tlsDir = path.join(root, '.local/tls');
await mkdir(tlsDir, { recursive: true, mode: 0o700 });
const openssl = (args) => execFileSync('openssl', args, { stdio: 'ignore' });
const caKey = path.join(tlsDir, 'ca-key.pem');
const caCert = path.join(tlsDir, 'ca.crt');
try {
  await access(caCert);
  await access(caKey);
} catch {
  openssl([
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-sha256',
    '-nodes',
    '-keyout',
    caKey,
    '-out',
    caCert,
    '-days',
    '3650',
    '-subj',
    '/CN=CubeReader local development CA',
    '-addext',
    'basicConstraints=critical,CA:TRUE',
  ]);
  await chmod(caKey, 0o600);
}
const leafKey = path.join(tlsDir, 'server-key.pem');
const leafCert = path.join(tlsDir, 'server.crt');
const hostRecord = path.join(tlsDir, 'host.txt');
let regenerate = true;
try {
  regenerate =
    (await readFile(hostRecord, 'utf8')) !== host ||
    Date.parse(new X509Certificate(await readFile(leafCert)).validTo) < Date.now() + 86400_000;
} catch {
  /* First preview. */
}
if (regenerate) {
  const csr = path.join(tlsDir, 'server.csr');
  const ext = path.join(tlsDir, 'server.ext');
  const san =
    host === 'localhost'
      ? 'DNS:localhost,IP:127.0.0.1,IP:::1'
      : /^[\d.]+$/.test(host) || host.includes(':')
        ? `DNS:localhost,IP:127.0.0.1,IP:${host.replace(/[[\]]/g, '')}`
        : `DNS:localhost,DNS:${host},IP:127.0.0.1`;
  await writeFile(
    ext,
    `basicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=${san}\n`,
  );
  openssl([
    'req',
    '-new',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-keyout',
    leafKey,
    '-out',
    csr,
    '-subj',
    '/CN=CubeReader HTTPS preview',
  ]);
  openssl([
    'x509',
    '-req',
    '-in',
    csr,
    '-CA',
    caCert,
    '-CAkey',
    caKey,
    '-CAcreateserial',
    '-out',
    leafCert,
    '-days',
    '365',
    '-sha256',
    '-extfile',
    ext,
  ]);
  await chmod(leafKey, 0o600);
  await writeFile(hostRecord, host);
}
const local = path.join(root, '.local');
const ephemeral = argv.includes('--ephemeral');
const dataDir = ephemeral
  ? await mkdtemp(path.join(local, 'e2e-data-'))
  : path.resolve(process.env.DATA_DIR || path.join(local, 'preview-data'));
const child = spawn(
  process.execPath,
  [path.join(root, 'scripts/with-data-lock.mjs'), path.join(root, 'apps/server/dist/main.js')],
  {
    cwd: root,
    stdio: 'inherit',
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(apiPort),
      BIND_HOST: '127.0.0.1',
      APP_ORIGIN: origin,
      DATA_DIR: dataDir,
    },
  },
);
let stopping = false;
const server = createServer(
  { key: await readFile(leafKey), cert: await readFile(leafCert) },
  (request, response) => {
    if (request.url === '/development-ca.crt' && request.method === 'GET') {
      void readFile(caCert)
        .then((bytes) => {
          response.writeHead(200, {
            'Content-Type': 'application/x-x509-ca-cert',
            'Content-Disposition': 'attachment; filename=CubeReader-development-ca.crt',
          });
          response.end(bytes);
        })
        .catch(() => {
          if (!response.headersSent)
            response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
          response.end('Unable to read development CA certificate');
        });
      return;
    }
    const upstream = httpRequest(
      {
        host: '127.0.0.1',
        port: apiPort,
        method: request.method,
        path: request.url,
        headers: { ...request.headers, 'x-forwarded-proto': 'https' },
      },
      (incoming) => {
        response.writeHead(incoming.statusCode ?? 502, incoming.headers);
        incoming.pipe(response);
      },
    );
    upstream.on('error', () => {
      if (!response.headersSent)
        response.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('CubeReader API is not ready');
    });
    request.on('close', () => {
      if (!request.complete) upstream.destroy();
    });
    request.pipe(upstream);
  },
);
server.requestTimeout = 660_000;
function stop() {
  if (stopping) return;
  stopping = true;
  server.close();
  server.closeAllConnections();
  child.kill('SIGTERM');
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
child.on('error', (error) => {
  process.stderr.write(`${error.message}\n`);
  stop();
  process.exitCode = 1;
});
child.on('exit', (code) => {
  if (!stopping) {
    process.exitCode = code ?? 1;
    stop();
  }
  if (ephemeral)
    void rm(dataDir, { recursive: true, force: true }).catch(() => {
      process.stderr.write('Could not remove the temporary test data directory\n');
    });
});
server.on('error', (error) => {
  process.stderr.write(`${error.message}\n`);
  stop();
  process.exitCode = 1;
});
const listenHost =
  host === '[::1]' ? '::1' : ['localhost', '127.0.0.1'].includes(host) ? '127.0.0.1' : '0.0.0.0';
server.listen(port, listenHost, () =>
  process.stdout.write(`CubeReader HTTPS preview: ${origin}\nLocal CA certificate: ${caCert}\n`),
);
