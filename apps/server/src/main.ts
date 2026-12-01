import { serve } from '@hono/node-server';
import { createApplication } from './app';
import { readConfig } from './config';
import { createLogger } from './utils/logger';

const config = readConfig();
if (process.env.READER_DATA_LOCK_HELD !== '1')
  throw new Error('Start CubeReader with the data-lock launcher or the Docker entrypoint');
const log = createLogger(config.logLevel);
const application = await createApplication(config);
const server = serve(
  { fetch: application.app.fetch, port: config.port, hostname: config.bindHost },
  () =>
    log('info', 'server.ready', {
      port: config.port,
      auth: config.password ? 'enabled' : 'disabled',
    }),
);
if ('keepAliveTimeout' in server) {
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
}
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  const uploadsStopped = application.beginShutdown();
  const drained = new Promise<void>((resolve) => server.close(() => resolve()));
  if ('closeIdleConnections' in server) server.closeIdleConnections();
  const timeout = setTimeout(() => {
    if ('closeAllConnections' in server) server.closeAllConnections();
  }, 10_000);
  try {
    await Promise.all([uploadsStopped, drained]);
    await application.close();
    log('info', 'server.stopped');
  } catch {
    process.exitCode = 1;
    log('error', 'server.shutdown_failed');
  } finally {
    clearTimeout(timeout);
  }
}
process.once('SIGTERM', () => {
  void stop();
});
process.once('SIGINT', () => {
  void stop();
});
