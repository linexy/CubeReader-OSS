import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  AnnotationPatchSchema,
  canonicalJson,
  EntityIdSchema,
  normalizeQuote,
  SyncRequestSchema,
  TitleSchema,
  UpdateBookRequestSchema,
} from '../../packages/shared/src';
import { readConfig } from '../../apps/server/src/config';
import { AuthService } from '../../apps/server/src/services/AuthService';
import { AppError } from '../../apps/server/src/utils/errors';
import { parseRange } from '../../apps/server/src/api/resources';

describe('strict shared contracts', () => {
  it('distinguishes clearing a note from leaving it untouched', () => {
    expect(AnnotationPatchSchema.parse({ note: null })).toEqual({ note: null });
    expect(AnnotationPatchSchema.parse({ color: '#abcdef' })).toEqual({ color: '#abcdef' });
    expect(AnnotationPatchSchema.safeParse({}).success).toBe(false);
    expect(AnnotationPatchSchema.safeParse({ note: undefined }).success).toBe(false);
    expect(AnnotationPatchSchema.safeParse({ revision: 9, note: 'x' }).success).toBe(false);
    expect(AnnotationPatchSchema.safeParse({ color: 'url(https://bad.example/)' }).success).toBe(
      false,
    );
  });
  it('counts Unicode code points, validates UUID v4, and rejects server fields in edits', () => {
    expect(TitleSchema.parse(`  ${'📚'.repeat(512)} `)).toHaveLength(1024);
    expect(TitleSchema.safeParse('📚'.repeat(513)).success).toBe(false);
    expect(UpdateBookRequestSchema.safeParse({ baseRevision: 1, title: '  ' }).success).toBe(false);
    expect(
      UpdateBookRequestSchema.safeParse({ baseRevision: 1, title: '书名', filePath: '/tmp/book' })
        .success,
    ).toBe(false);
    expect(EntityIdSchema.safeParse('00000000-0000-1000-8000-000000000000').success).toBe(false);
  });
  it('rejects duplicate entities and invalid mutation envelopes before any writes', () => {
    const mutation = {
      mutationId: randomUUID(),
      baseRevision: 0,
      clientUpdatedAt: 0,
      entityType: 'reading_state',
      entityId: randomUUID(),
      operation: 'upsert',
      payload: { cfi: 'epubcfi(/6/2!/4/2)', chapterHref: null, sectionIndex: 0, progress: 0.2 },
    };
    const request = {
      protocolVersion: 1,
      syncEpoch: randomUUID(),
      deviceId: randomUUID(),
      lastServerSeq: 0,
      mutations: [mutation],
    };
    expect(SyncRequestSchema.safeParse(request).success).toBe(true);
    expect(
      SyncRequestSchema.safeParse({
        ...request,
        mutations: [mutation, { ...mutation, mutationId: randomUUID() }],
      }).success,
    ).toBe(false);
    expect(
      SyncRequestSchema.safeParse({
        ...request,
        mutations: [{ ...mutation, clientUpdatedAt: Infinity }],
      }).success,
    ).toBe(false);
    expect(SyncRequestSchema.safeParse({ ...request, protocolVersion: 2 }).success).toBe(false);
  });
  it('uses deterministic canonical JSON and whitespace-normalized quotes', () => {
    expect(canonicalJson({ b: [2, { z: null, a: '中' }], a: 1 })).toBe(
      canonicalJson({ a: 1, b: [2, { a: '中', z: null }] }),
    );
    expect(() => canonicalJson({ value: NaN })).toThrow();
    expect(normalizeQuote('  月光\n\t落在　纸页 📖  ')).toBe('月光 落在 纸页 📖');
  });
});

describe('configuration and session boundaries', () => {
  const development = {
    NODE_ENV: 'development',
    APP_ORIGIN: 'http://localhost:5173',
    DATA_DIR: './data',
  };
  it('requires an explicit origin and accepts HTTP only on development loopback', () => {
    expect(() => readConfig({})).toThrow('APP_ORIGIN');
    for (const origin of [
      'https://reader.test/path',
      'https://reader.test?x=1',
      'https://user:pass@reader.test',
      'https://reader.test,https://other.test',
      'null',
    ])
      expect(() => readConfig({ ...development, APP_ORIGIN: origin })).toThrow();
    expect(() => readConfig({ ...development, APP_ORIGIN: 'http://192.168.1.2:5173' })).toThrow(
      'HTTPS',
    );
    expect(() => readConfig({ ...development, NODE_ENV: 'production' })).toThrow('HTTPS');
    expect(readConfig(development).origin).toBe('http://localhost:5173');
  });
  it('rejects bad resource budgets and placeholder session secrets', () => {
    for (const value of ['', '-1', '1.5', 'Infinity', '3mb'])
      expect(() => readConfig({ ...development, MAX_UPLOAD_MB: value })).toThrow();
    expect(() =>
      readConfig({ ...development, ZIP_MAX_XML_MB: '8', ZIP_MAX_ENTRY_MB: '4' }),
    ).toThrow('XML <= entry');
    expect(() =>
      readConfig({
        ...development,
        APP_PASSWORD: 'test-password',
        SESSION_SECRET: 'replace-with-a-random-secret-1234567890',
      }),
    ).toThrow('SESSION_SECRET');
    expect(() =>
      readConfig({ ...development, APP_PASSWORD: 'test-password', SESSION_SECRET: 'a'.repeat(64) }),
    ).toThrow('SESSION_SECRET');
  });
  it('keeps MiMo TTS optional and trims the server-only API key', () => {
    expect(readConfig(development).mimoApiKey).toBeNull();
    expect(readConfig({ ...development, MIMO_API_KEY: '  ' }).mimoApiKey).toBeNull();
    expect(readConfig({ ...development, MIMO_API_KEY: '  sk-private  ' }).mimoApiKey).toBe(
      'sk-private',
    );
  });
  it('expires absolutely, revokes on logout/restart, and caps sessions at 50', () => {
    let now = 1_000;
    const config = readConfig({
      ...development,
      APP_PASSWORD: 'fixture-password',
      SESSION_SECRET: '0123456789abcdef'.repeat(4),
    });
    const auth = new AuthService(config, () => now);
    const first = auth.login('fixture-password', 'ip').token!;
    expect(auth.status(first).authenticated).toBe(true);
    expect(auth.status(`${first}tampered`).authenticated).toBe(false);
    now += 7 * 86400_000;
    expect(auth.status(first).authenticated).toBe(false);
    const token = auth.login('fixture-password', 'ip').token!;
    auth.logout(token);
    expect(auth.status(token).authenticated).toBe(false);
    const oldest = auth.login('fixture-password', 'ip').token!;
    for (let i = 0; i < 50; i++) {
      now++;
      auth.login('fixture-password', 'ip');
    }
    expect(auth.status(oldest).authenticated).toBe(false);
    const last = auth.login('fixture-password', 'ip').token!;
    expect(new AuthService(config).status(last).authenticated).toBe(false);
  });
  it('limits failures by source and globally without resetting on successful login', () => {
    const config = readConfig({
      ...development,
      APP_PASSWORD: 'fixture-password',
      SESSION_SECRET: '0123456789abcdef'.repeat(4),
    });
    const auth = new AuthService(config);
    for (let i = 0; i < 5; i++) expect(() => auth.login('bad', 'ip')).toThrow('密码');
    try {
      auth.login('fixture-password', 'ip');
      throw new Error('Expected rate limit');
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe('AUTH_RATE_LIMITED');
    }
    for (let i = 0; i < 15; i++) {
      expect(() => auth.login('bad', `ip${i}`)).toThrow('密码');
    }
    expect(() => auth.login('fixture-password', 'another-ip')).toThrow('尝试次数');
  });
});

describe('byte ranges', () => {
  it('handles full, open-ended, suffix, and bounded ranges', () => {
    expect(parseRange('bytes=2-5', 10)).toEqual({ start: 2, end: 5 });
    expect(parseRange('bytes=7-', 10)).toEqual({ start: 7, end: 9 });
    expect(parseRange('bytes=-4', 10)).toEqual({ start: 6, end: 9 });
    expect(parseRange('bytes=0-900', 10)).toEqual({ start: 0, end: 9 });
    expect(parseRange('bytes=0-1,4-5', 10)).toBe('full');
    for (const range of [
      'bytes=-0',
      'bytes=9-2',
      'bytes=10-',
      'bytes=-',
      'items=0-1',
      'bytes=99999999999999999999-',
    ])
      expect(parseRange(range, 10)).toBe('invalid');
  });
});
