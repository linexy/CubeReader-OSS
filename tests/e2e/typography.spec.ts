import { test, expect, type Page, type Route } from '@playwright/test';
import {
  nextPage,
  login,
  upload,
  open,
  localActions,
  saved,
  showReaderControls,
  waitForReader,
  setReaderTheme,
} from '../helpers/reader';
import { startReaderHarness as harness } from '../helpers/browserReaderHarness';

async function settings(page: Page) {
  await showReaderControls(page);
  await page.getByRole('button', { name: '阅读设置', exact: true }).click();
}

test('full typography persists locally and never edits the saved reading intent', async ({
  page,
}, info) => {
  await login(page);
  await upload(page);
  await open(page);
  await nextPage(page);
  await saved(page);
  const before = await localActions(page);
  await settings(page);
  await page.getByLabel('排版模式', { exact: true }).selectOption('comfortable');
  const fonts = page.getByRole('group', { name: '字体', exact: true });
  await expect(fonts.getByRole('button')).toHaveText([
    '系统宋体',
    '思源宋体',
    '霞鹜文楷',
  ]);
  await expect(page.getByLabel('正文主题', { exact: true })).toHaveCount(0);
  for (const [id, label, family] of [
    ['app-lxgw-wenkai', '霞鹜文楷', 'CubeReader WenKai'],
  ]) {
    await fonts.getByRole('button', { name: label!, exact: true }).click();
    await expect(page.getByTestId('reader-font-status')).toContainText(`已应用${label}`);
    const frame = page.frames().find((frame) => frame.url().startsWith('blob:'))!;
    await expect
      .poll(() =>
        frame
          .locator('p')
          .first()
          .evaluate((node) => getComputedStyle(node).fontWeight),
      )
      .toBe(id === 'app-lxgw-wenkai' ? '600' : '400');
    await expect
      .poll(() =>
        frame.evaluate(
          (family) =>
            Array.from(document.fonts).some(
              (face) => face.family.replace(/["']/g, '') === family && face.status === 'loaded',
            ),
          family,
        ),
      )
      .toBe(true);
    if (id === 'app-lxgw-wenkai') {
      await page
        .getByRole('button', { name: '收起阅读面板', exact: true })
        .click({ position: { x: 5, y: 5 } });
      await page.screenshot({ path: `output/playwright/wenkai-${info.project.name}.png` });
      await settings(page);
    }
  }
  await fonts.getByRole('button', { name: '思源宋体', exact: true }).click();
  await expect(page.getByTestId('reader-font-status')).toContainText('已应用思源宋体');
  for (const [label, value] of [
    ['字号', '24'],
    ['行距', '2'],
    ['字距', '0.5'],
    ['段间距', '1'],
    ['首行缩进', '1'],
    ['页边距', '32'],
    ['对齐方式', 'justify'],
    ['分栏', 'single'],
  ] as const)
    await page.getByLabel(label, { exact: true }).selectOption(value);
  await setReaderTheme(page, 'sepia');
  await expect
    .poll(async () => {
      const frame = page.frames().find((frame) => frame.url().startsWith('blob:'))!;
      return frame
        .locator('p')
        .first()
        .evaluate((node) => {
          const style = getComputedStyle(node);
          return [
            style.fontSize,
            style.lineHeight,
            style.letterSpacing,
            style.textIndent,
            style.textAlign,
            style.fontFamily.replace(/["']/g, ''),
          ];
        });
    })
    .toEqual([
      '24px',
      '48px',
      '0.5px',
      '24px',
      'justify',
      'CubeReader Noto Serif SC, Songti SC, serif',
    ]);
  await page.reload();
  await waitForReader(page);
  expect(await localActions(page)).toEqual(before);
  await settings(page);
  await expect(fonts.getByRole('button', { name: '思源宋体', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('.reader-screen')).toHaveAttribute('data-reader-theme', 'sepia');
  for (const [label, value] of [
    ['字号', '24'],
    ['行距', '2'],
    ['字距', '0.5'],
    ['段间距', '1'],
    ['首行缩进', '1'],
    ['页边距', '32'],
    ['对齐方式', 'justify'],
    ['分栏', 'single'],
  ] as const)
    await expect(page.getByLabel(label, { exact: true })).toHaveValue(value);
  await fonts.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `output/playwright/typography-settings-${info.project.name}.png` });
  await page.getByLabel('排版模式', { exact: true }).selectOption('publisher');
  for (const button of await fonts.getByRole('button').all()) await expect(button).toBeDisabled();
  await page.getByRole('button', { name: '恢复默认排版', exact: true }).click();
  await expect(page.locator('.reader-screen')).toHaveAttribute('data-reader-theme', 'sepia');
  await expect(fonts.getByRole('button', { name: '思源宋体', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: '关闭面板', exact: true })).toHaveCount(0);
  await page
    .getByRole('button', { name: '收起阅读面板', exact: true })
    .click({ position: { x: 5, y: 5 } });
  await expect(page.getByRole('complementary', { name: '排版设置' })).toHaveCount(0);
  for (const width of [1280, 375, 320]) {
    await page.setViewportSize({ width, height: 812 });
    await settings(page);
    const fontBoxes = await fonts.getByRole('button').evaluateAll((buttons) =>
      buttons.map((button) => {
        const { x, y, width, height } = button.getBoundingClientRect();
        return { x, y, width, height, fits: button.scrollWidth <= button.clientWidth };
      }),
    );
    expect(new Set(fontBoxes.map((box) => box.y)).size).toBe(1);
    expect(
      fontBoxes.every((box) => box.fits && box.height >= 44 && box.x + box.width <= width),
    ).toBe(true);
    await page.screenshot({
      path: `output/playwright/typography-fonts-${width}-${info.project.name}.png`,
    });
    await page.getByRole('button', { name: '阅读设置', exact: true }).click();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
  }
  expect(await localActions(page)).toEqual(before);
  await page.screenshot({ path: `output/playwright/typography-320-${info.project.name}.png` });
});

test.describe('font failure and cancellation', () => {
  test.use({ serviceWorkers: 'block' });
  test('failed font downloads show the actual fallback and a successful retry', async ({
    page,
  }) => {
    await login(page);
    await page.route('**/assets/fonts/*.woff2', (route) =>
      route.fulfill({ status: 503, body: 'unavailable' }),
    );
    await upload(page);
    await open(page);
    await settings(page);
    await expect(page.getByRole('button', { name: '思源宋体', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByTestId('reader-font-status')).toContainText('已使用系统宋体');
    expect(await localActions(page)).toEqual([]);
    await expect(
      page.getByRole('button', { name: '字体未加载 · 重试', exact: true }),
    ).toBeVisible();
    await page.unroute('**/assets/fonts/*.woff2');
    await page.getByRole('button', { name: '字体未加载 · 重试', exact: true }).click();
    await expect(page.getByTestId('reader-font-status')).toContainText('已应用思源宋体');
    const frame = page.frames().find((frame) => frame.url().startsWith('blob:'))!;
    expect(
      await frame.evaluate(() =>
        Array.from(document.fonts)
          .filter((face) => face.family.includes('CubeReader'))
          .some((face) => face.status === 'loaded'),
      ),
    ).toBe(true);
    expect(await localActions(page)).toEqual([]);
  });
  test('a slow font request is superseded without losing rapid edits or showing stale results', async ({
    page,
  }) => {
    await login(page);
    await upload(page);
    await open(page);
    await settings(page);
    // A fresh engine must start with a system font; the app defaults to the bundled font.
    await page.getByRole('button', { name: '系统宋体', exact: true }).click();
    await expect(page.getByTestId('reader-font-status')).toContainText('已应用系统宋体');
    await page.reload();
    await waitForReader(page);
    await settings(page);
    const pending: Route[] = [];
    await page.route('**/assets/fonts/*.woff2', (route) => {
      pending.push(route);
    });
    await page.getByLabel('排版模式', { exact: true }).selectOption('comfortable');
    await page.getByRole('button', { name: '思源宋体', exact: true }).click();
    await expect.poll(() => pending.length).toBeGreaterThan(0);
    await page.getByLabel('字号', { exact: true }).selectOption('28');
    await page.getByLabel('字距', { exact: true }).selectOption('0.5');
    await page.getByRole('button', { name: '系统宋体', exact: true }).click();
    await expect(page.getByTestId('reader-font-status')).toContainText('已应用系统宋体');
    await Promise.allSettled(pending.map((route) => route.abort()));
    await page.unroute('**/assets/fonts/*.woff2');
    await page.reload();
    await waitForReader(page);
    await settings(page);
    await expect(page.getByRole('button', { name: '系统宋体', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByLabel('字号', { exact: true })).toHaveValue('28');
    await expect(page.getByLabel('字距', { exact: true })).toHaveValue('0.5');
    expect(await localActions(page)).toEqual([]);
  });
  test('closing during a font request cancels the old session and leaves the next reader intact', async ({
    page,
  }) => {
    const sample = await harness(page, { respectPublisherStyles: true });
    const pending: Route[] = [];
    await page.route('**/assets/fonts/*.woff2', (route) => {
      pending.push(route);
    });
    const changing = page.evaluate(() =>
      window.readerHarness
        .preferences({ respectPublisherStyles: false, fontFamily: 'app-cjk-serif' })
        .then(
          () => 'completed',
          (error) => (error as Error).name,
        ),
    );
    await expect.poll(() => pending.length).toBeGreaterThan(0);
    await page.evaluate(() => window.readerHarness.close());
    expect(await changing).toBe('AbortError');
    await page.evaluate((input) => window.readerHarness.open(input), sample.input);
    await Promise.allSettled(pending.map((route) => route.abort()));
    await expect(page.locator('#reader-test-host')).toHaveCount(1);
    const state = await page.evaluate(() => window.readerHarness.state());
    expect(state.typography?.status).toBe('publisher');
    expect(state.errors).toEqual([]);
    await page.evaluate(() => window.readerHarness.close());
  });
});

test('overlays use independent IDs, replay after chapter changes, and survive typography without changing CFI text', async ({
  page,
}, info) => {
  await harness(page);
  const first = await page.evaluate(
    async () => (await window.readerHarness.search('晨光落在纸页上，阅读的位置应该留下。'))[0]!,
  );
  const second = await page.evaluate(
    async () => (await window.readerHarness.search('脚注内容'))[0]!,
  );
  expect(first).toBeTruthy();
  expect(second).toBeTruthy();
  await page.evaluate((cfi) => window.readerHarness.goTo(cfi), first.cfi);
  const before = await page.evaluate((cfi) => window.readerHarness.capture(cfi), first.cfi);
  await page.evaluate(
    ({ cfi }) =>
      window.readerHarness.annotations([
        { id: 'a', cfi, kind: 'highlight', color: '#ffe082' },
        { id: 'b', cfi, kind: 'underline', color: '#2196f3' },
        { id: 'c', cfi, kind: 'wavy', color: '#ef5350' },
      ]),
    first,
  );
  const overlays = () => page.evaluate(() => window.readerHarness.overlays());
  expect((await page.evaluate(() => window.readerHarness.state())).errors).toEqual([]);
  await expect.poll(overlays).toHaveLength(3);
  expect((await overlays()).find((overlay) => overlay.id === 'c')?.shapes).toContain('path');
  expect((await page.evaluate((cfi) => window.readerHarness.capture(cfi), first.cfi)).body).toBe(
    before.body,
  );
  const frame = page.frames().find((frame) => frame.url().startsWith('blob:'))!;
  const paragraph = frame.locator('#anchor');
  const position = await paragraph.evaluate((node) => {
    const range = document.createRange();
    range.setStart(node.firstChild!, 0);
    range.setEnd(node.firstChild!, 1);
    const text = range.getBoundingClientRect();
    const box = node.getBoundingClientRect();
    return { x: text.x - box.x + text.width / 2, y: text.y - box.y + text.height / 2 };
  });
  await paragraph.click({ position });
  await expect
    .poll(() => page.evaluate(() => window.readerHarness.state().activations.at(-1)))
    .toBe('c');
  await page.evaluate(
    (cfi) => window.readerHarness.update({ id: 'a', cfi, kind: 'underline', color: '#00aa55' }),
    first.cfi,
  );
  await page.evaluate(() => window.readerHarness.remove('b'));
  await expect.poll(overlays).toHaveLength(2);
  expect((await overlays()).find((overlay) => overlay.id === 'a')?.fill).toBe('#00aa55');
  await page.evaluate((cfi) => window.readerHarness.goTo(cfi), second.cfi);
  await expect.poll(overlays).toHaveLength(0);
  await page.evaluate(
    (cfi) => window.readerHarness.add({ id: 'd', cfi, kind: 'highlight', color: '#ffe082' }),
    second.cfi,
  );
  await expect.poll(overlays).toHaveLength(1);
  await page.evaluate((cfi) => window.readerHarness.goTo(cfi), first.cfi);
  await expect.poll(overlays).toHaveLength(2);
  await page.evaluate(() =>
    window.readerHarness.preferences({
      respectPublisherStyles: false,
      fontFamily: 'app-cjk-serif',
      fontSize: 24,
      paragraphSpacing: 1,
    }),
  );
  await page.evaluate(() =>
    window.readerHarness.preferences({
      fontFamily: 'system-serif',
      fontSize: 32,
      flow: 'scrolled',
    }),
  );
  await page.setViewportSize({ width: 1000, height: 700 });
  await expect
    .poll(() => page.evaluate((cfi) => window.readerHarness.capture(cfi).visible, first.cfi))
    .toBe(true);
  expect((await page.evaluate((cfi) => window.readerHarness.capture(cfi), first.cfi)).text).toBe(
    before.text,
  );
  await expect.poll(overlays).toHaveLength(2);
  const state = await page.evaluate(() => window.readerHarness.state());
  expect(state.relocations.every((event) => event.cause.source !== 'user')).toBe(true);
  expect(state.errors).toEqual([]);
  await page.screenshot({ path: `output/playwright/typography-overlay-${info.project.name}.png` });
  await page.evaluate(
    (cfi) =>
      window.readerHarness.annotations([
        { id: 'valid', cfi, kind: 'highlight', color: '#ffe082' },
        { id: 'bad', cfi: 'epubcfi(/6/9998!/4/2)', kind: 'highlight', color: '#ffe082' },
      ]),
    first.cfi,
  );
  await expect.poll(overlays).toHaveLength(1);
  expect((await page.evaluate(() => window.readerHarness.state())).errors).toHaveLength(1);
  await page.evaluate(() => window.readerHarness.annotations([]));
  await expect.poll(overlays).toHaveLength(0);
  await page.evaluate(() => window.readerHarness.close());
  await expect(page.locator('#reader-test-host')).toHaveCount(0);
});

test('publisher fonts, Ruby, tables and code remain intact, and auto and double layouts differ', async ({
  page,
}) => {
  await harness(page, { respectPublisherStyles: true });
  const frame = page.frames().find((frame) => frame.url().startsWith('blob:'))!;
  expect(
    await frame.evaluate(() =>
      Array.from(document.fonts).some(
        (face) => face.family.includes('Publisher Serif') && face.status === 'loaded',
      ),
    ),
  ).toBe(true);
  await expect(frame.locator('ruby')).toHaveCount(2);
  await expect(frame.locator('table td')).toHaveCount(4);
  await expect(frame.locator('pre')).toHaveCSS('white-space', 'pre');
  const original = await frame.locator('pre').textContent();
  await page.setViewportSize({ width: 1000, height: 700 });
  await page.evaluate(() =>
    window.readerHarness.preferences({ respectPublisherStyles: false, spread: 'auto' }),
  );
  await expect.poll(() => page.evaluate(() => window.readerHarness.layout().maxColumns)).toBe('1');
  await page.evaluate(() => window.readerHarness.preferences({ spread: 'double' }));
  await expect.poll(() => page.evaluate(() => window.readerHarness.layout().maxColumns)).toBe('2');
  await expect(frame.locator('pre')).toHaveCSS('white-space', 'pre');
  expect(await frame.locator('pre').textContent()).toBe(original);
  await page.setViewportSize({ width: 320, height: 812 });
  await expect.poll(() => page.evaluate(() => window.readerHarness.layout().maxColumns)).toBe('1');
  expect((await page.evaluate(() => window.readerHarness.state())).errors).toEqual([]);
  await page.evaluate(() => window.readerHarness.close());
});
