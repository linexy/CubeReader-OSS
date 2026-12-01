import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer, type Server } from 'node:https';
import { request as httpRequest } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const execute = promisify(execFile);
const image = process.env.CUBEREADER_TEST_IMAGE || 'cubereader:m8-dev';
const testEnv = { ...process.env };
for (const key of [
  'APP_ORIGIN',
  'APP_PASSWORD',
  'SESSION_SECRET',
  'DATA_DIR',
  'NODE_ENV',
  'CUBEREADER_IMAGE',
  'CUBEREADER_DATA_DIR',
  'HOST_PORT',
  'LISTEN_ADDRESS',
  'PUID',
  'PGID',
  'MAX_UPLOAD_MB',
  'ZIP_MAX_ENTRIES',
  'ZIP_MAX_TOTAL_UNCOMPRESSED_MB',
  'ZIP_MAX_ENTRY_MB',
  'ZIP_MAX_XML_MB',
  'COVER_MAX_INPUT_PIXELS',
  'LOG_LEVEL',
])
  delete testEnv[key];
export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}
export async function docker(args: string[], allowFailure = false): Promise<CommandResult> {
  try {
    const result = await execute('docker', args, {
      env: testEnv,
      timeout: 90_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return { code: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const failure = error as Error & { code?: number; stdout?: string; stderr?: string };
    if (!allowFailure)
      throw new Error(
        'Docker ' + args[0] + ' failed: ' + (failure.stderr || failure.message).slice(-4000),
        { cause: error },
      );
    return {
      code: typeof failure.code === 'number' ? failure.code : 1,
      stdout: failure.stdout || '',
      stderr: failure.stderr || '',
    };
  }
}

/** Owns only a uniquely named Compose project, volumes and private test credentials. */
export async function containerFixture() {
  await mkdir('.local', { recursive: true });
  const directory = await mkdtemp(path.resolve('.local/m8-container-'));
  const project = 'cubereader-m8-' + randomUUID().slice(0, 8);
  const backupVolume = project + '-backup';
  const volume = project + '_data';
  const envFile = path.join(directory, 'test.env');
  const override = path.join(directory, 'compose.yml');
  const key = path.join(directory, 'server.key');
  const cert = path.join(directory, 'server.crt');
  await execute('openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-sha256',
    '-nodes',
    '-keyout',
    key,
    '-out',
    cert,
    '-days',
    '1',
    '-subj',
    '/CN=CubeReader container test',
    '-addext',
    'subjectAltName=DNS:localhost,IP:127.0.0.1',
  ]);
  const tls = { key: await readFile(key), cert: await readFile(cert) };
  let apiPort = 0;
  let tunnel: ChildProcess | undefined;
  let tunnelError = '';
  const stopTunnel = async () => {
    const previous = tunnel;
    tunnel = undefined;
    if (!previous || previous.exitCode !== null || previous.signalCode !== null) return;
    const exited = new Promise<void>((resolve) => previous.once('close', () => resolve()));
    previous.kill('SIGTERM');
    const deadline = setTimeout(() => previous.kill('SIGKILL'), 5000);
    try {
      await exited;
    } finally {
      clearTimeout(deadline);
    }
  };
  const connectPort = async (publishedPort: number) => {
    await stopTunnel();
    const sshHost = process.env.CUBEREADER_TEST_SSH_HOST;
    if (!sshHost) return publishedPort;
    const reservation = createTcpServer();
    await new Promise<void>((resolve, reject) => {
      reservation.once('error', reject);
      reservation.listen(0, '127.0.0.1', resolve);
    });
    const address = reservation.address();
    if (!address || typeof address === 'string') throw new Error('No tunnel port assigned');
    await new Promise<void>((resolve) => reservation.close(() => resolve()));
    const sshConfig = process.env.CUBEREADER_TEST_SSH_CONFIG;
    tunnelError = '';
    tunnel = spawn(
      'ssh',
      [
        ...(sshConfig ? ['-F', sshConfig] : []),
        '-o',
        'ControlMaster=no',
        '-o',
        'ControlPath=none',
        '-o',
        'ExitOnForwardFailure=yes',
        '-o',
        'BatchMode=yes',
        '-o',
        'ConnectTimeout=10',
        '-N',
        '-T',
        '-L',
        '127.0.0.1:' + address.port + ':127.0.0.1:' + publishedPort,
        sshHost,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'], env: testEnv },
    );
    tunnel.once('error', (error) => {
      tunnelError = error.message;
    });
    tunnel.stderr!.on('data', (bytes) => {
      tunnelError = (tunnelError + String(bytes)).slice(-2000);
    });
    return address.port;
  };
  let proxy: Server | undefined;
  let port = 0;
  const startProxy = async () => {
    if (proxy) return;
    proxy = createServer(tls, (request, response) => {
      if (!apiPort) {
        response.writeHead(502);
        response.end();
        return;
      }
      const upstream = httpRequest(
        {
          host: '127.0.0.1',
          port: apiPort,
          method: request.method,
          path: request.url,
          headers: request.headers,
        },
        (incoming) => {
          response.writeHead(incoming.statusCode || 502, incoming.headers);
          incoming.pipe(response);
        },
      );
      upstream.on('error', () => {
        if (!response.headersSent) response.writeHead(502);
        response.end();
      });
      request.on('aborted', () => upstream.destroy());
      response.on('close', () => {
        if (!response.writableFinished) upstream.destroy();
      });
      request.pipe(upstream);
    });
    await new Promise<void>((resolve, reject) => {
      proxy!.once('error', reject);
      proxy!.listen(port, '127.0.0.1', resolve);
    });
    const address = proxy.address();
    if (!address || typeof address === 'string') throw new Error('No proxy port assigned');
    port = address.port;
  };
  const stopProxy = async () => {
    if (!proxy) return;
    const previous = proxy;
    proxy = undefined;
    previous.closeAllConnections();
    await new Promise<void>((resolve) => previous.close(() => resolve()));
  };
  await startProxy();
  const origin = 'https://localhost:' + port;
  await writeFile(
    envFile,
    [
      'APP_ORIGIN=' + origin,
      'APP_PASSWORD=cubereader-e2e-only',
      'SESSION_SECRET=' + randomBytes(48).toString('hex'),
      'CUBEREADER_IMAGE=' + image,
      'HOST_PORT=0',
      'LISTEN_ADDRESS=127.0.0.1',
      'PUID=1000',
      'PGID=1000',
      'LOG_LEVEL=info',
    ].join('\n') + '\n',
    { mode: 0o600 },
  );
  await writeFile(
    override,
    [
      'services:',
      '  reader:',
      '    volumes:',
      '      - type: volume',
      '        source: data',
      '        target: /data',
      'volumes:',
      '  data: {}',
    ].join('\n') + '\n',
  );
  const composeArgs = [
    'compose',
    '--project-name',
    project,
    '--env-file',
    envFile,
    '-f',
    path.resolve('docker-compose.yml'),
    '-f',
    override,
  ];
  const compose = (args: string[], allowFailure = false) =>
    docker([...composeArgs, ...args], allowFailure);
  const containerId = async () =>
    (await compose(['ps', '--all', '--quiet', 'reader'])).stdout.trim();
  const start = async () => {
    await compose(['up', '-d', '--no-build', '--wait', '--wait-timeout', '45', 'reader']);
    const mapping = (await compose(['port', 'reader', '8787'])).stdout.trim();
    const publishedPort = Number(mapping.split(':').at(-1));
    if (!publishedPort) throw new Error('No published container port');
    apiPort = await connectPort(publishedPort);
    const deadline = Date.now() + 30_000;
    let lastHealth: string;
    while (true) {
      try {
        const response = await fetch('http://127.0.0.1:' + apiPort + '/api/v1/health', {
          signal: AbortSignal.timeout(1000),
        });
        if (response.ok && (await response.json()).data?.status === 'ok') break;
        lastHealth = 'HTTP ' + response.status;
      } catch (error) {
        lastHealth = error instanceof Error ? error.message : String(error);
      }
      if (Date.now() >= deadline)
        throw new Error(
          'Published container health is not reachable: ' + lastHealth + ' ' + tunnelError,
        );
      await delay(100);
    }
    await startProxy();
  };
  const stop = async () => {
    const result = await compose(['stop', '--timeout', '15', 'reader']);
    await stopTunnel();
    return result;
  };
  const upgrade = async (nextImage: string) => {
    if (nextImage === image) throw new Error('Upgrade requires a different image');
    await stop();
    const config = await readFile(envFile, 'utf8');
    await writeFile(
      envFile,
      config.replace(/^CUBEREADER_IMAGE=.*$/m, 'CUBEREADER_IMAGE=' + nextImage),
      { mode: 0o600 },
    );
    await start();
  };
  let hasBackup = false;
  const backup = async () => {
    await stop();
    await docker(['volume', 'create', '--label', 'cubereader.test=' + project, backupVolume]);
    hasBackup = true;
    await docker([
      'run',
      '--rm',
      '--network',
      'none',
      '--user',
      '0:0',
      '--entrypoint',
      'sh',
      '--mount',
      'type=volume,source=' + volume + ',target=/source,readonly',
      '--mount',
      'type=volume,source=' + backupVolume + ',target=/backup',
      image,
      '-c',
      'test ! -e /backup/reader.db && cp -a /source/. /backup/',
    ]);
  };
  const maintenanceArgs = (args: string[]) => [
    'run',
    '--rm',
    '--no-deps',
    '--volume',
    backupVolume + ':/restore:ro',
    'reader',
    'node',
    '/app/apps/server/dist/maintenance.js',
    ...args,
  ];
  const maintenance = async (args: string[], allowFailure = false) =>
    compose(maintenanceArgs(args), allowFailure);
  const maintenanceJson = async (args: string[]) =>
    JSON.parse((await maintenance(args)).stdout) as {
      status: string;
      restoreId: string;
      syncEpoch: string;
      previous: string;
      validation: {
        annotations: number;
        readingStates: number;
        readingTimeSegments: number;
        verifiedFiles: number;
        serverHeadSeq: number;
      };
    };
  const readData = (script: string) =>
    docker([
      'run',
      '--rm',
      '--network',
      'none',
      '--entrypoint',
      'node',
      '--mount',
      'type=volume,source=' + volume + ',target=/data,readonly',
      image,
      '-e',
      script,
    ]);
  const killRestoreAfterMarker = async (bookId: string) => {
    // Add disposable orphan generations so the real process has a measurable staging window.
    await docker([
      'run',
      '--rm',
      '--network',
      'none',
      '--user',
      '0:0',
      '--entrypoint',
      'node',
      '--mount',
      'type=volume,source=' + backupVolume + ',target=/backup',
      image,
      '-e',
      'const fs=require("node:fs"),crypto=require("node:crypto");' +
        'const bytes=Buffer.alloc(2*1024*1024,7);' +
        'for(let i=0;i<48;i++)fs.writeFileSync("/backup/books/' +
        bookId +
        '/"+crypto.randomUUID()+".epub",bytes);',
    ]);
    const name = project + '-interrupted-restore';
    const args = [
      ...composeArgs,
      'run',
      '--rm',
      '--no-deps',
      '--name',
      name,
      '--volume',
      backupVolume + ':/restore:ro',
      'reader',
      'node',
      '/app/apps/server/dist/maintenance.js',
      'restore',
      '--source',
      '/restore',
    ];
    const child = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'], env: testEnv });
    let output = '';
    let killing: Promise<CommandResult> | undefined;
    const exited = new Promise<number>((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code) => resolve(code ?? 1));
    });
    child.stdout.on('data', (bytes) => {
      output += String(bytes);
    });
    child.stderr.on('data', (bytes) => {
      output += String(bytes);
      if (!killing && output.includes('"phase":"marker"'))
        killing = docker(['kill', '--signal', 'KILL', name]);
    });
    const deadline = setTimeout(() => child.kill('SIGKILL'), 60_000);
    try {
      const code = await exited;
      if (!killing)
        throw new Error(
          'Restore did not reach the interruption checkpoint: ' + output.slice(-2000),
        );
      await killing;
      if (code === 0) throw new Error('Restore unexpectedly completed before interruption');
      const marker = await readData(
        'console.log(require("node:fs").readFileSync("/data/.restore-in-progress.json","utf8"))',
      );
      return JSON.parse(marker.stdout) as { restoreId: string; syncEpoch: string; phase: string };
    } finally {
      clearTimeout(deadline);
      await docker(['rm', '--force', name], true);
    }
  };
  const dispose = async () => {
    await stopProxy();
    await stopTunnel();
    try {
      await compose(['down', '--volumes', '--remove-orphans']);
      if (hasBackup) await docker(['volume', 'rm', backupVolume]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  };
  try {
    await compose(['config', '--quiet']);
    await start();
  } catch (error) {
    await dispose();
    throw error;
  }
  return {
    project,
    origin,
    directory,
    image,
    envFile,
    volume,
    backupVolume,
    compose,
    containerId,
    start,
    stop,
    upgrade,
    startProxy,
    stopProxy,
    backup,
    maintenance,
    maintenanceJson,
    readData,
    killRestoreAfterMarker,
    dispose,
  };
}
