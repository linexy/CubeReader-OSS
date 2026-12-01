import { expect, type Page } from '@playwright/test';
import { test } from '../helpers/isolatedTest';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { makeEpub } from '../helpers/epub';
import {
  login,
  waitForReader,
  nextPage,
  showReaderControls,
  setReaderTheme,
} from '../helpers/reader';

async function state(page: Page, bookId: string) {
  return page.evaluate(
    (bookId) =>
      new Promise<{ effective?: { finishedAt?: number; progress: number } } | undefined>(
        (resolve, reject) => {
          const request = indexedDB.open('ReaderLocalDB');
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const read = db.transaction('readingStates').objectStore('readingStates').get(bookId);
            read.onsuccess = () => {
              db.close();
              resolve(read.result);
            };
            read.onerror = () => {
              db.close();
              reject(read.error);
            };
          };
        },
      ),
    bookId,
  );
}
async function openBook(page: Page, body: string) {
  await login(page);
  await page.goto('/');
  const title = `山间来信 ${randomUUID().slice(0, 6)}`;
  await expect(page.getByRole('button', { name: '导入 EPUB', exact: true })).toBeEnabled();
  await page.getByLabel('选择 EPUB 文件').setInputFiles({
    name: 'completion.epub',
    mimeType: 'application/epub+zip',
    buffer: Buffer.from(makeEpub({ title, body })),
  });
  await page.getByRole('link', { name: `查看《${title}》`, exact: true }).click();
  await waitForReader(page);
  return { title, bookId: new URL(page.url()).pathname.split('/').at(-1)! };
}

test('the page after the last page records manual completion and retains its date, time and shelf badge', async ({
  page,
  context,
}, testInfo) => {
  const { title, bookId } = await openBook(page, '<p>走到山路的尽头，这封信也读到了最后一页。</p>');
  await page.evaluate(
    (bookId) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('ReaderLocalDB');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction('readingTime', 'readwrite');
          const now = Date.now();
          for (const age of [86400_000, 120_000])
            tx.objectStore('readingTime').add({
              id: crypto.randomUUID(),
              bookId,
              startedAt: now - age,
              durationMs: 30_000,
              syncKey: '',
            });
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
    bookId,
  );
  await nextPage(page);
  const summary = page.getByTestId('reader-completion');
  await expect(summary).toBeVisible();
  for (let repeat = 0; repeat < 2; repeat++) {
    await summary.getByRole('button', { name: '返回正文', exact: true }).click();
    await expect(summary).toHaveCount(0);
    await nextPage(page);
    await expect(summary).toBeVisible();
  }
  await expect(summary).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(summary).toHaveCount(0);
  await expect(page.getByTestId('reader-host')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(summary).toBeVisible();
  await expect(summary.getByRole('button', { name: '标记读完', exact: true })).toBeVisible();
  expect((await state(page, bookId))?.effective?.finishedAt).toBeUndefined();
  await context.setOffline(true);
  await summary.getByRole('button', { name: '标记读完', exact: true }).click();
  await expect(summary.getByText('已读完', { exact: true })).toBeVisible();
  await expect(summary.locator('time')).toBeVisible();
  await expect(summary.locator('dl')).toContainText('1分钟');
  await expect(summary.locator('dl')).toContainText('2 天');
  const finishedAt = (await state(page, bookId))?.effective?.finishedAt;
  expect(finishedAt).toBeGreaterThan(0);
  await context.setOffline(false);
  await expect
    .poll(async () => {
      const response = await page.request.get('/api/v1/bootstrap');
      const snapshot = await response.json();
      return snapshot.data.readingStates.find((row: { bookId: string }) => row.bookId === bookId)
        ?.finishedAt;
    })
    .toBe(finishedAt);
  await summary.getByRole('button', { name: '返回正文', exact: true }).click();
  await expect(summary).toHaveCount(0);
  await nextPage(page);
  await expect(summary.getByText('已读完', { exact: true })).toBeVisible();
  expect((await state(page, bookId))?.effective?.finishedAt).toBe(finishedAt);
  await mkdir('output/playwright/import-completion', { recursive: true });
  await page.screenshot({
    path: `output/playwright/import-completion/completed-${testInfo.project.name}.png`,
  });
  await setReaderTheme(page, 'dark');
  await page.screenshot({
    path: `output/playwright/import-completion/completed-dark-${testInfo.project.name}.png`,
  });
  await summary.getByRole('link', { name: '返回书架', exact: true }).click();
  const book = page.getByRole('link', { name: `查看《${title}》`, exact: true });
  await expect(book.getByText('读完', { exact: true })).toBeVisible();
  await page.reload();
  await book.click();
  await waitForReader(page);
  await expect(summary.getByText('已读完', { exact: true })).toBeVisible();
  expect((await state(page, bookId))?.effective?.finishedAt).toBe(finishedAt);
});

test('mobile end gestures open the summary and return to the text without marking it finished', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const { bookId } = await openBook(page, '<p>最后一页。山间的来信到这里结束。</p>');
  await page.locator('foliate-view').evaluate((element) => {
    const renderer = (
      element as unknown as { renderer: { getContents: () => { doc: Document }[] } }
    ).renderer;
    const target = renderer.getContents()[0]!.doc.body;
    for (const [type, x] of [
      ['touchstart', 250],
      ['touchmove', 100],
      ['touchend', 100],
    ] as const) {
      const point = { identifier: 1, target, clientX: x, clientY: 200, screenX: x, screenY: 200 };
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperties(event, {
        touches: { value: type === 'touchend' ? [] : [point] },
        changedTouches: { value: [point] },
      });
      target.dispatchEvent(event);
    }
  });
  const summary = page.getByTestId('reader-completion');
  await expect(summary).toBeVisible();
  await summary.evaluate((target) => {
    for (const [type, x] of [
      ['touchstart', 80],
      ['touchend', 240],
    ] as const) {
      const point = { identifier: 1, target, clientX: x, clientY: 200, screenX: x, screenY: 200 };
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperties(event, {
        touches: { value: type === 'touchend' ? [] : [point] },
        changedTouches: { value: [point] },
      });
      target.dispatchEvent(event);
    }
  });
  await expect(summary).toHaveCount(0);
  await expect(page.getByTestId('reader-host')).toBeFocused();
  expect((await state(page, bookId))?.effective?.finishedAt).toBeUndefined();
});

test('the end page is reachable from the contents and also after the end of a scrolling book', async ({
  page,
}) => {
  const body = Array.from(
    { length: 30 },
    (_, i) => `<p>第${i + 1}段。风吹过山林，纸页留下了安静的回声。</p>`,
  ).join('');
  const { bookId } = await openBook(page, body);
  await nextPage(page);
  await expect(page.getByTestId('reader-completion')).toHaveCount(0);
  await showReaderControls(page);
  await page.getByRole('button', { name: '目录', exact: true }).click();
  await page
    .getByRole('complementary', { name: '书籍目录' })
    .getByRole('button', { name: '读完本书', exact: true })
    .click();
  await expect(page.getByTestId('reader-completion')).toBeVisible();
  expect((await state(page, bookId))?.effective?.finishedAt).toBeUndefined();
  await page.getByRole('button', { name: '返回正文', exact: true }).click();
  await showReaderControls(page);
  await page.getByRole('button', { name: '阅读设置', exact: true }).click();
  await page.getByRole('combobox', { name: '阅读方式', exact: true }).selectOption('scrolled');
  await page.getByRole('button', { name: '阅读设置', exact: true }).click();
  await showReaderControls(page);
  await page.getByRole('button', { name: '目录', exact: true }).click();
  await page
    .getByRole('complementary', { name: '书籍目录' })
    .getByRole('button', { name: '读完本书', exact: true })
    .click();
  await page.getByRole('button', { name: '返回正文', exact: true }).click();
  if ((page.viewportSize()?.width ?? 1280) < 768) {
    const entry = page.getByRole('button', { name: '读完本书', exact: true });
    await expect(entry).toBeVisible();
    await entry.click();
  } else await nextPage(page);
  await expect(
    page.getByTestId('reader-completion').getByRole('button', { name: '标记读完', exact: true }),
  ).toBeVisible();
});
