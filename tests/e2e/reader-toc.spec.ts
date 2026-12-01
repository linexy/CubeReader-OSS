import { test, expect } from '@playwright/test';
import { login, upload, open, saved, localActions, waitForReader } from '../helpers/reader';

test('long nested TOC follows the restored reading position without saving passive browsing', async ({
  page,
}, info) => {
  const sections = Array.from({ length: 55 }, (_, i) => ({
    id: `part-${i + 1}`,
    label: `第 ${i + 1} 节 山间来信`,
  }));
  await login(page);
  await upload(page, {
    body: sections
      .map(
        ({ id, label }) =>
          `<h2 id="${id}">${label}</h2>${'<p>清晨的山路很安静，我们停在树下，记下风经过纸页的声音。</p>'.repeat(10)}`,
      )
      .join(''),
    additions: {
      'OPS/nav.xhtml': `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>目录</title></head><body><nav epub:type="toc"><ol><li><a href="chapter.xhtml">第一章</a><ol>${sections.map(({ id, label }) => `<li><a href="chapter.xhtml#${id}">${label}</a></li>`).join('')}</ol></li></ol></nav></body></html>`,
    },
  });
  await open(page);
  // Scrolling mode makes each heading the exact first visible reading anchor.
  await page.getByRole('button', { name: '阅读设置', exact: true }).click();
  await page.getByLabel('阅读方式', { exact: true }).selectOption('scrolled');
  await page
    .getByRole('button', { name: '收起阅读面板', exact: true })
    .click({ position: { x: 5, y: 5 } });
  await page.getByRole('button', { name: '目录', exact: true }).click();
  const panel = page.getByRole('complementary', { name: '书籍目录', exact: true });
  await panel.getByRole('button', { name: sections[44]!.label, exact: true }).click();
  await saved(page);
  const before = await localActions(page);
  await page.reload();
  await waitForReader(page);
  await page.getByRole('button', { name: '目录', exact: true }).click();
  const active = panel.locator('[aria-current="location"]');
  await expect(active).toHaveCount(1);
  await expect(active).toContainText(sections[44]!.label);
  await expect(active).toContainText('正在读');
  await expect.poll(() => panel.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  const bounds = await panel.boundingBox();
  const current = await active.boundingBox();
  expect(current!.y).toBeGreaterThan(bounds!.y + 50);
  expect(current!.y + current!.height).toBeLessThan(bounds!.y + bounds!.height);
  await expect(panel.getByRole('button', { name: '关闭面板', exact: true })).toBeInViewport();
  expect(await localActions(page)).toEqual(before);
  await page.screenshot({ path: `output/playwright/reader-toc-${info.project.name}.png` });
  // Reopening resets manual directory scrolling to the current reading entry.
  await panel.evaluate((el) => {
    el.scrollTop = 0;
  });
  await panel.getByRole('button', { name: '关闭面板', exact: true }).click();
  await page.getByRole('button', { name: '目录', exact: true }).click();
  await expect.poll(() => panel.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  expect(await localActions(page)).toEqual(before);
  await panel.getByRole('button', { name: sections[4]!.label, exact: true }).click();
  await saved(page);
  await page.getByRole('button', { name: '目录', exact: true }).click();
  await expect(active).toHaveCount(1);
  await expect(active).toContainText(sections[4]!.label);
});
