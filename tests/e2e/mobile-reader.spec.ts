import { test, expect } from '@playwright/test';
import {
  login,
  upload,
  localActions,
  saved,
  showReaderControls,
  setReaderTheme,
} from '../helpers/reader';

test('iOS PWA launch exposes the themed status-bar surface before JavaScript runs', async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({
    baseURL: baseURL!,
    ignoreHTTPSErrors: true,
    javaScriptEnabled: false,
  });
  try {
    const page = await context.newPage();
    await page.goto('/');
    await expect(page.locator('meta[name="apple-mobile-web-app-capable"]')).toHaveAttribute(
      'content',
      'yes',
    );
    await expect(page.locator('meta[name="viewport"]')).toHaveAttribute(
      'content',
      /viewport-fit=cover/,
    );
    await expect(
      page.locator('meta[name="apple-mobile-web-app-status-bar-style"]'),
    ).toHaveAttribute('content', 'black-translucent');
    await expect(page.locator('#app-chrome')).toHaveCount(1);
  } finally {
    await context.close();
  }
});

test('status-bar surface follows saved reader themes and ignores obsolete dimming settings', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await login(page);
  const safeArea = () => page.addStyleTag({ content: ':root { --app-safe-top: 48px; }' });
  const chrome = page.locator('#app-chrome');
  const assertChrome = async (color: string) => {
    await expect(chrome).toHaveCSS('background-color', color);
    await expect(page.locator('html')).toHaveCSS('background-color', color);
    await expect(page.locator('body')).toHaveCSS('background-color', color);
    await expect(chrome).toHaveCSS('height', '48px');
    expect((await chrome.boundingBox())!.y).toBe(0);
    await expect(
      page.locator('meta[name="apple-mobile-web-app-status-bar-style"]'),
    ).toHaveAttribute('content', 'black-translucent');
  };
  await safeArea();
  for (const [colorScheme, color] of [
    ['dark', 'rgb(0, 0, 0)'],
    ['light', 'rgb(255, 255, 255)'],
  ] as const) {
    await page.emulateMedia({ colorScheme });
    await assertChrome(color);
    await expect(page.locator('.app-shell')).toHaveCSS('padding-top', '48px');
  }
  await upload(page);
  await page.evaluate(() => localStorage.setItem('cubereader:reader-brightness', '20'));
  await page.getByRole('link', { name: '开始阅读', exact: true }).click();
  const screen = page.locator('.reader-screen');
  await expect(screen).toHaveAttribute('data-reader-ready', 'true');
  const chapter = page.frames().find((frame) => frame.url().startsWith('blob:'))!;
  await safeArea();
  await showReaderControls(page);
  const before = await localActions(page);
  const progress = await page.getByTestId('reading-page-progress').textContent();
  await page.getByRole('button', { name: '阅读主题', exact: true }).click();
  const appearance = page.getByRole('complementary', { name: '阅读主题', exact: true });
  await expect(appearance.getByRole('button')).toHaveCount(3);
  await expect(appearance.getByRole('slider')).toHaveCount(0);
  await expect(page.locator('.reader-dimmer')).toHaveCount(0);
  await expect(screen).toHaveAttribute('data-reader-theme', 'light');
  const bounds = await page.getByTestId('reader-host').boundingBox();
  for (const [theme, label, color, hex] of [
    ['light', '白色', 'rgb(248, 248, 250)', '#f8f8fa'],
    ['sepia', '护眼', 'rgb(243, 236, 216)', '#f3ecd8'],
    ['dark', '夜间', 'rgb(0, 0, 0)', '#000000'],
  ] as const) {
    const option = appearance.getByRole('button', { name: label, exact: true });
    await option.click();
    await expect(option).toHaveAttribute('aria-pressed', 'true');
    await expect(screen).toHaveAttribute('data-reader-theme', theme);
    await assertChrome(color);
    await expect(chapter.locator('html')).toHaveCSS('background-color', color);
    await expect(screen).toHaveCSS('padding-top', '48px');
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', hex);
    expect(await page.getByTestId('reader-host').boundingBox()).toEqual(bounds);
    await page.screenshot({
      path: `output/playwright/pwa-status-surface-${theme}-${info.project.name}.png`,
    });
  }
  expect(await page.getByTestId('reader-host').boundingBox()).toEqual(bounds);
  expect(await page.getByTestId('reading-page-progress').textContent()).toBe(progress);
  expect(await localActions(page)).toEqual(before);
  await page.reload();
  await expect(screen).toHaveAttribute('data-reader-ready', 'true');
  await expect(screen).toHaveAttribute('data-reader-theme', 'dark');
  await expect(page.locator('.reader-dimmer')).toHaveCount(0);
  await safeArea();
  await assertChrome('rgb(0, 0, 0)');
  await showReaderControls(page);
  await page.getByRole('button', { name: '阅读设置', exact: true }).click();
  await page.getByRole('button', { name: '恢复默认排版', exact: true }).click();
  await expect(screen).toHaveAttribute('data-reader-theme', 'dark');
  await expect(page.locator('.reader-dimmer')).toHaveCount(0);
  await page.getByRole('button', { name: '阅读主题', exact: true }).click();
  await expect(appearance.getByRole('slider')).toHaveCount(0);
  const selectedTheme = appearance.getByRole('button', { name: '夜间', exact: true });
  await expect(selectedTheme).toBeFocused();
  await selectedTheme.press('Escape');
  await expect(appearance).toBeHidden();
  await expect(page.getByRole('button', { name: '阅读主题', exact: true })).toBeFocused();
  expect(await localActions(page)).toEqual(before);
  await page.getByRole('link', { name: '返回书架', exact: true }).click();
  await expect(page.locator('.reader-dimmer')).toHaveCount(0);
  await assertChrome('rgb(255, 255, 255)');
  await expect(page.locator('.app-shell')).toHaveCSS('padding-top', '48px');
});

test('chapter caption keeps clear of the first body line in a safe-area reader', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await login(page);
  await upload(page);
  await page.getByRole('link', { name: '开始阅读', exact: true }).click();
  await expect(page.locator('.reader-screen')).toHaveAttribute('data-reader-ready', 'true');

  // iPhone standalone mode can expose a large top safe area while keeping the reader viewport.
  await page.addStyleTag({ content: ':root { --app-safe-top: 62px; }' });
  await showReaderControls(page);
  await page.getByRole('button', { name: '收起阅读工具栏', exact: true }).press('Enter');
  // Remove keyboard-only focus affordances for the touch-reading screenshot.
  await page
    .getByRole('button', { name: '显示阅读工具栏', exact: true })
    .evaluate((node) => node.blur());
  const caption = await page.locator('.reader-page-caption').boundingBox();
  const host = await page.getByTestId('reader-host').boundingBox();
  expect(caption).not.toBeNull();
  expect(host).not.toBeNull();
  expect(caption!.y + caption!.height).toBeLessThanOrEqual(host!.y);
  // Reserve the safe area once, then a compact caption row and a two-pixel gap.
  expect(caption!.y).toBe(66);
  expect(caption!.height).toBe(16);
  expect(host!.y).toBe(84);
  const typography = await page.locator('foliate-view').evaluate((node) => {
    const view = node as unknown as HTMLElement & {
      renderer?: {
        getContents: () => Array<{ doc: Document }>;
        getAttribute: (name: string) => string | null;
      };
    };
    const doc = view.renderer?.getContents()[0]?.doc;
    const first = doc?.body.firstElementChild;
    return {
      margin: view.renderer?.getAttribute('margin') ?? null,
      firstMarginTop: first ? getComputedStyle(first).marginBlockStart : null,
    };
  });
  expect(typography).toEqual({ margin: '12px', firstMarginTop: '0px' });
  await page.screenshot({ path: `output/playwright/reader-compact-${info.project.name}.png` });
  await page.locator('.reader-page-caption').evaluate((node) => {
    node.textContent = '很长的章节标题'.repeat(20);
  });
  expect((await page.locator('.reader-page-caption').boundingBox())!.height).toBe(16);
});

test('touch long press and handles save a quote without a native selection', async ({
  page,
}, info) => {
  test.skip(!info.project.use.hasTouch, 'Requires coarse touch input');
  await login(page);
  await upload(page, {
    body: '<p id="touch-quote">沿着安静的山路慢慢走，<em>把风经过纸页的声音</em>记下来。读完这一页，再继续下一页。</p>',
  });
  await page.getByRole('link', { name: '开始阅读', exact: true }).click();
  await expect(page.locator('.reader-screen')).toHaveAttribute('data-reader-ready', 'true');
  const frame = page.frames().find((frame) => frame.url().startsWith('blob:'))!;
  const quote = frame.locator('#touch-quote');
  await expect(quote).toHaveCSS('user-select', 'none');
  // Exercise the DOM touch path; WebKit automation has no native iOS edit-menu UI.
  const emit = async (type: string, target: 'text' | 'end', point?: { x: number; y: number }) =>
    frame.evaluate(
      ({ type, target, point }) => {
        const element = document.querySelector(
          target === 'text' ? '#touch-quote' : '[data-selection-handle="end"]',
        )!;
        const range = document.createRange();
        range.setStart(document.querySelector('#touch-quote')!.firstChild!, 0);
        range.setEnd(document.querySelector('#touch-quote')!.firstChild!, 1);
        const rect =
          target === 'text' ? range.getBoundingClientRect() : element.getBoundingClientRect();
        const location = point ?? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        const touch = { identifier: 1, target: element, clientX: location.x, clientY: location.y };
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperties(event, {
          touches: { value: type === 'touchend' ? [] : [touch] },
          changedTouches: { value: [touch] },
        });
        element.dispatchEvent(event);
        return event.defaultPrevented;
      },
      { type, target, point },
    );
  const before = await localActions(page);
  await emit('touchstart', 'text');
  const toolbar = page.getByRole('toolbar', { name: '选文操作' });
  await expect(frame.locator('[data-selection-handle]')).toHaveCount(2);
  await expect(toolbar).toHaveCount(0);
  await expect(frame.locator('[data-selection-magnifier]')).toBeVisible();
  expect(await emit('touchend', 'text')).toBe(true);
  await expect(toolbar).toBeVisible();
  await expect(frame.locator('[data-selection-magnifier]')).toBeHidden();
  await expect(frame.locator('[data-selection-handle]')).toHaveCount(2);
  expect(await frame.evaluate(() => document.getSelection()?.isCollapsed)).toBe(true);
  const end = await frame.locator('#touch-quote em').evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    range.setStart(element.firstChild!, element.firstChild!.textContent!.length - 1);
    const rect = range.getBoundingClientRect();
    return { x: rect.right - 1, y: rect.top + rect.height / 2 };
  });
  expect(await emit('touchstart', 'end')).toBe(true);
  await expect(toolbar).toHaveCount(0);
  await expect(frame.locator('[data-selection-magnifier]')).toBeVisible();
  const originalHandle = await frame.locator('[data-selection-handle="end"]').elementHandle();
  expect(await emit('touchmove', 'end', end)).toBe(true);
  await frame.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await page.screenshot({ path: 'output/playwright/mobile-selection-magnifier.png' });
  expect(await originalHandle!.evaluate((element) => element.isConnected)).toBe(true);
  expect(await emit('touchend', 'end', end)).toBe(true);
  expect(await frame.evaluate(() => document.getSelection()?.isCollapsed)).toBe(true);
  expect(await localActions(page)).toEqual(before);
  await page.screenshot({ path: 'output/playwright/mobile-custom-touch-selection.png' });
  await toolbar.getByRole('button', { name: '直线', exact: true }).click();
  await expect(toolbar).toHaveCount(0);
  await expect(frame.locator('[data-selection-handle]')).toHaveCount(0);
  await expect
    .poll(
      async () =>
        (await localActions(page)).filter((item) => item.entityType === 'annotation').length,
    )
    .toBe(1);
  const annotation = (await localActions(page)).find((item) => item.entityType === 'annotation')!;
  expect(JSON.stringify(annotation)).toContain('沿着安静的山路慢慢走，把风经过纸页的声音');
});

test('phone tap zones dismiss open controls before turning pages', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 375, height: 812 });
  await login(page);
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute(
    'content',
    /maximum-scale=1.*user-scalable=no/,
  );
  await expect(page.locator('meta[name="apple-mobile-web-app-status-bar-style"]')).toHaveAttribute(
    'content',
    'black-translucent',
  );
  await upload(page, {
    body: Array.from(
      { length: 35 },
      (_, i) =>
        `<p id="paragraph-${i}">第 ${i + 1} 段。沿着安静的山路慢慢走，把风经过纸页的声音记下来。读完这一页，再继续下一页。</p>`,
    ).join(''),
  });
  await page.getByRole('link', { name: '开始阅读', exact: true }).click();
  const screen = page.locator('.reader-screen');
  const rail = page.getByRole('navigation', { name: '阅读工具栏', exact: true });
  const header = page.locator('.reader-header');
  const footer = page.locator('.reader-footer');
  const host = page.getByTestId('reader-host');
  await expect(screen).toHaveAttribute('data-reader-ready', 'true');
  await expect(rail).toBeHidden();
  const frame = page.frames().find((frame) => frame.url().startsWith('blob:'))!;
  await expect(frame.locator('#paragraph-0')).toBeInViewport();
  expect(
    await frame
      .locator('style[data-cubereader-callout-guard]')
      .evaluate((element) => element.textContent),
  ).toContain('-webkit-touch-callout: none');
  expect(
    await frame.locator('#paragraph-0').evaluate((element) => {
      const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      element.dispatchEvent(event);
      return event.defaultPrevented;
    }),
  ).toBe(true);
  const pageProgress = page.getByTestId('reading-page-progress');
  await expect(pageProgress).toBeVisible();
  await expect(pageProgress).toHaveText(/^\d+\/\d+$/);
  const openingPage = await pageProgress.textContent();
  expect(await localActions(page)).toEqual([]);

  const tap = async (fraction: number) => {
    const rect = (await host.boundingBox())!;
    const x = rect.x + rect.width * fraction;
    const y = rect.y + rect.height / 2;
    if (info.project.use.hasTouch) await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
  };
  const progress = async () => {
    const draft = (await localActions(page)).find(
      (intent) => intent.entityType === 'reading_state',
    )?.desired;
    return draft?.entityType === 'reading_state' ? draft.value.progress : 0;
  };

  // The second forward tap and the center tap happen inside an already shifted chapter iframe.
  await tap(0.92);
  await expect.poll(progress).toBeGreaterThan(0);
  await expect(pageProgress).not.toHaveText(openingPage!);
  await saved(page);
  await expect(rail).toBeHidden();
  await expect(frame.locator('#paragraph-0')).not.toBeInViewport();
  const firstPage = await progress();
  const beforeControls = await localActions(page);
  const bounds = await host.boundingBox();
  for (const fraction of [0.08, 0.92, 0.5]) {
    await tap(0.5);
    await expect(rail).toBeVisible();
    await expect(header).toBeVisible();
    await expect(footer).toBeHidden();
    expect(await host.boundingBox()).toEqual(bounds);
    expect(await localActions(page)).toEqual(beforeControls);

    await tap(fraction);
    await expect(rail).toBeHidden();
    await expect(header).toBeHidden();
    await expect(footer).toBeHidden();
    // A dismiss must not queue a page turn that only saves after the controls disappear.
    await page.waitForTimeout(350);
    expect(await localActions(page)).toEqual(beforeControls);
    expect(await host.boundingBox()).toEqual(bounds);
  }

  await tap(0.92);
  await expect.poll(progress).toBeGreaterThan(firstPage);
  await saved(page);
  await expect(rail).toBeHidden();
  await tap(0.08);
  await expect.poll(progress).toBe(firstPage);
  await saved(page);
  await expect(rail).toBeHidden();
  await tap(0.08);
  await expect.poll(progress).toBeLessThan(firstPage);
  await saved(page);
  await expect(frame.locator('#paragraph-0')).toBeInViewport();
  await expect(rail).toBeHidden();

  // Long presses in a page-turn zone still belong to selection, not navigation.
  const beforeHold = await localActions(page);
  const rect = (await host.boundingBox())!;
  await page.mouse.click(rect.x + rect.width * 0.92, rect.y + rect.height / 2, { delay: 600 });
  expect(await localActions(page)).toEqual(beforeHold);
  await expect(rail).toBeHidden();
  expect(errors).toEqual([]);
});

test('phone reading stays immersive through taps, selection, notes and responsive sheets', async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 375, height: 812 });
  await login(page);
  const quote = '读书的时候，把值得记住的句子留在页边。';
  const title = await upload(page, {
    body: `<p><span id="mobile-quote">${quote}</span></p><p id="mobile-plain">有些想法会随着重读变得清晰。先放慢一点，给文字留出空间。</p><p><a id="chapter-link" href="second.xhtml">读下一章</a></p>`,
  });
  await page.getByRole('link', { name: '返回书架', exact: true }).click();
  await page.getByRole('link', { name: `查看《${title}》`, exact: true }).click();
  await expect(page).toHaveURL(/\/read\//);
  const screen = page.locator('.reader-screen');
  const rail = page.getByRole('navigation', { name: '阅读工具栏', exact: true });
  await expect(screen).toHaveAttribute('data-reader-ready', 'true');
  await expect(rail).toBeHidden();
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#f8f8fa');
  const assertChrome = async (color: string) => {
    const paints = await page.evaluate(() =>
      [document.documentElement, document.body, document.getElementById('app-chrome')!].map(
        (el) => getComputedStyle(el).backgroundColor,
      ),
    );
    expect(paints).toEqual([color, color, color]);
  };
  await assertChrome('rgb(248, 248, 250)');
  const baseline = await localActions(page);
  const host = page.getByTestId('reader-host');
  const bounds = await host.boundingBox();
  const frame = page.frames().find((frame) => frame.url().startsWith('blob:'))!;
  const plain = frame.locator('#mobile-plain');
  const tap = () => (info.project.use.hasTouch ? plain.tap() : plain.click());
  await page.screenshot({ path: `output/playwright/mobile-immersive-${info.project.name}.png` });

  await tap();
  await expect(rail).toBeVisible();
  await expect(rail.getByRole('button')).toHaveCount(5);
  expect(await host.boundingBox()).toEqual(bounds);
  expect(await localActions(page)).toEqual(baseline);
  await expect(page.locator('.reader-mobile-close')).toHaveCount(0);
  await expect(page.locator('.reader-footer')).toBeHidden();
  await expect(page.getByTestId('reading-page-progress')).toBeVisible();
  await page.screenshot({ path: `output/playwright/mobile-controls-${info.project.name}.png` });
  await tap();
  await expect(rail).toBeHidden();
  expect(await host.boundingBox()).toEqual(bounds);
  await plain.click({ delay: 600 });
  await expect(rail).toBeHidden();
  expect(await localActions(page)).toEqual(baseline);

  await frame.locator('#mobile-quote').evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    // This scenario tests native/keyboard selection and annotation persistence.
    // The separate touch test exercises the production long-press path without this override.
    document.documentElement.removeAttribute('data-touch-selection');
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  });
  const selection = page.getByRole('toolbar', { name: '选文操作' });
  await expect(selection).toBeVisible();
  await expect(rail).toBeHidden();
  await selection.getByRole('button', { name: '直线', exact: true }).click();
  await expect(selection).toHaveCount(0);
  await expect
    .poll(
      async () =>
        (await localActions(page)).filter((item) => item.entityType === 'annotation').length,
    )
    .toBe(1);
  const highlighted = frame.locator('#mobile-quote');
  const position = await highlighted.evaluate((el) => {
    const bounds = el.getBoundingClientRect();
    const line = Array.from(el.getClientRects()).find((rect) => rect.width > 0)!;
    return { x: line.left - bounds.left + 6, y: line.top - bounds.top + line.height / 2 };
  });
  if (info.project.use.hasTouch) await highlighted.tap({ position });
  else await highlighted.click({ position });
  const annotation = page.getByRole('toolbar', { name: '笔记操作' });
  await expect(annotation).toBeVisible();
  await expect(rail).toBeHidden();
  await annotation.getByRole('button', { name: '写想法', exact: true }).click();
  await page
    .getByLabel('想法', { exact: true })
    .fill('这一段适合慢慢读，也值得在下一次阅读时回看。');
  await page.getByRole('button', { name: '保存笔记', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '写想法' })).toHaveCount(0);
  expect((await localActions(page)).filter((item) => item.entityType === 'reading_state')).toEqual(
    [],
  );

  await showReaderControls(page);
  await page.getByRole('button', { name: '笔记', exact: true }).click();
  const notebook = page.getByRole('complementary', { name: '本书笔记' });
  await expect(notebook.getByTestId('notebook-entry')).toContainText('这一段适合慢慢读');
  await expect(notebook.getByRole('button', { name: /复制全部笔记/ })).toBeInViewport();
  await expect(notebook.getByRole('button', { name: /可找回|导出|编辑/ })).toHaveCount(0);
  expect(await host.boundingBox()).toEqual(bounds);
  for (const width of [320, 375, 430]) {
    await page.setViewportSize({ width, height: 812 });
    await expect(notebook).toBeVisible();
    const sheet = await notebook.boundingBox();
    expect(sheet?.x).toBe(0);
    expect(sheet?.width).toBe(width);
    await expect(notebook.getByRole('button', { name: /复制全部笔记/ })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: `output/playwright/mobile-notes-${width}-${info.project.name}.png`,
    });
  }
  await page.setViewportSize({ width: 375, height: 500 });
  await expect(notebook.getByRole('button', { name: /复制全部笔记/ })).toBeInViewport();
  await expect(page.getByRole('button', { name: '目录', exact: true })).toBeInViewport();
  await page.setViewportSize({ width: 375, height: 812 });
  await setReaderTheme(page, 'dark');
  await expect(screen).toHaveAttribute('data-reader-theme', 'dark');
  await assertChrome('rgb(0, 0, 0)');
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#000000');
  await page.getByRole('button', { name: '笔记', exact: true }).click();
  await page.screenshot({ path: `output/playwright/mobile-notes-dark-${info.project.name}.png` });
  await page.getByRole('button', { name: '目录', exact: true }).click();
  await expect(page.getByRole('complementary', { name: '书籍目录' })).toBeVisible();
  await page.getByRole('button', { name: '阅读设置', exact: true }).click();
  await expect(page.getByLabel('阅读方式', { exact: true })).toBeVisible();
  await expect(page.getByLabel('正文主题', { exact: true })).toHaveCount(0);
  await setReaderTheme(page, 'sepia');
  await expect(screen).toHaveAttribute('data-reader-theme', 'sepia');
  await assertChrome('rgb(243, 236, 216)');
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#f3ecd8');
  await setReaderTheme(page, 'dark');
  await expect(screen).toHaveAttribute('data-reader-theme', 'dark');
  await assertChrome('rgb(0, 0, 0)');
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#000000');
  await page.getByRole('button', { name: '阅读设置', exact: true }).click();
  const settingsPanel = page.getByRole('complementary', { name: '排版设置' });
  const settingsBounds = (await settingsPanel.boundingBox())!;
  expect(settingsBounds.y).toBeGreaterThan(100);
  expect(Math.round(settingsBounds.y + settingsBounds.height)).toBe(756);
  expect(await settingsPanel.evaluate((el) => getComputedStyle(el).userSelect)).toBe('none');
  await page.screenshot({ path: `output/playwright/mobile-settings-${info.project.name}.png` });
  await page.getByRole('button', { name: '笔记', exact: true }).click();
  await notebook.getByRole('button', { name: `前往原文：${quote}`, exact: true }).click();
  await expect(notebook).toHaveCount(0);
  await expect(rail).toBeHidden();
  await expect
    .poll(
      async () =>
        (await localActions(page)).filter((item) => item.entityType === 'reading_state').length,
    )
    .toBe(1);
  const beforeLink = (await localActions(page)).filter(
    (item) => item.entityType === 'reading_state',
  )[0]!;
  await frame.locator('#chapter-link').click();
  await expect(rail).toBeHidden();
  await expect
    .poll(
      async () =>
        (await localActions(page)).find((item) => item.entityType === 'reading_state')
          ?.clientUpdatedAt,
    )
    .not.toBe(beforeLink.clientUpdatedAt);
  expect(errors).toEqual([]);
});

test('holding to select never starts the paginator swipe gesture', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await login(page);
  await upload(page);
  await page.getByRole('link', { name: '开始阅读', exact: true }).click();
  await expect(page.locator('.reader-screen')).toHaveAttribute('data-reader-ready', 'true');
  const calls = await page.locator('foliate-view').evaluate(async (element) => {
    const renderer = (
      element as unknown as {
        renderer: {
          scrollBy: (x: number, y: number) => void;
          getContents: () => { doc: Document }[];
        };
      }
    ).renderer;
    const calls: number[][] = [];
    const original = renderer.scrollBy.bind(renderer);
    renderer.scrollBy = (x, y) => {
      calls.push([x, y]);
      original(x, y);
    };
    const doc = renderer.getContents()[0]!.doc;
    const target = doc.body;
    const touch = (type: string, x: number) => {
      // WebKit does not expose the Touch constructor, but accepts the same
      // touch point shape when constructing a synthetic TouchEvent.
      const point = {
        identifier: 1,
        target,
        clientX: x,
        clientY: 200,
        screenX: x,
        screenY: 200,
      } as unknown as Touch;
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperties(event, {
        touches: { value: type === 'touchend' ? [] : [point] },
        changedTouches: { value: [point] },
      });
      target.dispatchEvent(event);
    };
    touch('touchstart', 250);
    await new Promise((resolve) => setTimeout(resolve, 550));
    touch('touchmove', 100);
    touch('touchend', 100);
    const held = calls.splice(0);
    touch('touchstart', 250);
    await new Promise((resolve) => setTimeout(resolve, 20));
    touch('touchmove', 100);
    touch('touchend', 100);
    const swipe = calls.splice(0);
    renderer.scrollBy = original;
    return { held, swipe };
  });
  expect(calls.held).toEqual([]);
  expect(calls.swipe).toEqual([[150, 0]]);
});

test('touch selection keeps its original target through punctuation, crossing, emoji and cancellation', async ({
  page,
}, info) => {
  test.skip(!info.project.use.hasTouch, 'Requires coarse touch input');
  await login(page);
  const content = '甲乙，丙丁。👨‍👩‍👧‍👦e\u0301结束。';
  await upload(page, {
    body: `<p id="precision">${content}</p><p>${'长段落也要精确选字，包括标点。'.repeat(500)}</p>`,
  });
  await page.getByRole('link', { name: '开始阅读', exact: true }).click();
  await expect(page.locator('.reader-screen')).toHaveAttribute('data-reader-ready', 'true');
  await showReaderControls(page);
  await page.getByRole('button', { name: '阅读设置', exact: true }).click();
  await page.getByRole('button', { name: '系统宋体', exact: true }).click();
  await expect(page.getByTestId('reader-font-status')).toContainText('已应用系统宋体');
  await page.getByRole('button', { name: '阅读设置', exact: true }).click();
  await page.getByRole('button', { name: '收起阅读工具栏', exact: true }).press('Enter');
  await page
    .getByRole('button', { name: '显示阅读工具栏', exact: true })
    .evaluate((el) => el.blur());
  const frame = page.frames().find((frame) => frame.url().startsWith('blob:'))!;
  const toolbar = page.getByRole('toolbar', { name: '选文操作' });
  const lens = frame.locator('[data-selection-magnifier]');
  const quote = frame.locator('#precision');
  await frame.evaluate(() => document.fonts.ready);
  const position = (offset: number) =>
    quote.evaluate((element, offset) => {
      const range = document.createRange();
      range.setStart(element.firstChild!, offset);
      range.collapse(true);
      const rect = range.getBoundingClientRect();
      return { x: rect.left, y: rect.top + rect.height / 2 };
    }, offset);
  const emit = async (
    target: import('@playwright/test').ElementHandle,
    type: string,
    point: { x: number; y: number },
  ) =>
    target.evaluate(
      (element, { type, point }) => {
        const touch = { identifier: 1, target: element, clientX: point.x, clientY: point.y };
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperties(event, {
          touches: { value: type === 'touchend' || type === 'touchcancel' ? [] : [touch] },
          changedTouches: { value: [touch] },
        });
        const start = performance.now();
        element.dispatchEvent(event);
        return { consumed: event.defaultPrevented, elapsed: performance.now() - start };
      },
      { type, point },
    );
  const tick = () =>
    frame.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
  const start = async (offset: number) => {
    const point = await position(offset);
    const target = (await quote.elementHandle())!;
    await emit(target, 'touchstart', { ...point, x: point.x + 2 });
    await expect(lens).toBeVisible();
    await expect(toolbar).toHaveCount(0);
    await emit(target, 'touchend', { ...point, x: point.x + 2 });
    await expect(toolbar).toBeVisible();
  };
  const handlePosition = () =>
    frame.locator('[data-selection-handle="end"]').evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { x: rect.left + 22, y: rect.top + rect.height / 2 };
    });
  await start(3);
  const original = (await frame.locator('[data-selection-handle="end"]').elementHandle())!;
  await emit(original, 'touchstart', await handlePosition());
  await expect(toolbar).toHaveCount(0);
  const comma = await position(2);
  await emit(original, 'touchmove', comma);
  await tick();
  expect(await original.evaluate((el) => el.isConnected)).toBe(true);
  // Crossing twice on the same native touch target must remain responsive.
  await emit(original, 'touchmove', await position(5));
  await tick();
  await emit(original, 'touchmove', comma);
  await tick();
  await expect(lens).toBeVisible();
  await page.screenshot({ path: 'output/playwright/mobile-selection-punctuation.png' });
  await emit(original, 'touchend', comma);
  await expect(lens).toBeHidden();
  await expect(toolbar).toBeVisible();
  await toolbar.getByRole('button', { name: '直线', exact: true }).click();
  await expect
    .poll(
      async () => (await localActions(page)).filter((x) => x.entityType === 'annotation').length,
    )
    .toBe(1);
  const annotation = (await localActions(page)).find((x) => x.entityType === 'annotation')!;
  expect(
    annotation.desired.entityType === 'annotation' && annotation.desired.value.quoteExact,
  ).toBe('，');

  await start(6);
  const emoji = (await frame.locator('[data-selection-handle="end"]').elementHandle())!;
  const beginning = await handlePosition();
  await emit(emoji, 'touchstart', beginning);
  const timings: number[] = [];
  const target = await position(content.indexOf('结'));
  for (let i = 0; i < 60; i++) {
    const result = await emit(emoji, 'touchmove', { ...target, x: target.x + (i % 2) * 0.2 });
    expect(result.consumed).toBe(true);
    timings.push(result.elapsed);
  }
  await tick();
  expect(await emoji.evaluate((el) => el.isConnected)).toBe(true);
  await expect(toolbar).toHaveCount(0);
  // Release carries a newer coordinate than the last animation frame.
  await emit(emoji, 'touchend', target);
  await toolbar.getByRole('button', { name: '直线', exact: true }).click();
  await expect
    .poll(
      async () => (await localActions(page)).filter((x) => x.entityType === 'annotation').length,
    )
    .toBe(2);
  const quotes = (await localActions(page)).flatMap((x) =>
    x.desired.entityType === 'annotation' ? [x.desired.value.quoteExact] : [],
  );
  expect(quotes).toContain('👨‍👩‍👧‍👦e\u0301');
  await info.attach('touch-move-handler-timing', {
    body: JSON.stringify({
      events: 60,
      totalMs: timings.reduce((a, b) => a + b, 0),
      maxMs: Math.max(...timings),
    }),
    contentType: 'application/json',
  });

  for (const theme of ['dark', 'sepia'] as const) {
    await setReaderTheme(page, theme);
    await start(3);
    const handle = (await frame.locator('[data-selection-handle="end"]').elementHandle())!;
    const point = await handlePosition();
    await emit(handle, 'touchstart', point);
    await expect(lens).toBeVisible();
    await page.screenshot({ path: `output/playwright/mobile-selection-${theme}.png` });
    await emit(handle, 'touchcancel', point);
    await expect(lens).toBeHidden();
    await expect(toolbar).toHaveCount(0);
    await expect(frame.locator('[data-selection-handle]')).toHaveCount(0);
  }
  expect(await frame.evaluate(() => document.getSelection()?.isCollapsed)).toBe(true);
});
