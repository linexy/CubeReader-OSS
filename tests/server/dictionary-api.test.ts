import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DictionaryLookupSchema, type DictionaryLookup } from '../../packages/shared/src';
import { createApplication } from '../../apps/server/src/app';
import { readConfig } from '../../apps/server/src/config';
import { AppError } from '../../apps/server/src/utils/errors';

const { lookup } = vi.hoisted(() => ({
  lookup: vi.fn<(query: string) => Promise<DictionaryLookup>>(),
}));

vi.mock('../../apps/server/src/dictionary/LocalDictionary', () => ({
  LocalDictionary: class {
    lookup = lookup;
  },
}));

const origin = 'https://reader.test';
const password = 'dictionary-api-test-only';
let directory: string;
let cookie: string;
let application: Awaited<ReturnType<typeof createApplication>>;

beforeEach(async () => {
  lookup.mockReset().mockImplementation(async (query) => ({
    query,
    source: 'HTTP 测试词典',
    entries: [],
  }));
  directory = await mkdtemp(path.join(tmpdir(), 'cubereader-dictionary-api-'));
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
  vi.restoreAllMocks();
  await application?.close();
  await rm(directory, { recursive: true, force: true });
});

function query(value?: string) {
  const route =
    '/api/v1/dictionary' + (value === undefined ? '' : '?q=' + encodeURIComponent(value));
  return application.app.request(route, { headers: { Cookie: cookie } });
}

describe('authenticated local dictionary HTTP boundary', () => {
  it('requires a session before validating a query or reading the dictionary', async () => {
    for (const route of [
      '/api/v1/dictionary?q=' + encodeURIComponent('行'),
      '/api/v1/dictionary',
    ]) {
      const response = await application.app.request(route);
      expect(response.status).toBe(401);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect((await response.json()).error.code).toBe('AUTH_REQUIRED');
    }
    expect(
      (await application.app.request('/api/v1/dictionary?q=x', { method: 'HEAD' })).status,
    ).toBe(401);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('normalizes selected punctuation and returns pronunciation groups as a read-only request', async () => {
    const result: DictionaryLookup = {
      query: '行',
      source: 'HTTP 测试词典',
      entries: [
        { headword: '行', pinyin: 'xíng', definitions: ['测试义项甲。'] },
        { headword: '行', pinyin: 'háng', definitions: ['测试义项乙。'] },
      ],
    };
    lookup.mockResolvedValueOnce(result);
    const assertWritable = vi.spyOn(application.storage, 'assertWritable');
    const metadata = application.repository.metadata();
    const response = await query('　「行」。\n');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const body = await response.json();
    expect(body).toEqual({ data: result });
    expect(DictionaryLookupSchema.parse(body.data)).toEqual(result);
    expect(lookup).toHaveBeenCalledOnce();
    expect(lookup).toHaveBeenCalledWith('行');
    expect(assertWritable).not.toHaveBeenCalled();
    expect(application.repository.metadata()).toEqual(metadata);
  });

  it('rejects empty, punctuation-only and oversized selections before reading the dictionary', async () => {
    for (const value of [
      undefined,
      '',
      ' \n　',
      '「」……？！',
      '字'.repeat(65),
      '𠮷'.repeat(65),
      ' '.repeat(4096) + '字',
    ]) {
      const response = await query(value);
      expect(response.status).toBe(400);
      expect((await response.json()).error.code).toBe('VALIDATION_ERROR');
    }
    expect(lookup).not.toHaveBeenCalled();
  });

  it('accepts 64 supplementary characters and distinguishes an absent entry from a failure', async () => {
    const word = '𠮷'.repeat(64);
    const response = await query('「' + word + '」');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: { query: word, source: 'HTTP 测试词典', entries: [] },
    });
    expect(lookup).toHaveBeenCalledOnce();
    expect(lookup).toHaveBeenCalledWith(word);
  });

  it('keeps dictionary failures local and preserves their error codes', async () => {
    const markUnavailable = vi.spyOn(application.storage, 'markUnavailable');
    for (const [code, status, message] of [
      ['DICTIONARY_UNAVAILABLE', 503, '测试词典暂不可用'],
      ['DICTIONARY_INVALID', 422, '测试词典格式无效'],
    ] as const) {
      lookup.mockRejectedValueOnce(new AppError(code, status, message));
      const response = await query('行');
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({ error: { code, message, details: null } });
      expect(markUnavailable).not.toHaveBeenCalled();
      await expect(application.storage.assertWritable()).resolves.toBeUndefined();
      const books = await application.app.request('/api/v1/books', { headers: { Cookie: cookie } });
      expect(books.status).toBe(200);
      expect(await books.json()).toEqual({ data: [] });
      const health = await application.app.request('/api/v1/health');
      expect(health.status).toBe(200);
      expect(await health.json()).toEqual({
        data: { status: 'ok', database: 'ok', storage: 'ok' },
      });
    }
    expect((await query('行')).status).toBe(200);
  });

  it('does not expose unexpected reader exception details to the client', async () => {
    lookup.mockRejectedValueOnce(new Error('Invalid record at /private/dictionary-fixture.mdx'));
    const response = await query('行');
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: { code: 'INTERNAL_ERROR', message: '服务器暂时无法完成请求', details: null },
    });
    expect((await query('行')).status).toBe(200);
  });

  it('remains readable while book storage is marked unavailable for writes', async () => {
    application.storage.markUnavailable();
    await expect(application.storage.assertWritable()).rejects.toMatchObject({
      code: 'STORAGE_UNAVAILABLE',
    });
    const assertWritable = vi.spyOn(application.storage, 'assertWritable');
    expect((await query('行')).status).toBe(200);
    expect(lookup).toHaveBeenCalledWith('行');
    expect(assertWritable).not.toHaveBeenCalled();
  });
});
