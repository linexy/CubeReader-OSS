import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('../../apps/web/node_modules/workbox-core', () => ({
  cacheNames: { precache: 'update-test-shell' },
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
  vi.useFakeTimers();
  vi.stubGlobal('__BUILD_ID__', 'update-test');
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function worker() {
  const first = { id: 'first-window', postMessage: vi.fn() };
  const second = { id: 'new-window', postMessage: vi.fn() };
  const matchAll = vi.fn(async () => [first]);
  const skipWaiting = vi.fn(async () => {});
  const scope = Object.assign(new EventTarget(), {
    __WB_MANIFEST: [],
    location: { origin: 'https://reader.test' },
    clients: { matchAll },
    skipWaiting,
  });
  vi.stubGlobal('self', scope);
  await import('../../apps/web/src/pwa/sw');
  const send = (data: object, source = first) => {
    let completion: Promise<unknown> | undefined;
    scope.dispatchEvent(
      Object.assign(new Event('message'), {
        data,
        source,
        ports: [],
        waitUntil: (promise: Promise<unknown>) => {
          completion = promise;
        },
      }),
    );
    return completion;
  };
  return { first, second, matchAll, skipWaiting, send };
}

it('prepares exactly the window snapshot whose acknowledgements it will require', async () => {
  const { first, second, matchAll, send } = await worker();
  matchAll.mockResolvedValueOnce([first]).mockResolvedValue([first, second]);
  await send({ type: 'REQUEST_UPDATE', requestId: 'snapshot' });
  expect(first.postMessage).toHaveBeenCalledWith({
    type: 'PREPARE_UPDATE',
    requestId: 'snapshot',
  });
  expect(second.postMessage).not.toHaveBeenCalled();
  expect(matchAll).toHaveBeenCalledTimes(1);
});

it('blocks activation if a new window appeared before the last acknowledgement', async () => {
  const { first, second, matchAll, skipWaiting, send } = await worker();
  await send({ type: 'REQUEST_UPDATE', requestId: 'new-window' });
  matchAll.mockResolvedValue([first, second]);
  await send({ type: 'UPDATE_ACK', requestId: 'new-window', ok: false }, second);
  await send({ type: 'UPDATE_ACK', requestId: 'new-window', ok: true }, first);
  expect(skipWaiting).not.toHaveBeenCalled();
  for (const client of [first, second])
    expect(client.postMessage).toHaveBeenCalledWith({
      type: 'UPDATE_BLOCKED',
      requestId: 'new-window',
    });
  // The user can retry once both windows are available and approve that same attempt.
  await send({ type: 'REQUEST_UPDATE', requestId: 'retry' });
  await send({ type: 'UPDATE_ACK', requestId: 'retry', ok: true }, first);
  expect(skipWaiting).not.toHaveBeenCalled();
  await send({ type: 'UPDATE_ACK', requestId: 'retry', ok: true }, second);
  expect(skipWaiting).toHaveBeenCalledOnce();
});

it('activates once only after every known window approves and the final client check succeeds', async () => {
  const { first, second, matchAll, skipWaiting, send } = await worker();
  matchAll.mockResolvedValue([first, second]);
  await send({ type: 'REQUEST_UPDATE', requestId: 'approved' });
  await send({ type: 'UPDATE_ACK', requestId: 'approved', ok: true }, first);
  expect(skipWaiting).not.toHaveBeenCalled();
  await send({ type: 'UPDATE_ACK', requestId: 'approved', ok: true }, second);
  expect(skipWaiting).toHaveBeenCalledOnce();
  await send({ type: 'UPDATE_ACK', requestId: 'approved', ok: true }, second);
  expect(skipWaiting).toHaveBeenCalledOnce();
});

it('does not let a delayed final client check interfere with a newer preparation', async () => {
  const { first, second, matchAll, skipWaiting, send } = await worker();
  await send({ type: 'REQUEST_UPDATE', requestId: 'expired' });
  let resolve!: (clients: (typeof first)[]) => void;
  matchAll.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const oldAcknowledgement = send({ type: 'UPDATE_ACK', requestId: 'expired', ok: true });
  // The first attempt expires while its final clients.matchAll is in flight.
  await vi.advanceTimersByTimeAsync(8001);
  await send({ type: 'REQUEST_UPDATE', requestId: 'current' });
  expect(first.postMessage).toHaveBeenCalledWith({ type: 'PREPARE_UPDATE', requestId: 'current' });
  resolve([first, second]);
  await oldAcknowledgement;
  expect(skipWaiting).not.toHaveBeenCalled();
  expect(first.postMessage).not.toHaveBeenCalledWith({
    type: 'UPDATE_BLOCKED',
    requestId: 'current',
  });
  await send({ type: 'UPDATE_ACK', requestId: 'current', ok: true });
  expect(skipWaiting).toHaveBeenCalledOnce();
});
