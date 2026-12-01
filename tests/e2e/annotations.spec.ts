import { expect, type Page, type Download, chromium, firefox, webkit } from '@playwright/test';
import { test } from '../helpers/isolatedTest';
import { isWebKitNavigationCancellation } from '../helpers/browserErrors';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  login,
  upload,
  open,
  localActions,
  waitForReader,
  showReaderControls,
  setReaderTheme,
} from '../helpers/reader';
import { startReaderHarness } from '../helpers/browserReaderHarness';
import { startPreview } from '../helpers/preview';
import type { ReaderAnchorInput } from '../../apps/web/src/reader/engine/types';
import type { LocalAnnotationRecord } from '../../apps/web/src/db/schema';
import type { FoliateView } from '../../apps/web/src/reader/engine/foliate/vendorTypes';

const quote = '山路上的风翻过纸页，记下这一刻的想法。你好 世界 😀';
const body = `<p id="note-target">山路上的风翻过纸页，记下这一刻的想法。你好 <em>世界</em> 😀</p><p>第二段文字，留给下一条独立的笔记。</p>`;
async function select(page: Page) {
  const frame = page.frames().find((frame) => frame.url().startsWith('blob:'))!;
  await frame.locator('#note-target').evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    // This scenario tests native/keyboard selection and annotation persistence.
    // The separate touch test exercises the production long-press path without this override.
    document.documentElement.removeAttribute('data-touch-selection');
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await expect(page.getByRole('toolbar', { name: '选文操作' })).toBeVisible();
}
async function clickMarkedText(page: Page) {
  const frame = page.frames().find((frame) => frame.url().startsWith('blob:'))!;
  const paragraph = frame.locator('#note-target');
  const position = await paragraph.evaluate((node) => {
    const range = document.createRange();
    range.setStart(node.firstChild!, 0);
    range.setEnd(node.firstChild!, 1);
    const glyph = range.getBoundingClientRect(),
      block = node.getBoundingClientRect();
    return { x: glyph.x - block.x + glyph.width / 2, y: glyph.y - block.y + glyph.height / 2 };
  });
  await paragraph.click({ position });
}
async function annotations(page: Page): Promise<LocalAnnotationRecord[]> {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('ReaderLocalDB');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result,
            read = db.transaction('annotations').objectStore('annotations').getAll();
          read.onsuccess = () => {
            db.close();
            resolve(read.result);
          };
          read.onerror = () => {
            db.close();
            reject(read.error);
          };
        };
      }),
  );
}
async function downloadText(download: Download) {
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

test('selection, persisted styles and notes, reopen, navigation, export and deletion form one local workflow', async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => {
    // Full-document reopen checks cancel background sync; all persistence assertions remain.
    if (!isWebKitNavigationCancellation(error, info.project.name, page.url()))
      errors.push(error.message);
  });
  await login(page);
  await upload(page, { body });
  await open(page);
  await expect(page.getByRole('slider', { name: '阅读进度' })).toHaveCount(0);
  const initialHost = await page.getByTestId('reader-host').boundingBox();
  await select(page);
  await page.screenshot({ path: `output/playwright/m5-selection-${info.project.name}.png` });
  await page
    .getByRole('toolbar', { name: '选文操作' })
    .getByRole('button', { name: '高亮', exact: true })
    .click();
  await expect.poll(async () => (await annotations(page)).length).toBe(1);
  await expect(page.getByText('笔记已保存在此设备', { exact: true })).toHaveCount(0);
  expect(await page.getByTestId('reader-host').boundingBox()).toEqual(initialHost);
  await showReaderControls(page);
  const original = (await annotations(page))[0]!.effective!;
  expect(original.quoteExact).toBe(quote);
  expect((await localActions(page)).map((value) => value.entityType)).toEqual(['annotation']);
  await expect
    .poll(() =>
      page
        .locator('foliate-view')
        .evaluate((element) =>
          (element as FoliateView).renderer
            .getContents()
            .flatMap(({ overlayer }) =>
              Array.from(
                overlayer?.element.querySelectorAll('[data-annotation-id]') ?? [],
                (node) => node.getAttribute('data-annotation-id'),
              ),
            ),
        ),
    )
    .toEqual([original.id]);
  await clickMarkedText(page);
  const toolbar = page.getByRole('toolbar', { name: '笔记操作' });
  await expect(toolbar).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(toolbar).toHaveCount(0);
  await clickMarkedText(page);
  await expect(toolbar).toBeVisible();
  await expect(page.getByRole('complementary', { name: '本书笔记' })).toHaveCount(0);
  await toolbar.getByRole('button', { name: '波浪线', exact: true }).click();
  await expect.poll(async () => (await annotations(page))[0]?.effective?.kind).toBe('wavy');
  await page.getByRole('button', { name: '湖蓝', exact: true }).click();
  await expect.poll(async () => (await annotations(page))[0]?.effective?.color).toBe('#6c9ed8');
  await page.screenshot({ path: `output/playwright/reader-mark-popup-${info.project.name}.png` });
  await toolbar.getByRole('button', { name: '写想法', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '写想法' })).toBeVisible();
  await expect(page.getByLabel('想法', { exact: true })).toBeFocused();
  await page.getByLabel('想法', { exact: true }).fill('把阅读与当下的生活联系起来。');
  await expect(page.getByText(/草稿已保存在此设备/)).toBeVisible();
  await page.screenshot({ path: `output/playwright/m5-editor-${info.project.name}.png` });
  await page.getByRole('button', { name: '保存笔记', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '写想法' })).toHaveCount(0);
  await expect(page.getByRole('complementary', { name: '本书笔记' })).toHaveCount(0);
  expect(await page.getByTestId('reader-host').boundingBox()).toEqual(initialHost);
  await expect
    .poll(() =>
      page
        .locator('foliate-view')
        .evaluate((element) =>
          (element as FoliateView).renderer
            .getContents()
            .flatMap(({ overlayer }) =>
              Array.from(
                overlayer?.element.querySelectorAll('[data-annotation-style="thought"] line') ?? [],
                (line) => line.getAttribute('stroke-dasharray'),
              ),
            ),
        ),
    )
    .toContain('0 4');
  await page.screenshot({ path: `output/playwright/reader-thought-dots-${info.project.name}.png` });
  await showReaderControls(page);
  await setReaderTheme(page, 'dark');
  await clickMarkedText(page);
  await expect(toolbar).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: '写想法' })).toBeVisible();
  await page.screenshot({ path: `output/playwright/reader-thought-dark-${info.project.name}.png` });
  for (const width of [320, 375, 1280, 1920]) {
    await page.setViewportSize({ width, height: 812 });
    await expect(page.getByRole('button', { name: '保存笔记', exact: true })).toBeInViewport();
    await expect
      .poll(async () => {
        const box = await page.getByRole('dialog', { name: '写想法' }).boundingBox();
        return !!box && box.x >= 0 && box.x + box.width <= width;
      })
      .toBe(true);
  }
  await page.setViewportSize(info.project.use.viewport!);
  await expect(page.getByLabel('想法', { exact: true })).toHaveValue(
    '把阅读与当下的生活联系起来。',
  );
  await page.getByRole('button', { name: '关闭想法', exact: true }).click();
  await showReaderControls(page);
  await setReaderTheme(page, 'light');
  await showReaderControls(page);
  await page.getByRole('button', { name: '笔记', exact: true }).click();
  await expect(page.getByTestId('notebook-entry')).toContainText('把阅读与当下的生活联系起来。');
  const changed = (await annotations(page))[0]!.effective!;
  expect(changed).toMatchObject({
    id: original.id,
    cfi: original.cfi,
    quoteExact: quote,
    kind: 'wavy',
    color: '#6c9ed8',
    note: '把阅读与当下的生活联系起来。',
  });
  await page.screenshot({ path: `output/playwright/m5-notebook-${info.project.name}.png` });
  const readerUrl = page.url();
  const notebookUrl = `/notebook?manage=true&book=${new URL(readerUrl).pathname.split('/').at(-1)}`;
  const panel = page.getByRole('complementary', { name: '本书笔记' });
  await expect(panel.getByRole('button', { name: /复制全部笔记/ })).toBeVisible();
  await expect(panel.getByLabel('搜索笔记')).toHaveCount(0);
  await expect(panel.getByRole('button', { name: /草稿|导出/ })).toHaveCount(0);
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({
      path: `output/playwright/reader-notebook-${width}-${info.project.name}.png`,
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  }
  await expect(panel.getByRole('button', { name: '关闭面板' })).toHaveCount(0);
  await page
    .getByRole('button', { name: '收起阅读面板', exact: true })
    .click({ position: { x: 5, y: 5 } });
  await expect(panel).toHaveCount(0);
  await page.goto(notebookUrl);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出 JSON', exact: true }).click();
  const exported = JSON.parse(await downloadText(await download));
  expect(exported.annotations[0]).toMatchObject({
    quoteExact: quote,
    note: changed.note,
    cfi: original.cfi,
  });
  expect(exported.drafts).toHaveLength(0);
  expect(exported).not.toHaveProperty('recoveries');
  await page.goto(readerUrl);
  await waitForReader(page);
  await showReaderControls(page);
  await page.getByRole('button', { name: '笔记', exact: true }).click();
  await page.getByRole('button', { name: `前往原文：${quote}`, exact: true }).click();
  await expect(page.getByRole('complementary', { name: '本书笔记' })).toHaveCount(0);
  const before = await localActions(page);
  await page.reload();
  await waitForReader(page);
  expect(await localActions(page)).toEqual(before);
  await showReaderControls(page);
  await page.getByRole('button', { name: '笔记', exact: true }).click();
  await expect(page.getByTestId('notebook-entry')).toContainText(changed.note!);
  for (const width of [320, 375, 1280, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
  }
  await page.goto(notebookUrl);
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  await page.getByRole('button', { name: '删除', exact: true }).click();
  await page.getByRole('button', { name: '确认删除笔记', exact: true }).click();
  await expect(page.getByText('还没有笔记', { exact: true })).toBeVisible();
  expect((await annotations(page)).filter((row) => row.effective?.deletedAt === null)).toEqual([]);
  expect((await localActions(page)).filter((intent) => intent.entityType === 'annotation')).toEqual(
    [],
  );
  expect(errors).toEqual([]);
});

test('the independent notebook filters books, searches notes, and returns to the selected original', async ({
  page,
}, info) => {
  await login(page);
  const title = await upload(page, { body });
  const bookId = new URL(page.url()).pathname.split('/').at(-1)!;
  await open(page);
  await select(page);
  await page
    .getByRole('toolbar', { name: '选文操作' })
    .getByRole('button', { name: '写想法', exact: true })
    .click();
  await page.getByLabel('想法', { exact: true }).fill('笔记本里检索这段想法。');
  await page.getByRole('button', { name: '保存笔记', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '写想法' })).toHaveCount(0);
  await showReaderControls(page);
  await page.getByRole('button', { name: '笔记', exact: true }).click();
  await expect(page.getByTestId('notebook-entry')).toContainText('笔记本里检索这段想法。');
  await page.goto('/notebook');
  await expect(page.locator('.notebook-book')).toHaveCount(1);
  await expect(page.locator('.notebook-book')).toContainText(title);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.screenshot({
    path: `output/playwright/personal-notebooks-${info.project.name}.png`,
    fullPage: true,
  });
  await page.locator('.notebook-book').click();
  await expect(page.locator('.reader-notebook')).toContainText('笔记本里检索这段想法。');
  await page.screenshot({
    path: `output/playwright/personal-book-notes-${info.project.name}.png`,
    fullPage: true,
  });
  await page.getByRole('button', { name: `前往原文：${quote}`, exact: true }).click();
  await waitForReader(page);
  const otherTitle = await upload(page, { body: '<p>另一本书的内容。</p>' });
  const otherBookId = new URL(page.url()).pathname.split('/').at(-1)!;
  await page.getByRole('link', { name: '本书笔记', exact: true }).click();
  await page.getByRole('link', { name: '管理笔记与草稿', exact: true }).click();
  await expect(page.getByLabel('笔记范围', { exact: true })).toHaveValue(otherBookId);
  await expect(page.getByText('还没有笔记', { exact: true })).toBeVisible();
  await page.getByLabel('笔记范围', { exact: true }).selectOption('');
  await expect(page.getByTestId('notebook-entry')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
  await page.getByLabel('搜索笔记', { exact: true }).fill(otherTitle);
  await expect(page.getByText('没有找到相关内容', { exact: true })).toBeVisible();
  await page.getByLabel('搜索笔记', { exact: true }).fill('检索');
  await expect(page.getByTestId('notebook-entry')).toHaveCount(1);
  await page.getByLabel('笔记范围', { exact: true }).selectOption(bookId);
  for (const [width, colorScheme] of [
    [320, 'light'],
    [375, 'dark'],
    [1280, 'light'],
  ] as const) {
    await page.setViewportSize({ width, height: 812 });
    await page.emulateMedia({ colorScheme });
    const nav = page.getByRole('navigation', {
      name: width < 768 ? '移动导航' : '主导航',
      exact: true,
    });
    await expect(nav.getByRole('link', { name: '我的', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: `output/playwright/m5-notebook-page-${width}-${colorScheme}-${info.project.name}.png`,
      fullPage: true,
    });
  }
  await page.setViewportSize({ width: 320, height: 812 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  await expect(page.getByLabel('想法', { exact: true })).toHaveValue('笔记本里检索这段想法。');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({
    path: `output/playwright/m5-editor-320-dark-${info.project.name}.png`,
    fullPage: true,
  });
  await page.getByLabel('想法', { exact: true }).fill('笔记本里检索这段想法。已复核。');
  await page.getByRole('button', { name: '保存笔记', exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({
    path: `output/playwright/m5-editor-actions-320-dark-${info.project.name}.png`,
  });
  await page.getByRole('button', { name: '保存笔记', exact: true }).click();
  await expect(page.getByTestId('notebook-entry')).toContainText('已复核。');
  await page.getByRole('link', { name: `前往原文：${quote}`, exact: true }).click();
  await waitForReader(page);
  await expect(page).toHaveURL(new RegExp(`/read/${bookId}$`));
  const frame = page.frames().find((frame) => frame.url().startsWith('blob:'))!;
  await expect(frame.locator('#note-target')).toBeInViewport();
  await showReaderControls(page);
  await page
    .getByRole('link', { name: '我的书架', exact: true })
    .or(page.getByRole('link', { name: '返回书架', exact: true }))
    .click();
  await page.goto('/settings/device');
  await page.goto('/notebook?manage=true');
  await expect(page.getByRole('heading', { name: '我的笔记', exact: true })).toBeVisible();
  await expect(page.getByLabel('笔记范围', { exact: true })).toHaveValue('');
});

test('failed note writes retain selection and editor text, and a durable draft can be resumed', async ({
  page,
}, info) => {
  await login(page);
  await upload(page, { body });
  await open(page);
  const initialHost = await page.getByTestId('reader-host').boundingBox();
  expect(initialHost).not.toBeNull();
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    Object.assign(window, { failNoteWrite: true });
    IDBObjectStore.prototype.put = function (...args: Parameters<IDBObjectStore['put']>) {
      if (
        this.name === 'annotations' &&
        (window as unknown as { failNoteWrite: boolean }).failNoteWrite
      )
        throw new DOMException('Test quota exceeded', 'QuotaExceededError');
      return put.apply(this, args);
    };
  });
  await select(page);
  await page.getByRole('toolbar').getByRole('button', { name: '直线', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('笔记未保存');
  expect(await page.getByTestId('reader-host').boundingBox()).toEqual(initialHost);
  expect(await annotations(page)).toEqual([]);
  expect(await localActions(page)).toEqual([]);
  await expect(page.getByRole('toolbar', { name: '选文操作' })).toBeVisible();
  await page.screenshot({
    path: `output/playwright/reader-note-save-failed-${info.project.name}.png`,
  });
  await page.evaluate(() => Object.assign(window, { failNoteWrite: false }));
  await page.getByRole('toolbar').getByRole('button', { name: '写想法', exact: true }).click();
  await page.getByLabel('想法', { exact: true }).fill('未提交也应保留的草稿 😀');
  await expect(page.getByText(/草稿已保存在此设备/)).toBeVisible();
  await page.getByRole('button', { name: '关闭想法', exact: true }).click();
  await showReaderControls(page);
  await page.getByRole('button', { name: '笔记', exact: true }).click();
  await page.goto(`/notebook?manage=true&book=${new URL(page.url()).pathname.split('/').at(-1)}`);
  await page.getByRole('button', { name: /草稿 1/ }).click();
  await expect(page.getByTestId('draft-entry')).toContainText('未提交也应保留的草稿 😀');
  await page.screenshot({
    path: 'output/playwright/m7-drafts-' + info.project.name + '.png',
    fullPage: true,
  });
  await page.getByRole('button', { name: '继续编辑草稿', exact: true }).click();
  await expect(page.getByLabel('想法', { exact: true })).toHaveValue('未提交也应保留的草稿 😀');
  await page.getByRole('button', { name: '保存笔记', exact: true }).click();
  await expect.poll(async () => (await annotations(page)).length).toBe(1);
  expect((await annotations(page))[0]?.effective?.note).toBe('未提交也应保留的草稿 😀');
});

test('saving a resumed draft uses its text and retains unrelated style changes', async ({
  page,
}) => {
  await login(page);
  await upload(page, { body });
  await open(page);
  await select(page);
  await page.getByRole('toolbar').getByRole('button', { name: '高亮', exact: true }).click();
  await expect.poll(async () => (await annotations(page)).length).toBe(1);
  await showReaderControls(page);
  await page.getByRole('button', { name: '笔记', exact: true }).click();
  await page.goto(`/notebook?manage=true&book=${new URL(page.url()).pathname.split('/').at(-1)}`);
  const leaveDraft = async (text: string) => {
    await page.getByRole('button', { name: '编辑', exact: true }).click();
    await page.getByLabel('想法', { exact: true }).fill(text);
    await expect(page.getByText(/草稿已保存在此设备/)).toBeVisible();
    await page.getByRole('button', { name: '返回笔记', exact: true }).click();
  };
  const resume = async () => {
    await page.getByRole('button', { name: /草稿 1/ }).click();
    await page.getByRole('button', { name: '继续编辑草稿', exact: true }).click();
  };
  await leaveDraft('尚未提交的想法');
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  await page.getByRole('button', { name: '湖蓝', exact: true }).click();
  await page.getByRole('button', { name: '保存笔记', exact: true }).click();
  await resume();
  await expect(page.getByRole('button', { name: '湖蓝', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.getByRole('button', { name: '保存笔记', exact: true }).click();
  await expect
    .poll(async () => (await annotations(page))[0]?.effective)
    .toMatchObject({
      color: '#6c9ed8',
      note: '尚未提交的想法',
    });
  await page.getByRole('button', { name: '笔记 1', exact: true }).click();
  await leaveDraft('保留这份旧草稿');
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  await page.getByLabel('想法', { exact: true }).fill('另一处更新后的想法');
  await page.getByRole('button', { name: '保存笔记', exact: true }).click();
  await resume();
  await page.getByRole('button', { name: '保存笔记', exact: true }).click();
  await expect(page.getByRole('button', { name: '草稿 0', exact: true })).toBeVisible();
  expect((await annotations(page))[0]?.effective).toMatchObject({
    color: '#6c9ed8',
    note: '保留这份旧草稿',
  });
});

test('anchor verification repairs a valid CFI with wrong text, handles ambiguity independently and cancels without orphans', async ({
  page,
}) => {
  await startReaderHarness(page);
  const data = await page.evaluate(async () => {
    const hit = (await window.readerHarness.search('晨光落在纸页上，阅读的位置应该留下。'))[0]!;
    const wrong = (await window.readerHarness.search('脚注内容'))[0]!;
    const quote = await window.readerHarness.quote(hit.cfi);
    return { hit, wrong, quote };
  });
  const good: ReaderAnchorInput = {
    annotationId: 'good',
    cfi: data.hit.cfi,
    chapterHref: data.hit.chapterHref,
    quoteExact: data.quote!.exact,
    quotePrefix: data.quote!.prefix,
    quoteSuffix: data.quote!.suffix,
  };
  const inputs = [
    good,
    { ...good, annotationId: 'moved', cfi: data.wrong.cfi },
    {
      ...good,
      annotationId: 'ambiguous',
      cfi: data.wrong.cfi,
      quoteExact: '清晨的山路很安静',
      quotePrefix: null,
      quoteSuffix: null,
    },
    { ...good, annotationId: 'missing', cfi: data.wrong.cfi, quoteExact: '这句话不在书中' },
    {
      ...good,
      annotationId: 'cross-node',
      cfi: data.wrong.cfi,
      quoteExact: '你好 世界 😀',
      quotePrefix: null,
      quoteSuffix: null,
    },
  ];
  const before = await page.evaluate(() => window.readerHarness.state());
  const results = await page.evaluate((inputs) => window.readerHarness.resolve(inputs), inputs);
  expect(results.map((result) => result.status)).toEqual([
    'resolved',
    'reanchored',
    'orphaned',
    'orphaned',
    'reanchored',
  ]);
  expect(results[2]).toMatchObject({ reason: 'ambiguous' });
  expect(results[3]).toMatchObject({ reason: 'not-found' });
  expect(inputs[1]!.cfi).toBe(data.wrong.cfi);
  const after = await page.evaluate(() => window.readerHarness.state());
  expect(after.locator).toEqual(before.locator);
  expect(after.relocations).toEqual(before.relocations);
  expect(
    await page.evaluate((inputs) => window.readerHarness.resolve(inputs, 1), inputs),
  ).toHaveLength(1);
  await page.evaluate(() => window.readerHarness.close());
});

test('a downloaded book keeps editable notes and exports after a browser restart with the server stopped', async ({
  browserName,
}) => {
  const preview = await startPreview();
  const profile = await mkdtemp(path.join(tmpdir(), 'cubereader-m5-'));
  const browserType = { chromium, firefox, webkit }[browserName];
  const options = {
    ignoreHTTPSErrors: true,
    ...(browserName === 'chromium' ? { args: ['--ignore-certificate-errors'] } : {}),
  };
  let context = await browserType.launchPersistentContext(profile, options);
  try {
    const page = await context.newPage();
    await login(page, preview.origin);
    await upload(page, { body });
    await page.getByRole('button', { name: '下载到设备', exact: true }).click();
    await expect(page.getByRole('button', { name: '删除本地下载', exact: true })).toBeVisible();
    await open(page);
    await select(page);
    await page.getByRole('toolbar').getByRole('button', { name: '高亮', exact: true }).click();
    await expect.poll(async () => (await annotations(page)).length).toBe(1);
    const url = page.url();
    await page.goto(preview.origin + '/settings/device');
    await expect(page.getByText('已准备好', { exact: true })).toBeVisible();
    await context.close();
    await preview.stop();
    context = await browserType.launchPersistentContext(profile, options);
    if (browserName !== 'webkit') await context.setOffline(true);
    const cold = await context.newPage();
    await cold.goto(url);
    await waitForReader(cold);
    await showReaderControls(cold);
    await cold.getByRole('button', { name: '笔记', exact: true }).click();
    await expect(cold.getByTestId('notebook-entry')).toContainText(quote);
    await cold.goto(
      preview.origin + `/notebook?manage=true&book=${new URL(url).pathname.split('/').at(-1)}`,
    );
    await cold.getByRole('button', { name: '编辑', exact: true }).click();
    await cold.getByLabel('想法', { exact: true }).fill('离线冷启动后的想法');
    await cold.getByRole('button', { name: '保存笔记', exact: true }).click();
    await expect(cold.getByTestId('notebook-entry')).toContainText('离线冷启动后的想法');
    const downloaded = cold.waitForEvent('download');
    await cold.getByRole('button', { name: '导出 Markdown', exact: true }).click();
    expect(await downloadText(await downloaded)).toContain('离线冷启动后的想法');
  } finally {
    await context.close();
    await preview.dispose();
    await rm(profile, { recursive: true, force: true });
  }
});
