import { test, expect, chromium, firefox, webkit } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startPreview } from '../helpers/preview';
import {
  nextPage,
  login,
  upload,
  open,
  localActions,
  saved,
  waitForReader,
  showReaderControls,
} from '../helpers/reader';

declare global {
  interface Window {
    readerObservedTargets: () => number;
    replayReaderResizeCallbacks: () => void;
    coldPwaChecks: { light: number; full: number };
  }
}

test('leaving a reader disconnects every resize observer and tolerates late layout callbacks', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const counts = new Map<ResizeObserver, Set<Element>>();
    const callbacks: Array<() => void> = [];
    const NativeObserver = window.ResizeObserver;
    window.ResizeObserver = class extends NativeObserver {
      constructor(callback: ResizeObserverCallback) {
        super(callback);
        callbacks.push(() => callback([], this));
      }
      observe(target: Element, options?: ResizeObserverOptions) {
        if (!counts.has(this)) counts.set(this, new Set());
        counts.get(this)!.add(target);
        super.observe(target, options);
      }
      unobserve(target: Element) {
        counts.get(this)?.delete(target);
        super.unobserve(target);
      }
      disconnect() {
        counts.delete(this);
        super.disconnect();
      }
    };
    window.readerObservedTargets = () =>
      [...counts.values()].reduce((sum, targets) => sum + targets.size, 0);
    window.replayReaderResizeCallbacks = () => callbacks.forEach((callback) => callback());
  });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await login(page);
  await upload(page);
  await open(page);
  expect(await page.evaluate(() => window.readerObservedTargets())).toBeGreaterThan(0);
  await nextPage(page);
  await saved(page);
  const before = await localActions(page);
  await showReaderControls(page);
  await expect(page.getByRole('link', { name: '返回书籍详情', exact: true })).toHaveCount(0);
  await page.goto(
    new URL(new URL(page.url()).pathname.replace('/read/', '/books/'), page.url()).href,
  );
  await expect.poll(() => page.evaluate(() => window.readerObservedTargets())).toBe(0);
  await page.evaluate(() => window.replayReaderResizeCallbacks());
  await page.setViewportSize({ width: 650, height: 900 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.getByRole('link', { name: '开始阅读', exact: true })).toBeVisible();
  expect(await localActions(page)).toEqual(before);
  expect(errors).toEqual([]);
});

test('EPUB 3 navigation, search, settings, CFI restoration and active rereading persist only user actions', async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await login(page);
  await upload(page);
  await open(page);
  await expect(page.getByRole('navigation', { name: '阅读工具栏' })).toBeVisible();
  for (const name of ['AI 助手', '讨论', '添加书签']) {
    await expect(
      page.getByRole('button', { name: `${name}（暂未开放）`, exact: true, includeHidden: true }),
    ).toBeDisabled();
  }
  await expect(page.getByRole('button', { name: '笔记', exact: true })).toBeEnabled();
  await expect(
    page.getByRole('button', { name: '为选文写想法', exact: true, includeHidden: true }),
  ).toBeDisabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await localActions(page)).toEqual([]);
  await nextPage(page);
  await saved(page);
  const first = await localActions(page);
  expect(first).toHaveLength(1);
  await nextPage(page);
  await expect
    .poll(async () => (await localActions(page))[0]?.clientUpdatedAt)
    .not.toBe(first[0]!.clientUpdatedAt);
  await saved(page);
  const before = await localActions(page);
  await page.reload();
  await waitForReader(page);
  expect(await localActions(page)).toEqual(before);
  await page.getByRole('button', { name: '阅读设置', exact: true }).click();
  await page.getByLabel('字号', { exact: true }).selectOption('24');
  await page.getByLabel('阅读方式', { exact: true }).selectOption('scrolled');
  await page
    .getByRole('button', { name: '收起阅读面板', exact: true })
    .click({ position: { x: 5, y: 5 } });
  await page.waitForTimeout(700);
  expect(await localActions(page)).toEqual(before);
  await page.getByRole('button', { name: '目录', exact: true }).click();
  await page.getByRole('button', { name: '第二章', exact: true }).click();
  await saved(page);
  await expect
    .poll(async () => (await localActions(page))[0]?.desired.value.chapterHref)
    .toBe('OPS/second.xhtml');
  await page.getByRole('button', { name: '全文搜索', exact: true }).click();
  await page.getByLabel('书内搜索词').fill('你好 世界 😀');
  await page.getByRole('button', { name: '搜索', exact: true }).click();
  await expect(page.getByText('1 条结果', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: /跨节点搜索/ }).click();
  await saved(page);
  await page.getByRole('button', { name: '关闭搜索并返回原阅读位置', exact: true }).click();
  await expect(page.getByRole('navigation', { name: '搜索结果导航', exact: true })).toBeHidden();
  await expect(page.getByRole('navigation', { name: '阅读工具栏', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '目录', exact: true }).click();
  await page.getByRole('button', { name: '第一章', exact: true }).click();
  await saved(page);
  await expect
    .poll(async () => (await localActions(page))[0]?.desired.value.chapterHref)
    .toBe('OPS/chapter.xhtml');
  const reread = (await localActions(page))[0]!.desired;
  const original = before[0]!.desired;
  expect(reread.entityType).toBe('reading_state');
  if (reread.entityType !== 'reading_state' || original.entityType !== 'reading_state')
    throw new Error('Expected reading intent');
  expect(reread.value.progress).toBeLessThan(original.value.progress);
  await page.screenshot({ path: `output/playwright/reader-${info.project.name}.png` });
  expect(errors).toEqual([]);
});

test('EPUB 2 renders under content CSP with scripts, events, nested documents and remote resources blocked', async ({
  page,
}) => {
  await login(page);
  await upload(page, {
    epub2: true,
    language: 'en',
    body: `<p>Safe content remains visible.</p><script>parent.bookScriptRan=true</script><script src="/api/v1/health"></script><img src="https://blocked.invalid/evil.png" onerror="parent.bookScriptRan=true"/><style>@import url('https://blocked.invalid/evil.css'); @font-face { font-family: Evil; src: url('https://blocked.invalid/evil.woff2'); } p { font-family: Evil; background-image:url('https://blocked.invalid/background.png'); }</style><iframe src="/api/v1/health"></iframe><svg xmlns="http://www.w3.org/2000/svg"><foreignObject><iframe xmlns="http://www.w3.org/1999/xhtml" src="/api/v1/health"/></foreignObject></svg><a href="javascript:parent.bookScriptRan=true">Unsafe link</a><p><a href="second.xhtml#footnote">Internal footnote</a></p>`,
  });
  const external: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('blocked.invalid')) external.push(request.url());
  });
  await open(page);
  const chapter = page.frames().find((frame) => frame.url().startsWith('blob:'));
  expect(chapter).toBeTruthy();
  await expect(chapter!.getByText('Safe content remains visible.', { exact: true })).toBeVisible();
  expect(await chapter!.locator('script,iframe,object,embed,[onerror]').count()).toBe(0);
  expect(await chapter!.locator('head meta').first().getAttribute('content')).toContain(
    "script-src 'none'",
  );
  await chapter!.getByText('Unsafe link', { exact: true }).click();
  expect(await page.evaluate(() => Object.hasOwn(window, 'bookScriptRan'))).toBe(false);
  expect(external).toEqual([]);
  await chapter!.getByText('Internal footnote', { exact: true }).click();
  await saved(page);
  await expect
    .poll(async () => (await localActions(page))[0]?.desired.value.chapterHref)
    .toBe('OPS/second.xhtml');
});

test('downloaded EPUB opens after browser restart and server shutdown; removing download preserves reading data', async ({
  browserName,
}) => {
  const preview = await startPreview();
  const profile = await mkdtemp(path.join(tmpdir(), 'cubereader-reader-'));
  const browserType = { chromium, firefox, webkit }[browserName];
  const options = {
    ignoreHTTPSErrors: true,
    ...(browserName === 'chromium' ? { args: ['--ignore-certificate-errors'] } : {}),
  };
  let context = await browserType.launchPersistentContext(profile, options);
  const page = await context.newPage();
  try {
    await login(page, preview.origin);
    const title = await upload(page);
    await page.getByRole('button', { name: '下载到设备', exact: true }).click();
    await expect(page.getByRole('button', { name: '删除本地下载', exact: true })).toBeVisible();
    await open(page);
    await page.getByRole('button', { name: '阅读设置', exact: true }).click();
    await page.getByLabel('排版模式', { exact: true }).selectOption('comfortable');
    await page.getByRole('button', { name: '思源宋体', exact: true }).click();
    await expect(page.getByTestId('reader-font-status')).toContainText('已应用思源宋体');
    await page
      .getByRole('button', { name: '收起阅读面板', exact: true })
      .click({ position: { x: 5, y: 5 } });
    await nextPage(page);
    await saved(page);
    const readerUrl = page.url(),
      before = await localActions(page);
    await page.goto(preview.origin + '/settings/device');
    await expect(page.getByText('已准备好', { exact: true })).toBeVisible();
    await expect(page.getByText('已缓存，可离线使用', { exact: true })).toBeVisible();
    await context.close();
    await preview.stop();
    context = await browserType.launchPersistentContext(profile, options);
    if (browserName !== 'webkit') await context.setOffline(true);
    await context.addInitScript(() => {
      if (window !== window.top) return;
      window.coldPwaChecks = { light: 0, full: 0 };
      const postMessage = ServiceWorker.prototype.postMessage;
      ServiceWorker.prototype.postMessage = function (message, transfer) {
        if (message?.type === 'CHECK_SHELL') {
          if (message.verifyBytes === false) window.coldPwaChecks.light++;
          else window.coldPwaChecks.full++;
        }
        Reflect.apply(postMessage, this, [message, transfer]);
      };
    });
    const cold = await context.newPage();
    // Installed PWAs reopen at the shelf. Restart the browser with the server stopped,
    // then exercise the cached cover and the lazily loaded reader from that entrypoint.
    await cold.goto(preview.origin + '/');
    const cover = cold.getByRole('img', { name: title + '的封面', exact: true });
    await expect(cover).toBeVisible();
    expect(
      await cover.evaluate(async (node) => {
        const image = node as HTMLImageElement;
        await image.decode();
        return image.naturalWidth;
      }),
    ).toBeGreaterThan(0);
    await expect.poll(() => cold.evaluate(() => window.coldPwaChecks.light)).toBeGreaterThan(0);
    expect(await cold.evaluate(() => window.coldPwaChecks.full)).toBe(0);
    await cold.getByRole('link', { name: '查看《' + title + '》', exact: true }).click();
    await waitForReader(cold);
    expect(await localActions(cold)).toEqual(before);
    const chapter = cold.frames().find((frame) => frame.url().startsWith('blob:'))!;
    expect(
      await chapter.evaluate(() =>
        Array.from(document.fonts).some(
          (face) => face.family.includes('CubeReader Noto Serif SC') && face.status === 'loaded',
        ),
      ),
    ).toBe(true);
    // These route modules also have to be precached before anyone visits them offline.
    await cold.goto(preview.origin + '/notebook');
    await expect(cold.getByRole('heading', { name: '笔记', exact: true })).toBeVisible();
    await cold.getByRole('link', { name: '返回我的', exact: true }).click();
    await expect(cold.getByRole('link', { name: '全部笔记', exact: true })).toBeVisible();
    await cold.goto(preview.origin + '/downloads');
    await expect(cold.getByRole('heading', { name: '下载与离线', exact: true })).toBeVisible();
    await cold.goto(readerUrl);
    await waitForReader(cold);
    // An unreadable font must not block the intact shell. Deletion alone can be repaired by HTTP cache.
    await cold.getByRole('button', { name: '阅读设置', exact: true }).click();
    for (const label of ['霞鹜文楷', '思源宋体']) {
      await cold.getByRole('button', { name: label, exact: true }).click();
      await expect(cold.getByTestId('reader-font-status')).toContainText(`已应用${label}`);
    }
    await cold.evaluate(async () => {
      for (const name of await caches.keys()) {
        const cache = await caches.open(name);
        const font = (await cache.keys()).find((request) =>
          new URL(request.url).pathname.endsWith('.woff2'),
        );
        if (font) await cache.put(font, new Response('unavailable', { status: 503 }));
      }
    });
    await cold.reload();
    await waitForReader(cold);
    await expect(cold.getByText(/已使用系统宋体/)).toBeVisible();
    expect(await localActions(cold)).toEqual(before);
    await nextPage(cold);
    await expect.poll(() => localActions(cold)).not.toEqual(before);
    await saved(cold);
    const after = await localActions(cold);
    await showReaderControls(cold);
    await expect(cold.getByRole('link', { name: '返回书籍详情', exact: true })).toHaveCount(0);
    await cold.goto(
      new URL(new URL(cold.url()).pathname.replace('/read/', '/books/'), cold.url()).href,
    );
    await cold.getByRole('button', { name: '删除本地下载', exact: true }).click();
    await cold.getByRole('button', { name: '确认删除本地下载', exact: true }).click();
    await expect(cold.getByRole('button', { name: '下载到设备', exact: true })).toBeDisabled();
    expect(await localActions(cold)).toEqual(after);
    await cold.getByRole('link', { name: '开始阅读', exact: true }).click();
    await expect(cold.getByRole('alert')).toContainText('此书尚未下载到设备');
    expect(await localActions(cold)).toEqual(after);
  } finally {
    await context.close();
    await preview.dispose();
    await rm(profile, { recursive: true, force: true });
  }
});

test.describe('desktop wheel input', () => {
  test.use({ isMobile: false });
  test('native scrolling saves a stable user position; viewport reflow and selection do not create progress', async ({
    page,
  }, info) => {
    await login(page);
    await upload(page, {
      body: Array.from(
        { length: 100 },
        (_, i) =>
          `<p>长章节第 ${i + 1} 段：清晨的山路很安静，我们停在树下，记下风经过纸页的声音。</p>`,
      ).join(''),
    });
    await open(page);
    await page.getByRole('button', { name: '阅读设置', exact: true }).click();
    await page.getByLabel('阅读方式', { exact: true }).selectOption('scrolled');
    await page
      .getByRole('button', { name: '收起阅读面板', exact: true })
      .click({ position: { x: 5, y: 5 } });
    await page.waitForTimeout(700);
    expect(await localActions(page)).toEqual([]);
    await page.mouse.move(200, 400);
    await page.mouse.wheel(0, 550);
    await saved(page);
    const before = await localActions(page);
    expect(before).toHaveLength(1);
    await page.setViewportSize({ width: 600, height: 850 });
    await page.waitForTimeout(700);
    expect(await localActions(page)).toEqual(before);
    const chapter = page.frames().find((frame) => frame.url().startsWith('blob:'))!;
    const host = (await page.getByTestId('reader-host').boundingBox())!;
    await chapter.evaluate((host) => {
      const frame = window.frameElement!.getBoundingClientRect();
      const paragraph = Array.from(document.querySelectorAll('p')).find((node) => {
        const rect = node.getBoundingClientRect();
        return rect.top + frame.top > host.y && rect.bottom + frame.top < host.y + host.height;
      });
      if (!paragraph?.firstChild) throw new Error('No visible paragraph available for selection');
      const node = paragraph.firstChild;
      const range = document.createRange();
      range.setStart(node, 0);
      range.setEnd(node, 5);
      // This scenario verifies native selection behavior; the mobile touch
      // path uses the custom range handles instead.
      document.documentElement.removeAttribute('data-touch-selection');
      const selection = getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    }, host);
    await expect(page.getByRole('button', { name: '复制选文', exact: true })).toBeVisible();
    expect(await localActions(page)).toEqual(before);
    await page.screenshot({ path: `output/playwright/reader-selection-${info.project.name}.png` });
    await chapter.evaluate(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector('p')!);
      const selection = getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await expect(page.getByRole('toolbar', { name: '选文操作' })).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: '为选文写想法', exact: true, includeHidden: true }),
    ).toBeDisabled();
    expect(await localActions(page)).toEqual(before);
  });
});
