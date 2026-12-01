import { expect, type Page } from '@playwright/test';
import { test } from '../helpers/isolatedTest';
import { login, upload, open, nextPage, showReaderControls } from '../helpers/reader';

async function recorded(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const request = indexedDB.open('ReaderLocalDB');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const transaction = db.transaction('readingTime');
          const rows = transaction.objectStore('readingTime').getAll();
          transaction.oncomplete = () => {
            db.close();
            resolve(
              rows.result.reduce(
                (sum: number, row: { durationMs: number }) => sum + row.durationMs,
                0,
              ),
            );
          };
          transaction.onerror = () => {
            db.close();
            reject(transaction.error);
          };
        };
      }),
  );
}

test('idle reading stops at three minutes; real page turns resume without backfilling', async ({
  page,
}) => {
  await login(page);
  await upload(page);
  await page.clock.install();
  await open(page);
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  const baseline = await recorded(page);
  await page.clock.runFor(240_000);
  const idle = await recorded(page);
  expect(idle - baseline).toBeGreaterThan(178_000);
  expect(idle - baseline).toBeLessThanOrEqual(181_000);
  // Reflow and automatic engine relocation must not count as reading activity.
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ ...viewport, height: viewport.height - 50 });
  await page.clock.runFor(240_000);
  expect(await recorded(page)).toBe(idle);
  await nextPage(page);
  await page.clock.runFor(1000);
  await page.clock.runFor(20_000);
  await showReaderControls(page);
  await page.getByRole('button', { name: '阅读主题', exact: true }).click();
  await expect(page.getByRole('complementary', { name: '阅读主题', exact: true })).toBeVisible();
  expect((await recorded(page)) - idle).toBeGreaterThanOrEqual(19_000);
  expect((await recorded(page)) - idle).toBeLessThan(22_000);
});

test('reader panels and page lifecycle events pause time and resume from the return instant', async ({
  page,
}) => {
  await login(page);
  await upload(page);
  await page.clock.install();
  await open(page);
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  await page.clock.runFor(20_000);
  await page.getByRole('button', { name: '阅读主题', exact: true }).click();
  const paused = await recorded(page);
  await page.clock.runFor(120_000);
  expect(await recorded(page)).toBe(paused);
  await page.getByRole('button', { name: '阅读主题', exact: true }).click();
  await page.clock.runFor(20_000);
  expect((await recorded(page)) - paused).toBe(20_000);
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  const hidden = await recorded(page);
  await page.clock.runFor(120_000);
  expect(await recorded(page)).toBe(hidden);
  await page.evaluate(() => window.dispatchEvent(new Event('pageshow')));
  await page.clock.runFor(20_000);
  expect((await recorded(page)) - hidden).toBe(20_000);
});

test('personal statistics show the union of overlapping device intervals', async ({ page }) => {
  await login(page);
  await upload(page);
  const bookId = new URL(page.url()).pathname.split('/').at(-1)!;
  await page.goto('/settings');
  await page.evaluate(
    (bookId) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('ReaderLocalDB');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction('readingTime', 'readwrite');
          const store = tx.objectStore('readingTime');
          store.clear();
          const start = new Date().setHours(0, 0, 0, 0);
          for (let device = 0; device < 2; device++)
            for (let i = 0; i < 12; i++)
              store.add({
                id: crypto.randomUUID(),
                bookId,
                startedAt: start + device * 60_000 + i * 10_000,
                durationMs: 10_000,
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
  expect(await recorded(page)).toBe(240_000);
  // Native IDB fixture writes do not notify Dexie's live-query cache; reload to read them.
  await page.reload();
  await expect(page.locator('.reading-total')).toHaveText('0 小时 3 分钟');
  await page.screenshot({ path: `output/playwright/reading-time-${test.info().project.name}.png` });
});
