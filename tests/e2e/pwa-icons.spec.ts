import { test as base, expect, chromium, firefox, webkit } from '@playwright/test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { login } from '../helpers/reader';

// As in downloads.spec.ts, use a persistent profile for WebKit's offline storage.
const test = base.extend({
  context: async ({ browserName, baseURL }, use, info) => {
    const profile = await mkdtemp(path.join(tmpdir(), 'cubereader-icon-'));
    const context = await { chromium, firefox, webkit }[browserName].launchPersistentContext(
      profile,
      {
        baseURL: baseURL!,
        ignoreHTTPSErrors: true,
        viewport: info.project.use.viewport ?? { width: 1280, height: 900 },
        ...(browserName === 'webkit' ? { isMobile: true, hasTouch: true } : {}),
        ...(browserName === 'chromium' ? { args: ['--ignore-certificate-errors'] } : {}),
      },
    );
    try {
      await use(context);
    } finally {
      await context.close();
      await rm(profile, { recursive: true, force: true });
    }
  },
});

test('installed worker returns image bytes for icon requests online and offline', async ({
  page,
  context,
  browserName,
}) => {
  await login(page);
  await expect
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
    .toBe(true);
  const iconHref = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href');
  expect(iconHref).toBeTruthy();
  const icon = iconHref!;
  const expectedHash = createHash('sha256')
    .update(await readFile('icons/AppIcon.appiconset/icon-60@3x.png'))
    .digest('hex');
  const readIcon = (offline: boolean) =>
    page.evaluate(
      async ({ url, readFromCache }) => {
        const response = readFromCache
          ? await caches.match(url, { ignoreSearch: true })
          : await fetch(url, { cache: 'default' });
        if (!response) throw new Error('PWA icon was not available in the service worker cache');
        const bytes = await response.arrayBuffer();
        return {
          status: response.status,
          type: response.headers.get('content-type'),
          bytes: Array.from(new Uint8Array(bytes).slice(0, 8)),
          hash: Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
            .map((byte) => byte.toString(16).padStart(2, '0'))
            .join(''),
        };
      },
      { url: icon, readFromCache: offline && browserName === 'webkit' },
    );
  for (const offline of [false, true]) {
    await context.setOffline(offline);
    const response = await test.step(
      offline ? 'offline icon navigation' : 'online icon navigation',
      () => readIcon(offline),
    );
    expect(response.status).toBe(200);
    expect(response.type).toMatch(/^image\/png/);
    expect(response.bytes).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(response.hash).toBe(expectedHash);
  }
});
