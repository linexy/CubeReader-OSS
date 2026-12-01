import { expect, chromium, firefox, webkit } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test as base } from '../helpers/isolatedTest';
import { login, upload, showReaderControls } from '../helpers/reader';

// Match the persistent storage used by a normal browser/PWA. WebKit's private contexts
// reject IDB Blob writes; that best-effort fallback cannot prove a persisted-cover reload.
const test = base.extend({
  context: async ({ browserName, baseURL }, use) => {
    const profile = await mkdtemp(path.join(tmpdir(), 'cubereader-experience-'));
    const context = await { chromium, firefox, webkit }[browserName].launchPersistentContext(
      profile,
      {
        baseURL: baseURL!,
        ignoreHTTPSErrors: true,
        serviceWorkers: 'block',
        viewport: { width: 375, height: 812 },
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

test('reader menu overlays the page without moving its position label', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await login(page);
  await upload(page);
  await page.getByRole('link', { name: '开始阅读', exact: true }).click();
  await expect(page.locator('.reader-screen')).toHaveAttribute('data-reader-ready', 'true');
  const position = page.locator('.reader-page-position');
  const before = await position.boundingBox();
  const host = await page.getByTestId('reader-host').boundingBox();
  await showReaderControls(page);
  const after = await position.boundingBox();
  console.log('menu position', { before, after });
  expect(after).toEqual(before);
  expect(await page.getByTestId('reader-host').boundingBox()).toEqual(host);
  const rail = await page.locator('.reader-rail').boundingBox();
  expect(after!.y).toBeGreaterThan(rail!.y);
  await page.screenshot({ path: 'output/playwright/experience-menu.png' });
});

test('cached shelf restores decoded covers during connection checks and expired sessions without requests', async ({
  page,
  context,
}) => {
  await login(page);
  const title = await upload(page);
  await page.goto('/');
  const cover = page.getByRole('img', { name: `${title}的封面`, exact: true });
  await expect(cover).toBeVisible();
  const decoded = () =>
    cover.evaluate(async (node) => {
      const image = node as HTMLImageElement;
      await image.decode();
      return image.naturalWidth;
    });
  expect(await decoded()).toBeGreaterThan(0);
  let coverRequests = 0;
  page.on('request', (request) => {
    if (/\/api\/v1\/books\/[^/]+\/cover$/.test(request.url())) coverRequests++;
  });
  // This suite blocks SW, so routing really removes the network cover fallback.
  await page.route('**/api/v1/books/*/cover', (route) => route.abort());
  await page.addInitScript(() => {
    const start = performance.now();
    const samples = { hint: false, coverMs: 0 };
    Object.assign(window, { experienceSamples: samples });
    const inspect = () => {
      if (document.body?.textContent?.includes('导入、修改和删除书籍需要连接服务器。'))
        samples.hint = true;
      const image = document.querySelector<HTMLImageElement>('.book-cover img');
      if (!samples.coverMs && image?.complete && image.naturalWidth > 0)
        samples.coverMs = performance.now() - start;
    };
    new MutationObserver(inspect).observe(document, { childList: true, subtree: true });
    document.addEventListener('load', inspect, true);
  });
  await page.route('**/api/v1/auth/status', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1200));
    await route.continue();
  });
  await page.reload();
  await expect(cover).toBeVisible();
  expect(await decoded()).toBeGreaterThan(0);
  const cold = await page.evaluate(
    () =>
      (window as unknown as { experienceSamples: { hint: boolean; coverMs: number } })
        .experienceSamples,
  );
  console.log('connection check', cold);
  await page
    .getByRole('navigation', { name: '移动导航' })
    .getByRole('link', { name: '我的', exact: true })
    .click();
  const warm = await page.evaluate(async () => {
    const start = performance.now();
    let flashes = 0;
    const observer = new MutationObserver(() => {
      if (document.body.textContent?.includes('正在读取此设备的书架')) flashes++;
    });
    observer.observe(document.body, { childList: true, subtree: true });
    (document.querySelector('.mobile-nav a[href="/"]') as HTMLAnchorElement).click();
    let image: HTMLImageElement | null;
    do {
      await new Promise(requestAnimationFrame);
      image = document.querySelector<HTMLImageElement>('.book-cover img');
    } while (!image?.complete || image.naturalWidth === 0);
    await image.decode();
    observer.disconnect();
    return { flashes, coverMs: performance.now() - start };
  });
  console.log('shelf return', warm);
  expect(cold.hint).toBe(false);
  expect(cold.coverMs).toBeGreaterThan(0);
  expect(cold.coverMs).toBeLessThan(1000);
  expect(warm.flashes).toBe(0);
  expect(await decoded()).toBeGreaterThan(0);
  expect(coverRequests).toBe(0);
  await page.unroute('**/api/v1/auth/status');
  await context.clearCookies();
  const authStatus = page.waitForResponse((response) =>
    response.url().endsWith('/api/v1/auth/status'),
  );
  await page.reload();
  expect((await (await authStatus).json()).data.authenticated).toBe(false);
  await expect(page.getByRole('button', { name: '导入 EPUB', exact: true })).toBeDisabled();
  await expect(cover).toBeVisible();
  expect(await decoded()).toBeGreaterThan(0);
  expect(coverRequests).toBe(0);
  await page.screenshot({ path: 'output/playwright/experience-shelf.png' });
});

test('repairs an undecodable saved cover once and keeps the repaired image after a network-blocked reload', async ({
  page,
}) => {
  await login(page);
  const title = await upload(page);
  const bookId = new URL(page.url()).pathname.split('/').pop()!;
  await page.goto('/');
  const cover = page.getByRole('img', { name: `${title}的封面`, exact: true });
  const decoded = () =>
    cover.evaluate(async (node) => {
      const image = node as HTMLImageElement;
      await image.decode();
      return image.naturalWidth;
    });
  await expect(cover).toBeVisible();
  expect(await decoded()).toBeGreaterThan(0);

  const damaged = await page.evaluate(
    (id) =>
      new Promise<{ type: string; size: number }>((resolve, reject) => {
        const open = indexedDB.open('ReaderLocalDB');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('bookCovers', 'readwrite');
          const store = tx.objectStore('bookCovers');
          let result: { type: string; size: number };
          const read = store.index('bookId').get(id);
          read.onsuccess = () => {
            const saved = read.result;
            if (!(saved?.blob instanceof Blob) || !saved.blob.size) {
              tx.abort();
              return;
            }
            // Preserve identity, MIME type and a readable non-empty Blob so that the actual
            // <img> decode failure, rather than repository metadata validation, triggers repair.
            const blob = new Blob(['This is not a decodable image.'], { type: saved.blob.type });
            result = { type: blob.type, size: blob.size };
            store.put({ ...saved, blob });
          };
          tx.oncomplete = () => {
            db.close();
            resolve(result);
          };
          tx.onerror = tx.onabort = () => {
            db.close();
            reject(tx.error ?? new Error('A saved cover is required before corrupting it'));
          };
        };
      }),
    bookId,
  );
  expect(damaged.type).toBe('image/webp');
  expect(damaged.size).toBeGreaterThan(0);

  let coverRequests = 0;
  page.on('request', (request) => {
    if (/\/api\/v1\/books\/[^/]+\/cover$/.test(request.url())) coverRequests++;
  });
  await page.addInitScript(() => {
    Object.assign(window, { coverDecodeErrors: 0 });
    document.addEventListener(
      'error',
      (event) => {
        if (event.target instanceof HTMLImageElement && event.target.closest('.book-cover'))
          (window as unknown as { coverDecodeErrors: number }).coverDecodeErrors++;
      },
      true,
    );
  });
  await page.reload();
  await expect.poll(() => decoded().catch(() => 0)).toBeGreaterThan(0);
  expect(
    await page.evaluate(
      () => (window as unknown as { coverDecodeErrors: number }).coverDecodeErrors,
    ),
  ).toBe(1);
  expect(coverRequests).toBe(1);

  // A full reload drops both React Query caches. Only the repaired IndexedDB image can decode
  // after this route blocks the real cover endpoint (the fixture already disables SW).
  await page.route('**/api/v1/books/*/cover', (route) => route.abort());
  await page.reload();
  await expect(cover).toBeVisible();
  expect(await decoded()).toBeGreaterThan(0);
  expect(
    await page.evaluate(
      () => (window as unknown as { coverDecodeErrors: number }).coverDecodeErrors,
    ),
  ).toBe(0);
  expect(coverRequests).toBe(1);
});
