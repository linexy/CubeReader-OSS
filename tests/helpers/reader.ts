import { expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { makeEpub } from './epub';
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import type { LocalIntent } from '../../packages/shared/src';
import type {
  Device,
  LocalAnnotationRecord,
  LocalReadingStateRecord,
} from '../../apps/web/src/db/schema';

export async function login(page: Page, origin = '') {
  await page.goto(origin + '/login?returnTo=%2Fsettings%2Fdevice');
  await page.getByLabel('书库访问密码').fill('cubereader-e2e-only');
  await page.getByRole('button', { name: '登录书库', exact: true }).click();
  await expect(page.getByText('书架已连接到服务器。', { exact: true })).toBeVisible();
}
export async function upload(page: Page, options: Parameters<typeof makeEpub>[0] = {}) {
  const title = `阅读验证 ${randomUUID().slice(0, 8)}`;
  await page.goto(new URL('/', page.url()).href);
  await expect(page.getByRole('button', { name: '导入 EPUB', exact: true })).toBeEnabled();
  const files = unzipSync(makeEpub({ title, ...options }));
  files['OPS/package.opf'] = strToU8(
    strFromU8(files['OPS/package.opf']!)
      .replace(
        '</manifest>',
        '<item id="second" href="second.xhtml" media-type="application/xhtml+xml"/></manifest>',
      )
      .replace('</spine>', '<itemref idref="second"/></spine>'),
  );
  files['OPS/second.xhtml'] = strToU8(
    '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>第二章</title></head><body><h1>第二章</h1><p id="footnote">脚注内容。冬日的河岸很安静。</p><p>跨节点搜索：你好 <em>世界</em> 😀</p><a href="chapter.xhtml">返回第一章</a></body></html>',
  );
  if (!options.epub2)
    files['OPS/nav.xhtml'] = strToU8(
      strFromU8(files['OPS/nav.xhtml']!).replace(
        '</ol>',
        '<li><a href="second.xhtml">第二章</a><ol><li><a href="second.xhtml#footnote">脚注</a></li></ol></li></ol>',
      ),
    );
  await page.getByLabel('选择 EPUB 文件').setInputFiles({
    name: 'reader.epub',
    mimeType: 'application/epub+zip',
    buffer: Buffer.from(zipSync(files)),
  });
  await page.getByRole('link', { name: `查看《${title}》`, exact: true }).click();
  await expect(page).toHaveURL(/\/read\//);
  await waitForReader(page);
  const bookId = new URL(page.url()).pathname.split('/').pop();
  await page.goto(new URL(`/books/${bookId}`, page.url()).href);
  return title;
}
export async function showReaderControls(page: Page) {
  await expect(page.locator('.reader-screen')).toBeVisible();
  const toolbar = page.getByRole('navigation', { name: '阅读工具栏', exact: true });
  if (!(await toolbar.isVisible())) {
    const toggle = page.getByRole('button', { name: '显示阅读工具栏', exact: true });
    await toggle.focus();
    await toggle.press('Enter');
    await expect(toolbar).toBeVisible();
  }
}
export async function setReaderTheme(page: Page, theme: 'light' | 'sepia' | 'dark') {
  await showReaderControls(page);
  const trigger = page.getByRole('button', { name: '阅读主题', exact: true });
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
  const panel = page.getByRole('complementary', { name: '阅读主题', exact: true });
  const labels = { light: '白色', sepia: '护眼', dark: '夜间' };
  await panel.getByRole('button', { name: labels[theme], exact: true }).click();
  await expect(page.locator('.reader-screen')).toHaveAttribute('data-reader-theme', theme);
  await trigger.click();
  await expect(panel).toBeHidden();
}
export async function waitForReader(page: Page) {
  await expect(page.locator('.reader-screen')).toHaveAttribute('data-reader-ready', 'true');
  await showReaderControls(page);
}
export async function open(page: Page) {
  await page.getByRole('link', { name: '开始阅读', exact: true }).click();
  await waitForReader(page);
}
export async function intents(page: Page): Promise<LocalIntent[]> {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('ReaderLocalDB');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const read = db.transaction('mutations').objectStore('mutations').getAll();
          read.onsuccess = () => {
            db.close();
            resolve(read.result);
          };
          read.onerror = () => reject(read.error);
        };
      }),
  );
}
/** Reader regressions compare user data, which remains stable when automatic sync drains outbox. */
export async function localActions(
  page: Page,
): Promise<Pick<LocalIntent, 'entityType' | 'entityId' | 'desired' | 'clientUpdatedAt'>[]> {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('ReaderLocalDB');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction(['readingStates', 'annotations', 'mutations', 'device']);
          const states = tx.objectStore('readingStates').getAll();
          const notes = tx.objectStore('annotations').getAll();
          const intents = tx.objectStore('mutations').getAll();
          const devices = tx.objectStore('device').getAll();
          tx.onerror = () => {
            db.close();
            reject(tx.error);
          };
          tx.oncomplete = () => {
            db.close();
            const device = (devices.result as Device[])[0];
            const queued = intents.result as LocalIntent[];
            const result: Pick<
              LocalIntent,
              'entityType' | 'entityId' | 'desired' | 'clientUpdatedAt'
            >[] = [];
            for (const row of states.result as LocalReadingStateRecord[])
              if (row.effective && row.lastLocalActionAt !== null)
                result.push({
                  entityType: 'reading_state',
                  entityId: row.bookId,
                  desired: {
                    entityType: 'reading_state',
                    operation: 'upsert',
                    value: row.effective,
                  },
                  clientUpdatedAt: row.lastLocalActionAt,
                });
            for (const row of notes.result as LocalAnnotationRecord[])
              if (
                row.effective?.deletedAt === null &&
                (row.canonical?.originDeviceId === device?.id ||
                  queued.some(
                    (intent) => intent.entityType === 'annotation' && intent.entityId === row.id,
                  ))
              )
                result.push({
                  entityType: 'annotation',
                  entityId: row.id,
                  desired: { entityType: 'annotation', operation: 'create', value: row.effective },
                  clientUpdatedAt: row.effective.createdAt,
                });
            resolve(result.sort((a, b) => a.entityId.localeCompare(b.entityId)));
          };
        };
      }),
  );
}
export async function saved(page: Page) {
  await expect(
    page.locator('.reader-save-status').filter({ hasText: /位置已保存到此设备|位置已同步/ }),
  ).toBeVisible();
}

export async function nextPage(page: Page) {
  if ((page.viewportSize()?.width ?? 1280) >= 768) {
    await page.getByRole('button', { name: '下一页', exact: true }).click();
    return;
  }
  const host = page.getByTestId('reader-host');
  const bounds = (await host.boundingBox())!;
  const x = bounds.x + bounds.width * 0.95;
  const y = bounds.y + bounds.height / 2;
  const toolbar = page.getByRole('navigation', { name: '阅读工具栏', exact: true });
  if (await toolbar.isVisible()) {
    await page.mouse.click(x, y);
    await expect(toolbar).toBeHidden();
  }
  await page.mouse.click(x, y);
}
