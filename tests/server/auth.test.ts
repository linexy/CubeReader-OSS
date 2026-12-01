import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApplication } from '../../apps/server/src/app';
import { readConfig } from '../../apps/server/src/config';
import { makeEpub } from '../helpers/epub';

const origin = 'https://reader.test';
const password = 'integration-test-only';
let directory: string;
let application: Awaited<ReturnType<typeof createApplication>>;
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'cubereader-auth-'));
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
});
afterEach(async () => {
  await application?.close();
  await rm(directory, { recursive: true, force: true });
});
const login = (value = password, extra: Record<string, string> = {}) =>
  application.app.request('/api/v1/auth/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', ...extra },
    body: JSON.stringify({ password: value }),
  });

describe('production authentication at the HTTP boundary', () => {
  it('prevents proxy transformations of integrity-pinned offline resources', async () => {
    for (const route of [
      '/',
      '/index.html',
      '/sw.js',
      '/manifest.webmanifest',
      '/assets/font.woff2',
    ]) {
      const response = await application.app.request(route);
      expect(response.headers.get('cache-control')).toContain('no-transform');
    }
    expect((await application.app.request('/api/v1/health')).headers.get('cache-control')).toBe(
      'private, no-store',
    );
  });
  it('keeps health public but protects book resources, HEAD and bootstrap', async () => {
    expect((await application.app.request('/api/v1/health')).status).toBe(200);
    for (const route of [
      '/api/v1/bootstrap',
      '/api/v1/books',
      '/api/v1/books/' + randomUUID() + '/file',
    ]) {
      const response = await application.app.request(route, {
        headers: { Range: 'bytes=0-9', 'If-None-Match': '*' },
      });
      expect(response.status).toBe(401);
      expect(response.headers.get('cache-control')).toContain('no-store');
      expect((await response.json()).error.code).toBe('AUTH_REQUIRED');
    }
    expect(
      (await application.app.request('/api/v1/books/' + randomUUID() + '/file', { method: 'HEAD' }))
        .status,
    ).toBe(401);
  });
  it('issues a secure fixed-lifetime cookie, rejects forged tokens and revokes on logout', async () => {
    const response = await login();
    expect(response.status).toBe(200);
    const setCookie = response.headers.get('set-cookie')!;
    expect(setCookie).toMatch(/^__Host-reader_session=/);
    for (const attribute of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/', 'Max-Age=604800'])
      expect(setCookie).toContain(attribute);
    expect(setCookie).not.toMatch(/Domain=/i);
    const cookie = setCookie.split(';')[0]!;
    const status = (await response.json()).data;
    expect(status).toMatchObject({ enabled: true, authenticated: true });
    expect(status).not.toHaveProperty('token');
    expect(
      (await application.app.request('/api/v1/bootstrap', { headers: { Cookie: cookie } })).status,
    ).toBe(200);
    expect(
      (await application.app.request('/api/v1/bootstrap', { headers: { Cookie: cookie + 'x' } }))
        .status,
    ).toBe(401);
    const logout = await application.app.request('/api/v1/auth/logout', {
      method: 'POST',
      headers: { Origin: origin, Cookie: cookie },
    });
    expect(logout.status).toBe(200);
    expect(logout.headers.get('set-cookie')).toContain('Max-Age=0');
    expect(
      (await application.app.request('/api/v1/bootstrap', { headers: { Cookie: cookie } })).status,
    ).toBe(401);
  });
  it('checks authentication before conditional and Range resource responses', async () => {
    const cookie = (await login()).headers.get('set-cookie')!.split(';')[0]!;
    const form = new FormData();
    form.set('file', new File([Uint8Array.from(makeEpub()).buffer], 'auth.epub'));
    const imported = await application.app.request('/api/v1/books', {
      method: 'POST',
      body: form,
      headers: {
        Origin: origin,
        Cookie: cookie,
        'X-Sync-Epoch': application.repository.metadata().syncEpoch,
      },
    });
    expect(imported.status).toBe(201);
    const id = (await imported.json()).data.id;
    const resource = '/api/v1/books/' + id + '/file';
    const online = await application.app.request(resource, {
      headers: { Cookie: cookie, Range: 'bytes=0-9' },
    });
    expect(online.status).toBe(206);
    const etag = online.headers.get('etag')!;
    await online.arrayBuffer();
    application.auth.logout(cookie.slice(cookie.indexOf('=') + 1));
    expect(
      (
        await application.app.request(resource, {
          headers: { Cookie: cookie, Range: 'bytes=0-9', 'If-None-Match': etag },
        })
      ).status,
    ).toBe(401);
  });
  it('rejects untrusted Origins and bounded/invalid JSON before login', async () => {
    for (const supplied of ['', 'https://elsewhere.test', origin + '/'])
      expect((await login(password, { Origin: supplied })).status).toBe(403);
    for (const [body, type, status] of [
      ['{', 'application/json', 400],
      [JSON.stringify({ password, unexpected: true }), 'application/json', 400],
      [JSON.stringify({ password }), 'text/plain', 400],
      [JSON.stringify({ password: 'a'.repeat(5000) }), 'application/json', 413],
    ] as const) {
      const response = await application.app.request('/api/v1/auth/login', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': type },
        body,
      });
      expect(response.status).toBe(status);
      expect((await response.json()).error.code).toBe('VALIDATION_ERROR');
    }
  });
  it('rate limits failures and does not trust a forged proxy IP header', async () => {
    for (let i = 0; i < 5; i++)
      expect((await login('wrong', { 'X-Forwarded-For': '192.0.2.' + i })).status).toBe(401);
    const blocked = await login(password, { 'X-Forwarded-For': '198.51.100.1' });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await blocked.json()).error.code).toBe('AUTH_RATE_LIMITED');
  });
});
