import { expect, chromium, firefox, webkit, type Page } from '@playwright/test';
import { test as base } from '../helpers/isolatedTest';
import { isWebKitNavigationCancellation } from '../helpers/browserErrors';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  nextPage,
  login,
  upload,
  open,
  saved,
  showReaderControls,
  waitForReader,
} from '../helpers/reader';

// WebKit's private contexts cannot reliably persist Blob records; use a real disposable profile.
const test = base.extend({
  context: async ({ browserName, baseURL }, use, info) => {
    const profile = await mkdtemp(path.join(tmpdir(), 'cubereader-m6-'));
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

async function localRecords(page: Page) {
  return page.evaluate(
    () =>
      new Promise<Record<string, unknown[]>>((resolve, reject) => {
        const request = indexedDB.open('ReaderLocalDB');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const names = ['annotations', 'readingStates', 'mutations', 'localRecoveries'];
          const tx = db.transaction(names);
          const data: Record<string, unknown[]> = {};
          for (const name of names) {
            const read = tx.objectStore(name).getAll();
            read.onsuccess = () => {
              data[name] = read.result;
            };
          }
          tx.oncomplete = () => {
            db.close();
            resolve(data);
          };
          tx.onerror = () => {
            db.close();
            reject(tx.error);
          };
        };
      }),
  );
}
async function files(page: Page) {
  return page.evaluate(
    () =>
      new Promise<Array<{ bookId: string; size: number; invalidReason?: string }>>(
        (resolve, reject) => {
          const request = indexedDB.open('ReaderLocalDB');
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const read = db.transaction('bookFiles').objectStore('bookFiles').getAll();
            read.onsuccess = () => {
              db.close();
              resolve(
                read.result.map((file) => ({
                  bookId: file.bookId,
                  size: file.blob?.size ?? 0,
                  invalidReason: file.invalidReason,
                })),
              );
            };
            read.onerror = () => {
              db.close();
              reject(read.error);
            };
          };
        },
      ),
  );
}
async function bookWithNotes(page: Page) {
  const title = await upload(page, {
    body:
      '<p id="offline-note">下载管理需要保留这条摘录。</p>' +
      Array.from(
        { length: 35 },
        (_, i) => `<p>第 ${i + 1} 段，离线阅读时仍能记下想法，稍后继续。</p>`,
      ).join(''),
  });
  const detailUrl = page.url();
  await open(page);
  const frame = page.frames().find((frame) => frame.url().startsWith('blob:'))!;
  await frame.locator('#offline-note').evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    // This helper covers the native annotation path; touch selection is
    // exercised separately by mobile-reader.spec.ts.
    document.documentElement.removeAttribute('data-touch-selection');
    const selection = getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page
    .getByRole('toolbar', { name: '选文操作' })
    .getByRole('button', { name: '高亮', exact: true })
    .click();
  await expect.poll(async () => (await localRecords(page)).annotations?.length).toBe(1);
  await showReaderControls(page);
  await nextPage(page);
  await saved(page);
  await showReaderControls(page);
  await expect(page.getByRole('link', { name: '返回书籍详情', exact: true })).toHaveCount(0);
  await page.goto(
    new URL(new URL(page.url()).pathname.replace('/read/', '/books/'), page.url()).href,
  );
  // The navigation above reconnects already; another reload would cancel that request.
  // A replaced reader document can leave its durable 15-second lease until expiry.
  await expect
    .poll(async () => (await localRecords(page)).mutations?.length, { timeout: 30_000 })
    .toBe(0);
  return { title, detailUrl };
}
async function downloadBook(page: Page) {
  await expect(page.getByRole('button', { name: '下载到设备', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: '下载到设备', exact: true }).click();
  await expect(page.getByRole('button', { name: '删除本地下载', exact: true })).toBeVisible();
}

interface DownloadVerificationProbe {
  epubDigests: number;
  activeWork: number;
  snapshots: number;
  requestedIdle: number;
  cancelledIdle: number;
  readonly pendingIdle: number;
  flushIdle: () => void;
}
type VerificationWindow = typeof window & { downloadVerificationProbe: DownloadVerificationProbe };

async function observeDownloadVerification(page: Page, epubSize: number) {
  await page.addInitScript((size) => {
    if (window !== window.top) return;
    let nextIdle = 0;
    const idle = new Map<number, IdleRequestCallback>();
    const probe: DownloadVerificationProbe = {
      epubDigests: 0,
      activeWork: 0,
      snapshots: 0,
      requestedIdle: 0,
      cancelledIdle: 0,
      get pendingIdle() {
        return idle.size;
      },
      flushIdle: () => {
        const callbacks = [...idle.values()];
        idle.clear();
        for (const callback of callbacks) callback({ didTimeout: false, timeRemaining: () => 50 });
      },
    };
    (window as VerificationWindow).downloadVerificationProbe = probe;
    window.requestIdleCallback = (callback) => {
      probe.requestedIdle++;
      idle.set(++nextIdle, callback);
      return nextIdle;
    };
    window.cancelIdleCallback = (id) => {
      if (idle.delete(id)) probe.cancelledIdle++;
    };
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    crypto.subtle.digest = (...args: Parameters<SubtleCrypto['digest']>) => {
      const input = args[1];
      const bytes = ArrayBuffer.isView(input)
        ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
        : new Uint8Array(input);
      // App-shell/font digests are unrelated; count the actual complete EPUB ZIP only.
      if (bytes.byteLength === size && bytes[0] === 80 && bytes[1] === 75) probe.epubDigests++;
      probe.activeWork++;
      return digest(...args).finally(() => probe.activeWork--);
    };
    const read = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = function () {
      probe.activeWork++;
      return read.call(this).finally(() => probe.activeWork--);
    };
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...args: Parameters<IDBDatabase['transaction']>) {
      const tx = transaction.apply(this, args);
      probe.activeWork++;
      const snapshot =
        tx.mode === 'readonly' &&
        tx.objectStoreNames.length === 3 &&
        ['books', 'bookFiles', 'syncMeta'].every((name) => tx.objectStoreNames.contains(name));
      tx.addEventListener('complete', () => {
        probe.activeWork--;
        if (snapshot) probe.snapshots++;
      });
      tx.addEventListener('abort', () => probe.activeWork--);
      return tx;
    };
  }, epubSize);
}

function downloadVerification(page: Page) {
  return page.evaluate(() => {
    const probe = (window as VerificationWindow).downloadVerificationProbe;
    return {
      digests: probe.epubDigests,
      snapshots: probe.snapshots,
      pending: probe.pendingIdle,
      cancelled: probe.cancelledIdle,
    };
  });
}

async function finishVerificationIdleWork(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const probe = (window as VerificationWindow).downloadVerificationProbe;
        probe.flushIdle();
        // Let promise continuations and the resulting real IDB/Blob work start before sampling.
        await new Promise(requestAnimationFrame);
        return { pending: probe.pendingIdle, active: probe.activeWork };
      }),
    )
    .toEqual({ pending: 0, active: 0 });
}

// WebKit can bypass Playwright routing once a service worker controls the page.
// Hold the real response at the fetch boundary, without replacing its EPUB bytes.
async function pauseBookResponse(page: Page) {
  return page.evaluateHandle(() => {
    const original = window.fetch;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const state = {
      held: 0,
      release,
      restore: () => {
        window.fetch = original;
        release();
      },
    };
    window.fetch = async (...args) => {
      const response = await original.apply(window, args);
      if (!/\/api\/v1\/books\/[^/]+\/file$/.test(new URL(response.url).pathname)) return response;
      const signal = args[1]?.signal;
      state.held++;
      try {
        signal?.throwIfAborted();
        await new Promise<void>((resolve, reject) => {
          const aborted = () => reject(signal?.reason);
          signal?.addEventListener('abort', aborted, { once: true });
          void gate.then(() => {
            signal?.removeEventListener('abort', aborted);
            resolve();
          });
        });
        signal?.throwIfAborted();
        return response;
      } catch (error) {
        await response.body?.cancel().catch(() => {});
        throw error;
      }
    };
    return state;
  });
}

test('cold shelf defers EPUB checks, entering reading cancels idle work and returning reuses verification', async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => {
    if (!isWebKitNavigationCancellation(error, info.project.name, page.url()))
      errors.push(error.message);
  });
  await login(page);
  const firstParagraph = '这本已下载的书可以立即继续阅读。';
  const title = await upload(page, {
    body:
      `<p id="startup-reading">${firstParagraph}</p>` +
      Array.from(
        { length: 24 },
        (_, index) => `<p>第 ${index + 1} 段，保存此刻的阅读位置。</p>`,
      ).join(''),
  });
  await downloadBook(page);
  const downloaded = await files(page);
  expect(downloaded).toHaveLength(1);
  expect(downloaded[0]!.size).toBeGreaterThan(0);
  const cover = page.getByRole('img', { name: `${title}的封面`, exact: true });
  const decodedCover = async () => {
    await expect(cover).toBeVisible();
    expect(
      await cover.evaluate(async (node) => {
        const image = node as HTMLImageElement;
        await image.decode();
        return image.naturalWidth;
      }),
    ).toBeGreaterThan(0);
  };
  await decodedCover();
  let networkReads = 0;
  page.on('request', (request) => {
    if (/\/api\/v1\/books\/[^/]+\/file$/.test(request.url())) networkReads++;
  });
  await observeDownloadVerification(page, downloaded[0]!.size);
  // A new document loses all in-memory verification state but retains the real downloaded Blob.
  await page.goto('/');
  await decodedCover();
  await expect.poll(async () => (await downloadVerification(page)).snapshots).toBeGreaterThan(0);
  await expect.poll(async () => (await downloadVerification(page)).pending).toBeGreaterThan(0);
  const cold = await downloadVerification(page);
  expect(cold.digests).toBe(0);

  await page.getByRole('link', { name: `查看《${title}》`, exact: true }).click();
  await waitForReader(page);
  const frame = page.frames().find((frame) => frame.url().startsWith('blob:'))!;
  await expect(frame.locator('#startup-reading')).toBeVisible();
  await expect(frame.locator('#startup-reading')).toHaveText(firstParagraph);
  await expect.poll(async () => (await downloadVerification(page)).pending).toBe(0);
  const opened = await downloadVerification(page);
  expect(opened.cancelled).toBeGreaterThan(cold.cancelled);
  expect(opened.digests).toBe(1);
  expect(networkReads).toBe(0);

  await page
    .getByRole('link', {
      name: (page.viewportSize()?.width ?? 1280) < 768 ? '返回书架' : '我的书架',
      exact: true,
    })
    .click();
  await decodedCover();
  await expect(page.getByRole('img', { name: '已下载', exact: true })).toBeVisible();
  // Observe the new automatic scan reaching the real database, then drain all held work.
  await expect
    .poll(async () => (await downloadVerification(page)).snapshots)
    .toBeGreaterThan(opened.snapshots);
  await finishVerificationIdleWork(page);
  const returned = await downloadVerification(page);
  expect(returned.digests).toBe(1);

  // Positive control: a fresh document must actually verify once when idle is released.
  await page.reload();
  await decodedCover();
  await expect.poll(async () => (await downloadVerification(page)).pending).toBeGreaterThan(0);
  expect((await downloadVerification(page)).digests).toBe(0);
  await finishVerificationIdleWork(page);
  await expect.poll(async () => (await downloadVerification(page)).digests).toBe(1);
  await decodedCover();
  expect((await files(page))[0]?.invalidReason).toBeUndefined();
  expect(networkReads).toBe(0);
  expect(errors).toEqual([]);
  console.log('download verification', {
    cold,
    opened,
    returned,
    automatic: await downloadVerification(page),
  });
});

test('downloads survive route changes; management is responsive and removal preserves notes and progress', async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => {
    // WebKit reports same-origin sync requests aborted by a full-document navigation
    // as access-control failures. The persistence assertions below still verify the
    // durable result after the next route loads; other page errors remain failures.
    if (isWebKitNavigationCancellation(error, info.project.name, page.url())) return;
    errors.push(error.message);
  });
  await login(page);
  const { title } = await bookWithNotes(page);
  const before = await localRecords(page);
  const response = await pauseBookResponse(page);
  try {
    await page.getByRole('button', { name: '下载到设备', exact: true }).click();
    await expect.poll(() => response.evaluate((state) => state.held)).toBe(1);
    await expect(page.getByRole('progressbar', { name: '下载进度' })).toBeVisible();
    await page.getByRole('link', { name: '管理下载', exact: true }).click();
    await expect(page.getByRole('heading', { name: '下载与离线', exact: true })).toBeVisible();
    await expect(page.getByTestId('download-entry')).toContainText(title);
    await expect(page.getByRole('button', { name: '取消下载', exact: true })).toBeVisible();
  } finally {
    await response.evaluate((state) => state.restore());
    await response.dispose();
  }
  await expect(page.getByText('可离线阅读', { exact: true })).toBeVisible();
  await page.goto('/');
  const card = page.getByTestId('book-grid').locator('article').filter({ hasText: title });
  await expect(card.getByRole('img', { name: '已下载', exact: true })).toBeVisible();
  await expect(card.getByText('已下载', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: `output/playwright/shelf-download-mark-${info.project.name}.png` });
  await page.goto('/downloads');
  await page.getByLabel('搜索下载').fill('不存在的下载');
  await expect(page.getByText('没有找到相关下载', { exact: true })).toBeVisible();
  await page.getByLabel('搜索下载').fill('');
  await page.getByLabel('下载排序').selectOption('size');
  for (const [width, colorScheme] of [
    [1280, 'light'],
    [375, 'dark'],
    [320, 'light'],
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await expect(
      page
        .getByRole('navigation', { name: width < 768 ? '移动导航' : '主导航', exact: true })
        .getByRole('link', { name: '我的', exact: true }),
    ).toHaveAttribute('aria-current', 'page');
    await page.screenshot({
      path: `output/playwright/m6-downloads-${info.project.name}-${width}.png`,
      fullPage: true,
    });
  }
  await page.getByRole('button', { name: '删除本地下载', exact: true }).click();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  expect(await files(page)).toHaveLength(1);
  await page.getByRole('button', { name: '删除本地下载', exact: true }).click();
  await page.getByRole('button', { name: '确认删除本地下载', exact: true }).click();
  await expect(page.getByText('还没有下载的书', { exact: true })).toBeVisible();
  expect(await files(page)).toEqual([]);
  expect(await localRecords(page)).toEqual(before);
  expect(errors).toEqual([]);
});

test('estimated and actual quota failures leave no download marker and keep local notes', async ({
  page,
}) => {
  await login(page);
  await bookWithNotes(page);
  const before = await localRecords(page);
  let requests = 0;
  page.on('request', (request) => {
    if (/\/api\/v1\/books\/[^/]+\/file$/.test(request.url())) requests++;
  });
  // Keep the StorageManager wrapper alive: WebKit can otherwise collect it and
  // lose the instance's method override between injection and the download click.
  const restoreEstimate = await page.evaluateHandle(() => {
    const storage = navigator.storage;
    const descriptor = Object.getOwnPropertyDescriptor(storage, 'estimate');
    Object.defineProperty(storage, 'estimate', {
      configurable: true,
      value: async () => ({ usage: 1024, quota: 1024 }),
    });
    return () => {
      if (descriptor) Object.defineProperty(storage, 'estimate', descriptor);
      else Reflect.deleteProperty(storage, 'estimate');
    };
  });
  try {
    await page.requestGC();
    expect(await page.evaluate(() => navigator.storage.estimate())).toEqual({
      usage: 1024,
      quota: 1024,
    });
    await page.getByRole('button', { name: '下载到设备', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('设备空间不足');
    expect(requests).toBe(0);
    expect(await files(page)).toEqual([]);
  } finally {
    await restoreEstimate.evaluate((restore) => restore());
    await restoreEstimate.dispose();
  }
  const restore = await page.evaluateHandle(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args: Parameters<IDBObjectStore['put']>) {
      if (this.name === 'bookFiles')
        throw new DOMException('Quota injected by M6 test', 'QuotaExceededError');
      return put.apply(this, args);
    };
    return () => {
      IDBObjectStore.prototype.put = put;
    };
  });
  await page.getByRole('button', { name: '重试下载', exact: true }).click();
  await expect.poll(() => requests).toBe(1);
  await expect(page.getByRole('alert')).toContainText('设备空间不足');
  expect(await files(page)).toEqual([]);
  expect(await localRecords(page)).toEqual(before);
  await restore.evaluate((restore) => restore());
  await restore.dispose();
  await page.getByRole('button', { name: '重试下载', exact: true }).click();
  await expect(page.getByRole('button', { name: '删除本地下载', exact: true })).toBeVisible();
  expect(await files(page)).toHaveLength(1);
  expect(await localRecords(page)).toEqual(before);
});

test('cached-resource repair is version-checked and equal-sized corrupt EPUBs keep their notes', async ({
  page,
}) => {
  await login(page);
  await bookWithNotes(page);
  await downloadBook(page);
  const before = await localRecords(page);
  await page.getByRole('link', { name: '管理下载', exact: true }).click();
  await expect(page.getByText('已缓存', { exact: true })).toBeVisible();
  const changed = await page.evaluate(async () => {
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      const font = (await cache.keys()).find((key) => new URL(key.url).pathname.endsWith('.woff2'));
      if (font) {
        await cache.put(font, new Response('invalid font bytes', { status: 200 }));
        return true;
      }
    }
    return false;
  });
  expect(changed).toBe(true);
  await page.getByRole('button', { name: '重新检查', exact: true }).click();
  await expect(page.getByText('可用系统字体', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '准备离线资源', exact: true }).click();
  await expect(page.getByText('已缓存', { exact: true })).toBeVisible();
  expect(await localRecords(page)).toEqual(before);
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('ReaderLocalDB');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction('bookFiles', 'readwrite');
          const store = tx.objectStore('bookFiles');
          const read = store.getAll();
          read.onsuccess = () => {
            const file = read.result[0];
            store.put({ ...file, blob: new Blob([new Uint8Array(file.blob.size)]) });
          };
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => {
            db.close();
            reject(tx.error);
          };
        };
      }),
  );
  await page.reload();
  await expect(page.getByTestId('download-entry')).toContainText('本地文件校验失败');
  await expect(page.getByText('完整下载 0 本', { exact: true })).toBeVisible();
  expect((await files(page))[0]?.invalidReason).toBe('checksum');
  expect(await localRecords(page)).toEqual(before);
  await page.getByRole('button', { name: '重新下载', exact: true }).click();
  await expect(page.getByText('可离线阅读', { exact: true })).toBeVisible();
  expect((await files(page))[0]?.invalidReason).toBeUndefined();
  expect(await localRecords(page)).toEqual(before);
});

test('cancelling an active transfer never turns it into an offline copy', async ({ page }) => {
  await login(page);
  await upload(page);
  const response = await pauseBookResponse(page);
  try {
    await page.getByRole('button', { name: '下载到设备', exact: true }).click();
    await expect.poll(() => response.evaluate((state) => state.held)).toBe(1);
    await expect(page.getByRole('progressbar', { name: '下载进度' })).toBeVisible();
    await page.getByRole('link', { name: '管理下载', exact: true }).click();
    await page.getByRole('button', { name: '取消下载', exact: true }).click();
    await expect(page.getByText('下载已取消', { exact: true })).toBeVisible();
  } finally {
    await response.evaluate((state) => state.restore());
    await response.dispose();
  }
  expect(await files(page)).toEqual([]);
  await page.reload();
  await expect(page.getByText('还没有下载的书', { exact: true })).toBeVisible();
  expect(await files(page)).toEqual([]);
});

test('expired authentication preserves downloaded reading and local edits', async ({
  page,
  context,
}) => {
  await login(page);
  await bookWithNotes(page);
  await downloadBook(page);
  const before = await localRecords(page);
  await context.clearCookies();
  const authStatus = page.waitForResponse((response) =>
    response.url().endsWith('/api/v1/auth/status'),
  );
  await page.goto('/downloads');
  expect((await (await authStatus).json()).data.authenticated).toBe(false);
  await expect(page.getByRole('heading', { name: '下载与离线', exact: true })).toBeVisible();
  await expect(page.getByLabel('书库访问密码')).toHaveCount(0);
  let networkReads = 0;
  page.on('request', (request) => {
    if (/\/api\/v1\/books\/[^/]+\/file$/.test(request.url())) networkReads++;
  });
  await page.getByRole('link', { name: '开始阅读', exact: true }).click();
  await waitForReader(page);
  expect(networkReads).toBe(0);
  expect(await localRecords(page)).toEqual(before);
  await nextPage(page);
  await saved(page);
  expect((await localRecords(page)).annotations).toEqual(before.annotations);
  await expect.poll(async () => (await localRecords(page)).mutations).not.toEqual(before.mutations);
});

test('a waiting service worker respects unsaved work in another tab before activation', async ({
  page,
  context,
}) => {
  await login(page);
  const { title, detailUrl } = await bookWithNotes(page);
  await downloadBook(page);
  const before = await localRecords(page);
  await page.getByRole('link', { name: '管理下载', exact: true }).click();
  await expect(page.getByText('可离线阅读', { exact: true })).toBeVisible();
  const other = await context.newPage();
  await other.goto(detailUrl);
  await other.getByLabel('书名', { exact: true }).fill(title + ' 未保存');
  await page.evaluate(async () => {
    await navigator.serviceWorker.register(`/sw.js?m6-update=${Date.now()}`);
  });
  await expect
    .poll(() =>
      page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.waiting?.state),
    )
    .toBe('installed');
  await page.getByRole('button', { name: '更新应用', exact: true }).click();
  await expect(page.getByText(/请先保存编辑，完成或取消上传和下载/)).toBeVisible();
  await expect(other.getByLabel('书名', { exact: true })).toHaveValue(title + ' 未保存');
  expect(await localRecords(page)).toEqual(before);
  await other.getByLabel('书名', { exact: true }).fill(title);
  const reload = page.waitForEvent('framenavigated', (frame) => frame === page.mainFrame());
  await page.getByRole('button', { name: '更新应用', exact: true }).click();
  await reload;
  await page.waitForLoadState('domcontentloaded');
  await expect
    .poll(() =>
      page.evaluate(
        async () => (await navigator.serviceWorker.getRegistration())?.active?.scriptURL,
      ),
    )
    .toContain('m6-update=');
  await expect(page.getByRole('heading', { name: '下载与离线', exact: true })).toBeVisible();
  await expect(page.getByText('可离线阅读', { exact: true })).toBeVisible();
  expect(await localRecords(page)).toEqual(before);
  expect(await files(page)).toHaveLength(1);
  await other.close();
});
