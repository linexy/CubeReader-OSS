import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:https';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

async function availablePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test port allocated');
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return address.port;
}
function health(origin: string): Promise<boolean> {
  return new Promise((resolve) => {
    const req = request(
      origin + '/api/v1/health',
      { rejectUnauthorized: false, timeout: 500 },
      (response) => {
        response.resume();
        resolve(response.statusCode === 200);
      },
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => req.destroy());
    req.end();
  });
}

/** Each offline test owns its listener and data. Stopping it cannot affect other tests or previews. */
export async function startPreview() {
  const port = await availablePort();
  let apiPort = await availablePort();
  while (apiPort === port) apiPort = await availablePort();
  const dataDir = await mkdtemp(path.join(tmpdir(), 'cubereader-offline-'));
  const origin = 'https://localhost:' + port;
  const child = spawn(
    process.execPath,
    ['scripts/https-preview.mjs', '--port', String(port), '--api-port', String(apiPort)],
    {
      stdio: ['ignore', 'ignore', 'pipe'],
      env: {
        ...process.env,
        DATA_DIR: dataDir,
        APP_PASSWORD: 'cubereader-e2e-only',
        SESSION_SECRET: randomBytes(48).toString('base64url'),
        LOG_LEVEL: 'silent',
      },
    },
  );
  let stderr = '';
  let ended = false;
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + String(chunk)).slice(-4000);
  });
  const exited = new Promise<void>((resolve) => {
    child.once('exit', () => {
      ended = true;
      resolve();
    });
    child.once('error', (error) => {
      stderr += error.message;
      ended = true;
      resolve();
    });
  });
  let stopping: Promise<void> | undefined;
  const stop = () =>
    (stopping ??= (async () => {
      if (ended) return;
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      await exited;
      clearTimeout(timer);
      if (await health(origin)) throw new Error('Offline test listener is still reachable');
    })());
  const dispose = async () => {
    await stop();
    await rm(dataDir, { recursive: true, force: true });
  };
  try {
    const deadline = Date.now() + 15_000;
    while (!(await health(origin))) {
      if (ended || Date.now() >= deadline)
        throw new Error('Test preview failed to start: ' + stderr);
      await delay(100);
    }
  } catch (error) {
    await dispose();
    throw error;
  }
  return { origin, dataDir, stop, dispose };
}
