import { test, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { login } from '../helpers/reader';

test('minimal login layout keeps password visibility and compact viewports usable', async ({
  page,
}, info) => {
  await page.goto('/login');
  const password = page.getByLabel('书库访问密码', { exact: true });
  const submit = page.getByRole('button', { name: '登录书库', exact: true });
  await expect(password).toHaveAttribute('placeholder', '输入访问密码');
  await expect(page.getByText('继续你的阅读。', { exact: true })).toHaveCount(0);
  await expect(page.getByText('书库访问密码', { exact: true })).toHaveCount(0);
  await expect(page.getByText('继续离线阅读', { exact: true })).toHaveCount(0);
  await mkdir('output/playwright', { recursive: true });
  for (const viewport of [
    { width: 375, height: 812 },
    { width: 1280, height: 900 },
    { width: 320, height: 360 },
  ]) {
    await page.setViewportSize(viewport);
    await expect(password).toBeInViewport();
    await expect(submit).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);
    const bounds = await page.locator('.login-page').boundingBox();
    expect(Math.abs(bounds!.x + bounds!.width / 2 - viewport.width / 2)).toBeLessThan(1);
    await page.screenshot({
      path: `output/playwright/login-${viewport.width}-${info.project.name}.png`,
    });
  }
  await password.fill('visibility-test');
  await expect(password).toHaveAttribute('type', 'password');
  await page.getByRole('button', { name: '显示密码', exact: true }).click();
  await expect(password).toHaveAttribute('type', 'text');
  await expect(password).toHaveValue('visibility-test');
  await page.getByRole('button', { name: '隐藏密码', exact: true }).click();
  await expect(password).toHaveAttribute('type', 'password');
  await expect(password).toHaveValue('visibility-test');
  await expect(page).toHaveURL(/\/login$/);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('.login-screen')).toHaveCSS('background-color', 'rgb(248, 248, 250)');
  await expect(password).toHaveCSS('color', 'rgb(39, 43, 50)');
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#f8f8fa');
});

test('opens a dedicated login page, retains the requested route and handles a wrong password', async ({
  page,
}, info) => {
  await page.goto('/downloads?sort=size');
  await expect(page).toHaveURL(/\/login\?returnTo=/);
  expect(new URL(page.url()).searchParams.get('returnTo')).toBe('/downloads?sort=size');
  await expect(page.getByRole('heading', { name: 'CubeReader', exact: true })).toBeVisible();
  await expect(page.getByRole('navigation')).toHaveCount(0);
  await page.getByLabel('书库访问密码').fill('wrong-test-password');
  await page.getByRole('button', { name: '登录书库', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByLabel('书库访问密码')).toHaveValue('wrong-test-password');
  await mkdir('output/playwright', { recursive: true });
  await page.screenshot({ path: `output/playwright/login-error-${info.project.name}.png` });
  await page.getByLabel('书库访问密码').fill('cubereader-e2e-only');
  await page.getByRole('button', { name: '登录书库', exact: true }).click();
  await expect(page).toHaveURL(/\/downloads\?sort=size$/);
  await expect(page.getByRole('heading', { name: '下载与离线', exact: true })).toBeVisible();
  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: '我的阅读', exact: true })).toBeVisible();
  await expect(page.getByLabel('书库访问密码')).toHaveCount(0);
  await page.getByRole('link', { name: '设备与连接', exact: true }).click();
  await expect(page.getByText('书架已连接到服务器。', { exact: true })).toBeVisible();
  await expect(page.getByLabel('书库访问密码')).toHaveCount(0);
});

test('logs out to the login page and preserves access to the cached shelf', async ({ page }) => {
  await login(page);
  await page.getByRole('button', { name: '退出登录', exact: true }).click();
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByRole('link', { name: '继续离线阅读', exact: true })).toHaveCount(0);
  await page.goto('/');
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: /书架/, level: 1 })).toBeVisible();
  await expect(page.getByRole('button', { name: '导入 EPUB', exact: true })).toBeDisabled();
  await page.goto('/settings');
  await page.getByRole('link', { name: '登录书库', exact: true }).click();
  await expect(page.getByLabel('书库访问密码')).toBeVisible();
});

test('keeps login return URLs within the app', async ({ page }) => {
  await login(page);
  await page.goto('/login?returnTo=https%3A%2F%2Fexample.com%2F');
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: /书架/, level: 1 })).toBeVisible();
});
