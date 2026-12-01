import {
  test,
  expect,
  chromium,
  firefox,
  webkit,
  type Page,
  type BrowserContext,
} from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { makeEpub } from '../helpers/epub';
import { startPreview } from '../helpers/preview';
import { showReaderControls, waitForReader } from '../helpers/reader';

async function disconnectNetwork(
  context: BrowserContext,
  browserName: string,
  stopServer: () => Promise<void>,
) {
  // Actually remove the network listener in every engine. WebKit's Inspector
  // offline/routing interception also aborts synthetic SW navigation responses.
  // Reproduction and limits: docs/validation/webkit-offline.md.
  await stopServer();
  if (browserName !== 'webkit') await context.setOffline(true);
}

async function login(page: Page, base = '') {
  await page.goto(`${base}/login?returnTo=%2Fsettings%2Fdevice`);
  await expect(page.getByLabel('书库访问密码')).toBeVisible();
  await page.getByLabel('书库访问密码').fill('cubereader-e2e-only');
  await page.getByRole('button', { name: '登录书库', exact: true }).click();
  await expect(page.getByText('书架已连接到服务器。', { exact: true })).toBeVisible();
}
async function importBook(page: Page, title: string) {
  const file = {
    name: 'fixture.epub',
    mimeType: 'application/epub+zip',
    buffer: Buffer.from(makeEpub({ title })),
  };
  await expect(page.getByRole('button', { name: '导入 EPUB', exact: true })).toBeEnabled();
  await page.getByLabel('选择 EPUB 文件').setInputFiles(file);
  await expect(page.getByRole('link', { name: `查看《${title}》`, exact: true })).toBeVisible();
  return file;
}

async function expectDecodedCover(page: Page, title: string) {
  const cover = page.getByRole('img', { name: `${title}的封面`, exact: true });
  await expect(cover).toBeVisible();
  expect(
    await cover.evaluate(async (node) => {
      const image = node as HTMLImageElement;
      await image.decode();
      return image.naturalWidth;
    }),
  ).toBeGreaterThan(0);
}

test('imports, deduplicates, edits, persists, deletes, and restores the same book', async ({
  page,
}, testInfo) => {
  await login(page);
  await page.goto('/');
  const title = `书架回归 ${testInfo.project.name} ${randomUUID().slice(0, 6)}`;
  const file = await importBook(page, title);
  await page.getByLabel('选择 EPUB 文件').setInputFiles(file);
  await expect(page.getByRole('alert')).toContainText('这本书已经在书架上');
  await page.getByRole('link', { name: `查看《${title}》`, exact: true }).click();
  await waitForReader(page);
  await expect(page.getByRole('link', { name: '返回书籍详情', exact: true })).toHaveCount(0);
  await page.goto(
    new URL(new URL(page.url()).pathname.replace('/read/', '/books/'), page.url()).href,
  );
  const originalUrl = page.url();
  const revised = `${title} · 已整理`;
  await page.getByLabel('书名', { exact: true }).fill(revised);
  await page.getByLabel('作者', { exact: true }).fill('自制书样');
  await page.getByRole('button', { name: '保存修改', exact: true }).click();
  await expect(page.getByText('书籍信息已保存', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('书名', { exact: true })).toHaveValue(revised);
  await page.getByRole('button', { name: '删除书籍', exact: true }).click();
  await page.getByRole('button', { name: '确认删除', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('link', { name: `查看《${revised}》`, exact: true })).toHaveCount(0);
  await page.getByLabel('选择 EPUB 文件').setInputFiles(file);
  await page.getByRole('link', { name: `查看《${revised}》`, exact: true }).click();
  await waitForReader(page);
  await expect(page.getByRole('link', { name: '返回书籍详情', exact: true })).toHaveCount(0);
  await page.goto(
    new URL(new URL(page.url()).pathname.replace('/read/', '/books/'), page.url()).href,
  );
  await expect(page).toHaveURL(originalUrl);
  await expect(page.getByLabel('作者', { exact: true })).toHaveValue('自制书样');
});

test.describe('upload request interception', () => {
  // WebKit can bypass page.route once a service worker controls the page.
  // Scope this to mocked uploads; the offline and PWA tests keep their real worker.
  test.use({ serviceWorkers: 'block' });

  test('shows upload progress and validation failures without inserting a fake book', async ({
    page,
  }) => {
    await login(page);
    await page.goto('/');
    await expect(page.getByRole('button', { name: '导入 EPUB', exact: true })).toBeEnabled();
    await page.getByLabel('选择 EPUB 文件').setInputFiles({
      name: 'broken.epub',
      mimeType: 'application/epub+zip',
      buffer: Buffer.from('not a ZIP'),
    });
    await expect(page.getByRole('alert')).toContainText('EPUB');
    const title = `进度测试 ${randomUUID().slice(0, 6)}`;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    let intercepted = 0;
    await page.route('**/api/v1/books', async (route) => {
      intercepted++;
      await pending;
      // Preserve the browser's multipart stream; WebKit cannot replay File bodies via route.fetch().
      await route.continue();
    });
    const file = {
      name: 'progress.epub',
      mimeType: 'application/epub+zip',
      buffer: Buffer.from(makeEpub({ title })),
    };
    await page.getByLabel('选择 EPUB 文件').setInputFiles(file);
    try {
      await expect.poll(() => intercepted, { message: 'Upload request is held' }).toBe(1);
      const tile = page.getByTestId('importing-book');
      await expect(tile.getByRole('progressbar', { name: '导入进度' })).toBeVisible();
      await expect(tile.getByRole('img', { name: `${title}的封面` })).toBeVisible();
      await expect(tile).toContainText(/导入中|正在完成导入/);
      await expect(page.getByRole('link', { name: `查看《${title}》`, exact: true })).toHaveCount(
        0,
      );
      await expect(page.getByText('正在校验 EPUB 和整理封面…', { exact: true })).toHaveCount(0);
    } finally {
      release();
    }
    await expect(page.getByRole('link', { name: `查看《${title}》`, exact: true })).toBeVisible();
    await expect(page.getByTestId('importing-book')).toHaveCount(0);
  });

  test('cancels an import quietly and replaces its preview when another file is selected', async ({
    page,
  }) => {
    await login(page);
    await page.goto('/');
    await expect(page.getByRole('button', { name: '导入 EPUB', exact: true })).toBeEnabled();
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    let intercepted = 0;
    await page.route('**/api/v1/books', async (route) => {
      intercepted++;
      await pending;
      await route.abort().catch(() => {});
    });
    const title = `取消导入 ${randomUUID().slice(0, 6)}`;
    try {
      await page.getByLabel('选择 EPUB 文件').setInputFiles({
        name: 'cancel.epub',
        mimeType: 'application/epub+zip',
        buffer: Buffer.from(makeEpub({ title })),
      });
      await expect.poll(() => intercepted, { message: 'Upload request is held' }).toBe(1);
      const tile = page.getByTestId('importing-book');
      await expect(tile.getByRole('img', { name: `${title}的封面` })).toBeVisible();
      const cancelled = page.waitForEvent('requestfailed', {
        predicate: (request) =>
          request.url().endsWith('/api/v1/books') && request.method() === 'POST',
      });
      await tile.getByRole('button', { name: '取消导入', exact: true }).click();
      await cancelled;
      await expect(tile).toHaveCount(0);
      await expect(page.getByRole('alert')).toHaveCount(0);
      await expect(page.getByRole('link', { name: `查看《${title}》`, exact: true })).toHaveCount(
        0,
      );
    } finally {
      release();
      if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' });
    }
    const nextTitle = `取消后导入 ${randomUUID().slice(0, 6)}`;
    await importBook(page, nextTitle);
    await expectDecodedCover(page, nextTitle);
    await expect(page.getByRole('img', { name: `${title}的封面` })).toHaveCount(0);
    const snapshot = await (await page.request.get('/api/v1/bootstrap')).json();
    expect(snapshot.data.books.some((book: { title: string }) => book.title === title)).toBe(false);
  });
});

test('keeps metadata offline after the page closes and never caches API responses', async ({
  page,
  context,
  browserName,
}) => {
  const target = await startPreview();
  try {
    await login(page, target.origin);
    await page.goto(target.origin + '/');
    const title = `离线书架 ${randomUUID().slice(0, 6)}`;
    await importBook(page, title);
    await page.goto(target.origin + '/settings/device');
    await expect(page.getByText('已准备好', { exact: true })).toBeVisible();
    const urls = await page.evaluate(async () =>
      (
        await Promise.all(
          (await caches.keys()).map(async (key) =>
            (await (await caches.open(key)).keys()).map((request) => request.url),
          ),
        )
      ).flat(),
    );
    expect(urls.some((url) => new URL(url).pathname.startsWith('/api/'))).toBe(false);
    await disconnectNetwork(context, browserName, target.stop);
    await page.close();
    const cold = await context.newPage();
    await cold.goto(target.origin + '/');
    expect(
      await cold.evaluate(() =>
        fetch('/api/v1/health').then(
          () => false,
          () => true,
        ),
      ),
    ).toBe(true);
    await expect(cold.getByRole('link', { name: `查看《${title}》`, exact: true })).toBeVisible();
    await expect(cold.getByRole('button', { name: '导入 EPUB', exact: true })).toBeDisabled();
    await expect(
      cold.getByText('暂时无法连接服务器，已保存的书架仍可查看', { exact: true }),
    ).toHaveCount(0);
    await expect(
      cold.getByText('导入、修改和删除书籍需要连接服务器。', { exact: true }),
    ).toHaveCount(0);
    await expect(cold.getByRole('button', { name: '重试连接', exact: true })).toHaveCount(0);
    await cold.getByRole('link', { name: `查看《${title}》`, exact: true }).click();
    await showReaderControls(cold);
    await expect(cold.getByRole('link', { name: '返回书籍详情', exact: true })).toHaveCount(0);
    await cold.goto(
      new URL(new URL(cold.url()).pathname.replace('/read/', '/books/'), cold.url()).href,
    );
    await expect(cold.getByLabel('书名', { exact: true })).toBeDisabled();
  } finally {
    await target.dispose();
  }
});

test('renders desktop and 320/375px layouts with CSP, safe metadata, and no horizontal overflow', async ({
  page,
}, testInfo) => {
  await login(page);
  await page.goto('/');
  const title = `<img src="https://invalid.example/x" onerror="window.bookScriptRan=true"> ${randomUUID().slice(0, 4)}`;
  await importBook(page, title);
  const response = await page.request.get('/');
  expect(response.headers()['content-security-policy']).toContain("script-src 'self'");
  expect(await page.evaluate(() => Object.hasOwn(window, 'bookScriptRan'))).toBe(false);
  await page.getByLabel('搜索书名或作者').fill(title.slice(-4));
  await mkdir('output/playwright', { recursive: true });
  for (const width of [1280, 375, 320]) {
    await page.setViewportSize({ width, height: width === 1280 ? 900 : 812 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await page.screenshot({
      path: `output/playwright/${testInfo.project.name}-${width}.png`,
      fullPage: true,
    });
  }
});

test('restores shelf covers after an actual browser process restart while offline', async ({
  browserName,
}, testInfo) => {
  const target = await startPreview();
  const profile = await mkdtemp(path.join(tmpdir(), 'cubereader-browser-'));
  const type = { chromium, firefox, webkit }[browserName];
  const options = {
    ignoreHTTPSErrors: true,
    headless: true,
    viewport: { width: 375, height: 812 },
    ...(browserName === 'webkit' ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}),
    ...(browserName === 'chromium' ? { args: ['--ignore-certificate-errors'] } : {}),
  };
  let context = await type.launchPersistentContext(profile, options);
  try {
    let page = context.pages()[0] ?? (await context.newPage());
    await login(page, target.origin);
    await page.goto(`${target.origin}/`);
    const titles = ['重启后保留的封面一', '重启后保留的封面二'];
    for (const title of titles) {
      await importBook(page, title);
      await expectDecodedCover(page, title);
    }
    await page.goto(`${target.origin}/settings/device`);
    await expect(page.getByText('已准备好', { exact: true })).toBeVisible();
    await context.close();
    context = await type.launchPersistentContext(profile, options);
    await disconnectNetwork(context, browserName, target.stop);
    let coverRequests = 0;
    context.on('request', (request) => {
      if (/\/api\/v1\/books\/[^/]+\/cover$/.test(request.url())) coverRequests++;
    });
    page = context.pages()[0] ?? (await context.newPage());
    await page.goto(`${target.origin}/`);
    expect(
      await page.evaluate(() =>
        fetch('/api/v1/health').then(
          () => false,
          () => true,
        ),
      ),
    ).toBe(true);
    await expect(page.getByRole('heading', { name: /书架/, level: 1 })).toBeVisible();
    await expect(page.getByRole('button', { name: '导入 EPUB', exact: true })).toBeDisabled();
    for (const title of titles) {
      await expect(page.getByRole('link', { name: `查看《${title}》`, exact: true })).toBeVisible();
      await expectDecodedCover(page, title);
    }
    expect(coverRequests).toBe(0);
    await page.screenshot({ path: testInfo.outputPath('pwa-restart-covers.png') });
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
    await target.dispose();
  }
});

async function storedBooks(page: Page) {
  return page.evaluate(
    () =>
      new Promise<Array<{ id: string; title: string }>>((resolve, reject) => {
        const open = indexedDB.open('ReaderLocalDB');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const request = db.transaction('books', 'readonly').objectStore('books').getAll();
          request.onerror = () => {
            db.close();
            reject(request.error);
          };
          request.onsuccess = () => {
            db.close();
            resolve(
              request.result.map((book: { id: string; title: string }) => ({
                id: book.id,
                title: book.title,
              })),
            );
          };
        };
      }),
  );
}

test('explains incomplete offline preparation without removing IndexedDB records', async ({
  page,
  context,
  browserName,
}) => {
  const target = await startPreview();
  try {
    await login(page, target.origin);
    await page.goto(target.origin + '/');
    await importBook(page, '缓存缺失仍保留的书籍');
    await page.goto(target.origin + '/settings/device');
    try {
      await expect(page.getByText('已准备好', { exact: true })).toBeVisible();
    } catch (error) {
      const state = await page.evaluate(async () => ({
        controller: navigator.serviceWorker.controller?.state ?? null,
        registrations: (await navigator.serviceWorker.getRegistrations()).map((registration) => ({
          active: registration.active?.state ?? null,
          installing: registration.installing?.state ?? null,
          waiting: registration.waiting?.state ?? null,
        })),
        caches: await Promise.all(
          (await caches.keys()).map(async (name) => ({
            name,
            entries: (await (await caches.open(name)).keys()).length,
          })),
        ),
      }));
      throw new Error(
        `${String(error)}\nOffline preparation diagnostics: ${JSON.stringify(state)}`,
        { cause: error },
      );
    }
    const before = await storedBooks(page);
    expect(before).toHaveLength(1);
    const removed = await page.evaluate(async () => {
      for (const name of await caches.keys()) {
        const cache = await caches.open(name);
        const script = (await cache.keys()).find((request) =>
          new URL(request.url).pathname.endsWith('.js'),
        );
        if (script) return cache.delete(script);
      }
      return false;
    });
    expect(removed).toBe(true);
    await disconnectNetwork(context, browserName, target.stop);
    await page.reload();
    await expect(page.getByRole('heading', { name: '需要联网准备书架' })).toBeVisible();
    expect(await storedBooks(page)).toEqual(before);
  } finally {
    await target.dispose();
  }
});
