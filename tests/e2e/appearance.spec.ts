import { test, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { makeEpub, makePng } from '../helpers/epub';
import { startPreview } from '../helpers/preview';
import { login, waitForReader } from '../helpers/reader';

test('mobile navigation stays at the app bottom when the PWA canvas exceeds the fixed viewport', async ({
  page,
}) => {
  await page.setViewportSize({ width: 440, height: 894 });
  await login(page);
  // iOS 27 standalone reports a 894px fixed viewport on a 956px screen.
  // Model the restored full canvas independently of the browser's fixed viewport.
  await page.addStyleTag({
    content: 'html, body { height: 956px; } :root { --app-safe-top: 62px; }',
  });
  const shell = page.locator('.app-shell');
  const navigation = page.getByRole('navigation', { name: '移动导航', exact: true });
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    const canvas = (await shell.boundingBox())!;
    const nav = (await navigation.boundingBox())!;
    expect(canvas.height).toBe(956);
    // The 48px content row adds vertical room without scaling icons or labels.
    expect(nav.height).toBe(54);
    expect(nav.y + nav.height).toBe(canvas.y + canvas.height);
    await expect(shell).toHaveCSS('padding-top', '62px');
    await page.locator('.app-scroll').evaluate((element) => element.scrollTo(0, 400));
    expect(await navigation.boundingBox()).toEqual(nav);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  }
});

test('keeps page scrolling inside the app viewport below the status bar', async ({
  page,
  browserName,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await login(page);
  if (browserName === 'webkit')
    await page.getByRole('button', { name: '退出登录', exact: true }).scrollIntoViewIfNeeded();
  else {
    await page.mouse.move(180, 400);
    await page.mouse.wheel(0, 400);
  }
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await expect
    .poll(() => page.locator('.app-scroll').evaluate((el) => el.scrollTop))
    .toBeGreaterThan(0);
  await page.locator('.app-scroll').evaluate((el) => el.scrollTo(0, 0));
  await page.addStyleTag({ content: ':root { --app-safe-top: 48px; }' });
  const heading = page.getByRole('heading', { name: '设备与连接', exact: true });
  expect((await heading.boundingBox())!.y).toBeGreaterThanOrEqual(48);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(812);
});

test('uses the referenced desktop shelf and three-column mobile shelf in both themes', async ({
  page,
}, testInfo) => {
  const target = await startPreview();
  const titles = [
    '山间来信',
    '日常的微光',
    '从这里出发',
    'A Quiet Room',
    '纸上花园',
    '夜航手记',
    '阅读的形状',
    '小城漫游',
    '书页之间',
  ];
  try {
    const login = await page.request.post(target.origin + '/api/v1/auth/login', {
      headers: { Origin: target.origin },
      data: { password: 'cubereader-e2e-only' },
    });
    expect(login.status()).toBe(200);
    const bootstrap = await (await page.request.get(target.origin + '/api/v1/bootstrap')).json();
    for (const [index, title] of titles.entries()) {
      const response = await page.request.post(target.origin + '/api/v1/books', {
        headers: { Origin: target.origin, 'X-Sync-Epoch': bootstrap.data.syncEpoch },
        multipart: {
          file: {
            name: 'visual-fixture.epub',
            mimeType: 'application/epub+zip',
            buffer: Buffer.from(
              makeEpub({
                title,
                author: 'CubeReader 自制测试',
                cover: index === 0 ? 'png' : 'none',
                ...(index === 0 ? { coverBytes: makePng(300, 100) } : {}),
              }),
            ),
          },
        },
      });
      expect(response.status()).toBe(201);
    }
    await page.goto(target.origin + '/');
    await expect(page.getByTestId('book-grid').locator('article')).toHaveCount(9);
    await mkdir('output/playwright', { recursive: true });
    for (const [width, colorScheme, columns] of [
      [1280, 'light', 7],
      [1920, 'light', 7],
      [375, 'dark', 3],
      [375, 'light', 3],
      [320, 'dark', 3],
    ] as const) {
      await page.setViewportSize({ width, height: width >= 1280 ? 1000 : 812 });
      await page.emulateMedia({ colorScheme });
      const grid = page.getByTestId('book-grid');
      expect(
        await grid.evaluate(
          (element) => getComputedStyle(element).gridTemplateColumns.split(' ').length,
        ),
      ).toBe(columns);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(
        colorScheme === 'dark' ? 'rgb(0, 0, 0)' : 'rgb(255, 255, 255)',
      );
      await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute(
        'content',
        colorScheme === 'dark' ? '#000000' : '#ffffff',
      );
      const navigation = page.getByRole('navigation', {
        name: width < 768 ? '移动导航' : '主导航',
        exact: true,
      });
      await expect(navigation).toBeVisible();
      await expect(navigation.getByRole('link', { name: '书架', exact: true })).toHaveAttribute(
        'aria-current',
        'page',
      );
      await page.screenshot({
        path:
          'output/playwright/shelf-' +
          width +
          '-' +
          colorScheme +
          '-' +
          testInfo.project.name +
          '.png',
        fullPage: true,
      });
    }
    await page.setViewportSize({ width: 375, height: 812 });
    await page
      .getByRole('navigation', { name: '移动导航' })
      .getByRole('link', { name: '最近阅读' })
      .click();
    await expect(page.getByRole('heading', { name: '还没有阅读记录' })).toBeVisible();
    await page
      .getByRole('navigation', { name: '移动导航' })
      .getByRole('link', { name: '书架', exact: true })
      .click();
    await page.getByLabel('搜索书名或作者').fill('小城');
    await expect(page.getByTestId('book-grid').locator('article')).toHaveCount(1);
    await page.getByLabel('搜索书名或作者').fill('');
    await expect(page.getByLabel('书籍排序')).toHaveCount(0);
    const firstCover = page.getByTestId('book-grid').locator('.book-cover:has(img)');
    expect(
      await firstCover.evaluate((element) => ({
        radius: getComputedStyle(element).borderRadius,
        fit: getComputedStyle(element.querySelector('img')!).objectFit,
      })),
    ).toEqual({ radius: '6px', fit: 'cover' });
    await page
      .getByTestId('book-grid')
      .locator('.book-context-target')
      .first()
      .dispatchEvent('contextmenu');
    const bookMenu = page.getByRole('dialog', { name: '书籍菜单' });
    await expect(bookMenu).toBeVisible();
    await expect(bookMenu.locator('header')).toHaveCount(0);
    await expect(bookMenu.getByRole('button', { name: '关闭菜单' })).toHaveCount(0);
    const menuBounds = await bookMenu.boundingBox();
    expect(menuBounds!.height).toBeLessThan(110);
    expect(Math.round((menuBounds?.y ?? 0) + (menuBounds?.height ?? 0))).toBe(812);
    const actionBounds = await bookMenu.locator('.book-menu-actions > *').evaluateAll((actions) =>
      actions.map((action) => {
        const bounds = action.getBoundingClientRect();
        return { x: Math.round(bounds.x), y: Math.round(bounds.y) };
      }),
    );
    expect(new Set(actionBounds.map(({ y }) => y)).size).toBe(1);
    expect(actionBounds.map(({ x }) => x)).toEqual(
      [...actionBounds.map(({ x }) => x)].sort((a, b) => a - b),
    );
    await bookMenu.getByRole('button', { name: '删除', exact: true }).click();
    await expect(bookMenu.getByRole('button', { name: '删除', exact: true })).toHaveCount(1);
    await expect(bookMenu.getByRole('button', { name: '取消', exact: true })).toHaveCount(1);
    await expect(bookMenu.getByText(/确定从书架删除/)).toHaveCount(0);
    await bookMenu.getByRole('button', { name: '取消', exact: true }).click();
    await page.screenshot({
      path: 'output/playwright/shelf-menu-375-' + testInfo.project.name + '.png',
    });
    await page.keyboard.press('Escape');
    await page.getByRole('link', { name: '查看《山间来信》', exact: true }).click();
    await expect(page).toHaveURL(/\/read\//);
    await waitForReader(page);
    await expect(page.getByRole('link', { name: '返回书籍详情', exact: true })).toHaveCount(0);
    await page.goto(
      new URL(new URL(page.url()).pathname.replace('/read/', '/books/'), page.url()).href,
    );
    await expect(page.getByLabel('书名', { exact: true })).toHaveValue('山间来信');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: 'output/playwright/detail-375-dark-' + testInfo.project.name + '.png',
      fullPage: true,
    });
    await page
      .getByRole('navigation', { name: '移动导航' })
      .getByRole('link', { name: '我的', exact: true })
      .click();
    await expect(page.getByRole('heading', { name: '我的阅读', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: '我的', exact: true })).toHaveCount(0);
    await expect(page.locator('.personal-page > header')).toHaveCount(0);
    for (const period of ['周', '月', '年', '总']) {
      await page.getByRole('button', { name: period, exact: true }).click();
      await expect(page.locator('.reading-metrics')).toContainText('读完');
      await expect(page.locator('.reading-metrics')).toContainText('笔记');
    }
    await page.screenshot({
      path: 'output/playwright/settings-375-dark-' + testInfo.project.name + '.png',
      fullPage: true,
    });
  } finally {
    await target.dispose();
  }
});
