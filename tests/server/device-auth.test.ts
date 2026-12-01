import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApplication } from '../../apps/server/src/app';
import { readConfig } from '../../apps/server/src/config';
import { makeEpub } from '../helpers/epub';

const origin = 'https://reader.test';
const password = 'device-auth-test-password';

describe('persistent device Bearer token authentication', () => {
  let directory: string;
  let secret: string;
  let application: Awaited<ReturnType<typeof createApplication>>;

  const boot = async (pwd = password) => {
    application = await createApplication(
      readConfig({
        NODE_ENV: 'production',
        APP_ORIGIN: origin,
        DATA_DIR: directory,
        APP_PASSWORD: pwd,
        PROGRESS_SYNC_TOKEN: secret.slice(0, 36),
        SESSION_SECRET: pwd ? secret : '',
        LOG_LEVEL: 'silent',
      }),
      { maintenanceTimer: false },
    );
  };

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'cubereader-device-auth-'));
    secret = randomBytes(48).toString('base64url');
    await boot();
  });

  afterEach(async () => {
    await application?.close();
    await rm(directory, { recursive: true, force: true });
  });

  it('scopes the Android progress token to progress exchange', async () => {
    const token = secret.slice(0, 36);
    const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
    const post = (authorization: string) =>
      application.app.request('/api/v1/progress', {
        method: 'POST',
        headers: { ...headers, Authorization: authorization },
        body: 'null',
      });
    expect((await post('Bearer invalid')).status).toBe(401);
    expect((await post(headers.Authorization)).status).toBe(200);
    expect((await application.app.request('/api/v1/bootstrap', { headers })).status).toBe(401);
  });

  it('issues persistent Bearer tokens that survive server restart and authenticate mutating endpoints without Origin', async () => {
    const deviceId = randomUUID();
    const res = await application.app.request('/api/v1/auth/tokens', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password, deviceId, deviceName: 'Pixel 9 Pro' }),
    });
    expect(res.status).toBe(200);
    const issued = (await res.json()).data;
    expect(issued.enabled).toBe(true);
    expect(issued.authenticated).toBe(true);
    expect(issued.token).toMatch(/^cr_/);
    expect(typeof issued.tokenId).toBe('string');
    expect(issued.expiresAt).toBeGreaterThan(Date.now());

    const authHeader = { Authorization: `Bearer ${issued.token}` };
    expect(
      (await application.app.request('/api/v1/auth/status', { headers: authHeader })).status,
    ).toBe(200);
    expect(
      (await (await application.app.request('/api/v1/auth/status', { headers: authHeader })).json())
        .data.authenticated,
    ).toBe(true);

    // Upload a book without Origin header using Bearer token
    const form = new FormData();
    form.set('file', new File([Uint8Array.from(makeEpub()).buffer], 'android.epub'));
    const uploaded = await application.app.request('/api/v1/books', {
      method: 'POST',
      headers: {
        ...authHeader,
        'X-Sync-Epoch': application.repository.metadata().syncEpoch,
      },
      body: form,
    });
    expect(uploaded.status).toBe(201);

    // Simulate server restart: token must still work
    await application.close();
    await boot();

    const bootstrap = await application.app.request('/api/v1/bootstrap', { headers: authHeader });
    expect(bootstrap.status).toBe(200);
    expect((await bootstrap.json()).data.books).toHaveLength(1);

    // Revoke token and verify 401 AUTH_REQUIRED (not 403 ORIGIN_NOT_ALLOWED)
    const revoke = await application.app.request('/api/v1/auth/tokens/revoke', {
      method: 'POST',
      headers: authHeader,
    });
    expect(revoke.status).toBe(200);
    expect((await revoke.json()).data).toEqual({ revoked: true });

    const afterRevokeSync = await application.app.request('/api/v1/sync', {
      method: 'POST',
      headers: { ...authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        protocolVersion: 1,
        syncEpoch: application.repository.metadata().syncEpoch,
        deviceId,
        lastServerSeq: 0,
        mutations: [],
      }),
    });
    expect(afterRevokeSync.status).toBe(401);
    expect((await afterRevokeSync.json()).error.code).toBe('AUTH_REQUIRED');
  });

  it('rejects cross-origin browser requests even on token endpoints and rate limits failures', async () => {
    const deviceId = randomUUID();
    const evil = await application.app.request('/api/v1/auth/tokens', {
      method: 'POST',
      headers: { Origin: 'https://evil.test', 'Content-Type': 'application/json' },
      body: JSON.stringify({ password, deviceId }),
    });
    expect(evil.status).toBe(403);
    expect((await evil.json()).error.code).toBe('ORIGIN_NOT_ALLOWED');

    for (let i = 0; i < 5; i++) {
      const bad = await application.app.request('/api/v1/auth/tokens', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'wrong', deviceId }),
      });
      expect(bad.status).toBe(401);
    }
    const limited = await application.app.request('/api/v1/auth/tokens', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password, deviceId }),
    });
    expect(limited.status).toBe(429);
    expect((await limited.json()).error.code).toBe('AUTH_RATE_LIMITED');
  });

  it('supports passwordless servers for Android client requests', async () => {
    await application.close();
    await boot('');
    const deviceId = randomUUID();
    const res = await application.app.request('/api/v1/auth/tokens', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: '', deviceId }),
    });
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({
      enabled: false,
      authenticated: true,
      token: null,
      tokenId: null,
      expiresAt: null,
    });

    const sync = await application.app.request('/api/v1/sync', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CubeReader-Client': 'android',
      },
      body: JSON.stringify({
        protocolVersion: 1,
        syncEpoch: application.repository.metadata().syncEpoch,
        deviceId,
        lastServerSeq: 0,
        mutations: [],
      }),
    });
    expect(sync.status).toBe(200);
  });
});
