import { afterEach, expect, it, vi } from 'vitest';
import { api, ConnectionError } from '../../apps/web/src/api/client';
import type { SyncRequest } from '../../packages/shared/src';

const request = (): SyncRequest => ({
  protocolVersion: 1,
  syncEpoch: crypto.randomUUID(),
  deviceId: crypto.randomUUID(),
  lastServerSeq: 0,
  mutations: [],
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('treats a sync deadline as a retryable connection failure', async () => {
  const deadline = new AbortController();
  const lease = new AbortController();
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (_url, options) => {
      deadline.abort(new DOMException('Request timed out', 'TimeoutError'));
      options?.signal?.throwIfAborted();
      throw new Error('Expected the request deadline to abort fetch');
    }),
  );
  await expect(api.sync(request(), lease.signal)).rejects.toBeInstanceOf(ConnectionError);
  expect(lease.signal.aborted).toBe(false);
});

it('preserves explicit cancellation rather than treating it as a failed network request', async () => {
  const lease = new AbortController();
  const cancellation = new DOMException('Sync lease lost', 'AbortError');
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (_url, options) => {
      lease.abort(cancellation);
      options?.signal?.throwIfAborted();
      throw new Error('Expected lease cancellation to abort fetch');
    }),
  );
  await expect(api.sync(request(), lease.signal)).rejects.toBe(cancellation);
});

it('retries a response stream that disconnects after the server sends headers', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new TypeError('Connection closed before the response body arrived'));
            },
          }),
          { status: 200 },
        ),
    ),
  );
  await expect(api.sync(request(), new AbortController().signal)).rejects.toBeInstanceOf(
    ConnectionError,
  );
});
