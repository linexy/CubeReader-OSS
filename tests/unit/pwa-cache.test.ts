import { createHash, webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('../../apps/web/node_modules/workbox-core', () => ({
  cacheNames: { precache: 'test-shell' },
  setCacheNameDetails: vi.fn(),
}));
vi.mock('../../apps/web/node_modules/workbox-precaching', () => ({
  precache: vi.fn(),
  addRoute: vi.fn(),
  createHandlerBoundToURL: () => vi.fn(),
  getCacheKeyForURL: (url: string) => url,
}));
vi.mock('../../apps/web/node_modules/workbox-routing', () => ({ registerRoute: vi.fn() }));

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('__BUILD_ID__', 'cache-test');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function worker() {
  const data = new Map<string, string>([['index.html', 'shell']]);
  for (let index = 0; index < 12; index++)
    data.set('assets/fonts/subset-' + index + '.woff2', 'font-' + index);
  const manifest = [...data].map(([url, content]) => ({
    url,
    revision: 'same-build',
    integrity: 'sha256-' + createHash('sha256').update(content).digest('base64'),
  }));
  const digest = vi.fn((algorithm: string, content: BufferSource) =>
    webcrypto.subtle.digest(algorithm, content as Uint8Array<ArrayBuffer>),
  );
  vi.stubGlobal('crypto', { subtle: { digest } });
  const cache = {
    match: vi.fn(async (key: string) =>
      data.has(key) ? new Response(data.get(key), { status: 200 }) : undefined,
    ),
  };
  vi.stubGlobal('caches', { open: vi.fn(async () => cache) });
  const scope = Object.assign(new EventTarget(), {
    __WB_MANIFEST: manifest,
    location: { origin: 'https://reader.test' },
  });
  vi.stubGlobal('self', scope);
  await import('../../apps/web/src/pwa/sw');
  const send = (message: object) => {
    let completion: Promise<unknown> | undefined;
    const postMessage = vi.fn();
    scope.dispatchEvent(
      Object.assign(new Event('message'), {
        data: message,
        ports: [{ postMessage }],
        source: { id: 'client-one' },
        waitUntil: (promise: Promise<unknown>) => {
          completion = promise;
        },
      }),
    );
    return { completion, postMessage };
  };
  return { data, digest, cache, send };
}

it('checks presence without reading or hashing bodies and still detects missing resources', async () => {
  const { send, digest, data } = await worker();
  const check = send({ type: 'CHECK_SHELL', verifyBytes: false });
  await check.completion;
  expect(check.postMessage).toHaveBeenCalledWith({
    buildId: 'cache-test',
    ready: true,
    fontsReady: true,
  });
  expect(digest).not.toHaveBeenCalled();
  data.delete('assets/fonts/subset-0.woff2');
  const missing = send({ type: 'CHECK_SHELL', verifyBytes: false });
  await missing.completion;
  expect(missing.postMessage).toHaveBeenCalledWith({
    buildId: 'cache-test',
    ready: true,
    fontsReady: false,
  });
  expect(digest).not.toHaveBeenCalled();
});

it('keeps full integrity checks for manual and older clients and detects corrupt cached bytes', async () => {
  const { send, digest, data } = await worker();
  const intact = send({ type: 'CHECK_SHELL' });
  await intact.completion;
  expect(intact.postMessage).toHaveBeenCalledWith({
    buildId: 'cache-test',
    ready: true,
    fontsReady: true,
  });
  expect(digest).toHaveBeenCalledTimes(13);
  data.set('assets/fonts/subset-0.woff2', 'corrupted');
  const corrupt = send({ type: 'CHECK_SHELL', verifyBytes: true });
  await corrupt.completion;
  expect(corrupt.postMessage).toHaveBeenCalledWith({
    buildId: 'cache-test',
    ready: true,
    fontsReady: false,
  });
});

it('bounds body verification concurrency and stops queued work when the client cancels', async () => {
  const { send, digest } = await worker();
  const hash = digest.getMockImplementation()!;
  let active = 0;
  let peak = 0;
  digest.mockImplementation(async (...args) => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const result = await hash(...args);
    active--;
    return result;
  });
  const complete = send({ type: 'CHECK_SHELL', verifyBytes: true, checkId: 'complete' });
  await complete.completion;
  expect(digest).toHaveBeenCalledTimes(13);
  expect(peak).toBeLessThanOrEqual(4);
  digest.mockClear();
  const cancelled = send({ type: 'CHECK_SHELL', verifyBytes: true, checkId: 'cancelled' });
  await vi.waitFor(() => expect(digest).toHaveBeenCalled(), { interval: 1 });
  send({ type: 'CANCEL_SHELL_CHECK', checkId: 'cancelled' });
  await cancelled.completion;
  expect(digest.mock.calls.length).toBeLessThan(13);
  expect(cancelled.postMessage).not.toHaveBeenCalledWith(
    expect.objectContaining({ ready: true, fontsReady: true }),
  );
});
