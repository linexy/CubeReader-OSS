import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { WikipediaLookup, WikipediaMode } from '../../packages/shared/src';
import { APP_CSP, createApplication } from '../../apps/server/src/app';
import { readConfig } from '../../apps/server/src/config';
import { AppError } from '../../apps/server/src/utils/errors';

const { lookup } = vi.hoisted(() => ({
  lookup:
    vi.fn<(query: string, mode: WikipediaMode, signal: AbortSignal) => Promise<WikipediaLookup>>(),
}));

vi.mock('../../apps/server/src/dictionary/Wikipedia', () => ({
  Wikipedia: class {
    lookup = lookup;
  },
}));

const origin = 'https://reader.test';
const password = 'wikipedia-api-test-only';
const network = vi.fn<typeof fetch>();
let directory: string;
let cookie: string;
let application: Awaited<ReturnType<typeof createApplication>>;

beforeEach(async () => {
  lookup.mockReset().mockImplementation(async (query) => ({ kind: 'missing', query }));
  network.mockReset().mockImplementation(async () => {
    throw new Error('Wikipedia HTTP boundary tests must not access the network');
  });
  vi.stubGlobal('fetch', network);
  directory = await mkdtemp(path.join(tmpdir(), 'cubereader-wikipedia-api-'));
  application = await createApplication(
    readConfig({
      NODE_ENV: 'production',
      APP_ORIGIN: origin,
      DATA_DIR: directory,
      APP_PASSWORD: password,
      SESSION_SECRET: randomBytes(48).toString('base64url'),
      LOG_LEVEL: 'silent',
    }),
    { maintenanceTimer: false },
  );
  const response = await application.app.request('/api/v1/auth/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  expect(response.status).toBe(200);
  cookie = response.headers.get('set-cookie')!.split(';')[0]!;
});

afterEach(async () => {
  try {
    await application?.close();
    await rm(directory, { recursive: true, force: true });
    expect(network).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});

function request(value?: string, mode?: string, signal?: AbortSignal): Request {
  const url = new URL('/api/v1/wikipedia', origin);
  if (value !== undefined) url.searchParams.set('q', value);
  if (mode !== undefined) url.searchParams.set('mode', mode);
  return new Request(url, {
    headers: { Cookie: cookie },
    ...(signal ? { signal } : {}),
  });
}

function expectPrivateResponse(response: Response): void {
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(response.headers.get('content-security-policy')).toBe(APP_CSP);
  expect(response.headers.get('content-security-policy')).toContain("connect-src 'self';");
  expect(response.headers.get('content-security-policy')).not.toContain('wikipedia.org');
}

function unavailable(): AppError {
  return new AppError('WIKIPEDIA_UNAVAILABLE', 503, '维基百科暂不可用，请稍后重试');
}

describe('authenticated Wikipedia HTTP boundary', () => {
  it('authenticates before query validation or starting a lookup', async () => {
    for (const route of ['/api/v1/wikipedia?q=Earth', '/api/v1/wikipedia?mode=invalid']) {
      const response = await application.app.request(route);
      expect(response.status).toBe(401);
      expect((await response.json()).error.code).toBe('AUTH_REQUIRED');
      expectPrivateResponse(response);
    }
    expect(
      (await application.app.request('/api/v1/wikipedia?q=Earth', { method: 'HEAD' })).status,
    ).toBe(401);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('normalizes a selection, defaults to lookup and keeps the library unchanged', async () => {
    const result: WikipediaLookup = {
      kind: 'article',
      query: '地球',
      article: {
        title: '地球',
        extract: '这是用于 HTTP 边界验证的合成摘要。',
        url: 'https://zh.wikipedia.org/wiki/%E5%9C%B0%E7%90%83',
        redirectedFrom: null,
      },
    };
    lookup.mockResolvedValueOnce(result);
    const assertWritable = vi.spyOn(application.storage, 'assertWritable');
    const metadata = application.repository.metadata();
    const library = application.repository.bootstrap();
    const incoming = request('　地球\n');
    const response = await application.app.request(incoming);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: result });
    expectPrivateResponse(response);
    expect(lookup).toHaveBeenCalledExactlyOnceWith('地球', 'lookup', incoming.signal);
    expect(assertWritable).not.toHaveBeenCalled();
    expect(application.repository.metadata()).toEqual(metadata);
    expect(application.repository.bootstrap()).toEqual(library);
  });

  it('passes an explicit search through once and leaves candidate selection to the reader', async () => {
    const result: WikipediaLookup = {
      kind: 'choices',
      query: '水星',
      reason: 'search',
      choices: [
        { title: '水星', url: 'https://zh.wikipedia.org/wiki/%E6%B0%B4%E6%98%9F' },
        { title: '水星计划', url: 'https://zh.wikipedia.org/wiki/Mercury_program' },
      ],
    };
    lookup.mockResolvedValueOnce(result);
    const incoming = request(' 水星 ', 'search');
    const response = await application.app.request(incoming);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: result });
    expect(lookup).toHaveBeenCalledExactlyOnceWith('水星', 'search', incoming.signal);
    expectPrivateResponse(response);
  });

  it('preserves candidate title punctuation and supports complete titles beyond the selection limit', async () => {
    for (const title of ['苹果 (电影)', '真的是这样吗？', '𠮷'.repeat(256)]) {
      const incoming = request('　' + title + '\n');
      const response = await application.app.request(incoming);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ data: { kind: 'missing', query: title } });
      expect(lookup).toHaveBeenLastCalledWith(title, 'lookup', incoming.signal);
    }
    expect(lookup).toHaveBeenCalledTimes(3);
  });

  it('rejects invalid selections or modes before reaching the external service', async () => {
    for (const [value, mode] of [
      [undefined, undefined],
      ['', 'lookup'],
      ['「」……？！', undefined],
      ['𠮷'.repeat(257), undefined],
      [' '.repeat(4096) + '地球', undefined],
      ['地球|月球', undefined],
      ['地球\u001f月球', undefined],
      ['地球', 'invalid'],
      ['地球', ''],
    ]) {
      const response = await application.app.request(request(value, mode));
      expect(response.status).toBe(400);
      expect((await response.json()).error.code).toBe('VALIDATION_ERROR');
      expectPrivateResponse(response);
    }
    expect(lookup).not.toHaveBeenCalled();
  });

  it('distinguishes no article from a network failure without disabling book storage', async () => {
    const markUnavailable = vi.spyOn(application.storage, 'markUnavailable');
    const metadata = application.repository.metadata();
    const missing = await application.app.request(request('未收录测试词'));
    expect(missing.status).toBe(200);
    expect(await missing.json()).toEqual({ data: { kind: 'missing', query: '未收录测试词' } });
    expectPrivateResponse(missing);

    lookup.mockRejectedValueOnce(unavailable());
    const failure = await application.app.request(request('地球'));
    expect(failure.status).toBe(503);
    expect(await failure.json()).toEqual({
      error: {
        code: 'WIKIPEDIA_UNAVAILABLE',
        message: '维基百科暂不可用，请稍后重试',
        details: null,
      },
    });
    expectPrivateResponse(failure);
    expect(markUnavailable).not.toHaveBeenCalled();
    await expect(application.storage.assertWritable()).resolves.toBeUndefined();
    expect(application.repository.metadata()).toEqual(metadata);
    const books = await application.app.request('/api/v1/books', { headers: { Cookie: cookie } });
    expect(books.status).toBe(200);
    expect(await books.json()).toEqual({ data: [] });
    const health = await application.app.request('/api/v1/health');
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({
      data: { status: 'ok', database: 'ok', storage: 'ok' },
    });
    expect((await application.app.request(request('地球'))).status).toBe(200);
  });

  it('does not disclose unexpected upstream exception details', async () => {
    lookup.mockRejectedValueOnce(
      new Error('Transport failed for https://private-upstream.test/?q=private-selection'),
    );
    const response = await application.app.request(request('地球'));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: { code: 'INTERNAL_ERROR', message: '服务器暂时无法完成请求', details: null },
    });
    expectPrivateResponse(response);
  });

  it('remains queryable while book storage is already unavailable for writes', async () => {
    application.storage.markUnavailable();
    await expect(application.storage.assertWritable()).rejects.toMatchObject({
      code: 'STORAGE_UNAVAILABLE',
    });
    const assertWritable = vi.spyOn(application.storage, 'assertWritable');
    const incoming = request('地球');
    const response = await application.app.request(incoming);
    expect(response.status).toBe(200);
    expect(lookup).toHaveBeenCalledExactlyOnceWith('地球', 'lookup', incoming.signal);
    expect(assertWritable).not.toHaveBeenCalled();
  });

  it('propagates cancellation after the service has started handling the request', async () => {
    const controller = new AbortController();
    const incoming = request('地球', 'search', controller.signal);
    let started!: () => void;
    const serviceStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    lookup.mockImplementationOnce(
      (_query, _mode, signal) =>
        new Promise((_, reject) => {
          started();
          signal.addEventListener('abort', () => reject(unavailable()), { once: true });
        }),
    );
    const pending = application.app.request(incoming);
    await serviceStarted;
    controller.abort('reader-closed');
    const response = await pending;

    expect(lookup).toHaveBeenCalledExactlyOnceWith('地球', 'search', incoming.signal);
    expect(incoming.signal.aborted).toBe(true);
    expect(incoming.signal.reason).toBe('reader-closed');
    expect(response.status).toBe(503);
    expect((await response.json()).error.code).toBe('WIKIPEDIA_UNAVAILABLE');
  });

  it('preserves an already cancelled signal for the service to reject without fetching', async () => {
    const controller = new AbortController();
    controller.abort('selection-changed');
    const incoming = request('地球', undefined, controller.signal);
    lookup.mockImplementationOnce(async (_query, _mode, signal) => {
      if (signal.aborted) throw unavailable();
      throw new Error('The request cancellation signal was lost');
    });

    // Hono's in-process request helper still dispatches aborted Requests; the service owns aborts.
    const response = await application.app.request(incoming);
    expect(lookup).toHaveBeenCalledExactlyOnceWith('地球', 'lookup', incoming.signal);
    expect(incoming.signal.reason).toBe('selection-changed');
    expect(response.status).toBe(503);
    expect((await response.json()).error.code).toBe('WIKIPEDIA_UNAVAILABLE');
  });
});
