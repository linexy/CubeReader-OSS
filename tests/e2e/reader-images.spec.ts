import { expect, test, type Locator } from '@playwright/test';
import { login, upload, localActions } from '../helpers/reader';
import { makePng } from '../helpers/epub';

function activate(target: Locator, hasTouch?: boolean, position?: { x: number; y: number }) {
  const options = position ? { position } : {};
  return hasTouch ? target.tap(options) : target.click(options);
}

test('book images open a zoomable preview without moving the reading position', async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await login(page);
  await upload(page, {
    coverBytes: makePng(900, 600),
    body:
      '<p>点击下图查看细节，然后回到这里继续阅读。</p><p><img id="book-image" src="cover.png" alt="山间插图" width="120" /></p>' +
      '<p><a href="second.xhtml"><img id="linked-image" src="cover.png" alt="带链接的插图" width="100" /></a></p>' +
      '<p><svg id="svg-image" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="100" height="70" viewBox="0 0 900 600" aria-label="SVG 包装插图"><image xlink:href="cover.png" width="900" height="600" /></svg></p>' +
      Array.from({ length: 12 }, () => '<p>查看图片不改变原文位置，也不触发下一页。</p>').join(''),
  });
  await page.getByRole('link', { name: '开始阅读', exact: true }).click();
  await expect(page.locator('.reader-screen')).toHaveAttribute('data-reader-ready', 'true');
  const frame = page.frames().find((candidate) => candidate.url().startsWith('blob:'))!;
  const original = frame.locator('#book-image');
  await expect(original).toBeVisible();
  const before = await localActions(page);
  const progress = await page.getByTestId('reading-page-progress').textContent();
  const bounds = await page.getByTestId('reader-host').boundingBox();
  await page.context().setOffline(true);
  await activate(original, info.project.use.hasTouch);
  const dialog = page.getByRole('dialog', { name: '查看图片' });
  const image = dialog.getByRole('img', { name: '山间插图' });
  const surface = dialog.locator('.reader-image-surface');
  const doubleTap = async () => {
    if (info.project.use.hasTouch) {
      await image.tap();
      await image.tap();
    } else await image.dblclick();
  };
  await expect(dialog).toBeVisible();
  await expect(image).toBeVisible();
  expect((await image.boundingBox())!.width).toBeGreaterThan((await original.boundingBox())!.width);
  await expect(dialog).toBeFocused();
  await expect(dialog.locator('button, header, footer, svg')).toHaveCount(0);
  await expect(dialog).toHaveText('');
  const size = (await image.boundingBox())!;
  await dialog.press('+');
  await expect(surface).toHaveAttribute('data-zoom', '1.5');
  expect((await image.boundingBox())!.width).toBeCloseTo(size.width * 1.5, 0);
  const drag = (await surface.boundingBox())!;
  await page.mouse.move(drag.x + drag.width / 2, drag.y + drag.height / 2);
  await page.mouse.down();
  await page.mouse.move(drag.x + drag.width / 2 + 50, drag.y + drag.height / 2 + 25, { steps: 5 });
  await page.mouse.up();
  expect(
    await image.evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).m41),
  ).toBeGreaterThan(0);
  await expect(dialog).toBeVisible();
  await dialog.press('0');
  await expect(surface).toHaveAttribute('data-zoom', '1');
  await doubleTap();
  await expect(surface).toHaveAttribute('data-zoom', '2.5');
  // A double tap must cancel the pending single-tap dismissal.
  await page.waitForTimeout(400);
  await expect(dialog).toBeVisible();
  await doubleTap();
  await expect(surface).toHaveAttribute('data-zoom', '1');
  if (!info.project.use.hasTouch) {
    await page.mouse.move(drag.x + drag.width / 2, drag.y + drag.height / 2);
    await page.mouse.wheel(0, -240);
    await expect
      .poll(async () => Number(await surface.getAttribute('data-zoom')))
      .toBeGreaterThan(1);
    await page.mouse.wheel(0, 240);
    await expect.poll(async () => Number(await surface.getAttribute('data-zoom'))).toBeCloseTo(1);
  }
  await page.screenshot({ path: `output/playwright/reader-image-${info.project.name}.png` });
  await dialog.press('ArrowRight');
  await dialog.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('reader-host')).toBeFocused();
  await page.context().setOffline(false);
  expect(await page.getByTestId('reading-page-progress').textContent()).toBe(progress);
  expect(await page.getByTestId('reader-host').boundingBox()).toEqual(bounds);
  expect(await localActions(page)).toEqual(before);
  // The image's link must not navigate before the preview opens.
  await frame.locator('#linked-image').click();
  await expect(dialog.getByRole('img', { name: '带链接的插图' })).toBeVisible();
  // A single tap on the picture closes the preview even after zooming.
  await dialog.press('+');
  await activate(dialog.getByRole('img'), info.project.use.hasTouch);
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('reader-host')).toBeFocused();
  await original.press('Enter');
  await expect(dialog).toBeVisible();
  await dialog.press('Escape');
  await frame.locator('#svg-image').click();
  await expect(dialog.getByRole('img', { name: 'SVG 包装插图' })).toBeVisible();
  // The screen margin also dismisses with one tap.
  await activate(dialog, info.project.use.hasTouch, { x: 4, y: 4 });
  await expect(dialog).toHaveCount(0);
  await original.evaluate((element) => {
    (element as HTMLImageElement).src = 'data:image/png;base64,broken';
  });
  await original.click();
  await expect(dialog.getByRole('alert')).toContainText('图片暂时无法显示');
  await activate(dialog, info.project.use.hasTouch);
  await expect(dialog).toHaveCount(0);
  expect(await page.getByTestId('reading-page-progress').textContent()).toBe(progress);
  expect(await localActions(page)).toEqual(before);
  expect(errors).toEqual([]);
});

test('image touch zoom, cancellation and viewport changes keep the preview contained', async ({
  page,
}, info) => {
  test.skip(!info.project.use.hasTouch, 'Requires the mobile viewport');
  await login(page);
  await upload(page, {
    coverBytes: makePng(900, 1200),
    body: '<p><img id="portrait" src="cover.png" alt="纵向插图" width="100" /></p>',
  });
  await page.getByRole('link', { name: '开始阅读', exact: true }).click();
  await expect(page.locator('.reader-screen')).toHaveAttribute('data-reader-ready', 'true');
  const frame = page.frames().find((candidate) => candidate.url().startsWith('blob:'))!;
  await frame.locator('#portrait').tap();
  const dialog = page.getByRole('dialog', { name: '查看图片' });
  const image = dialog.getByRole('img', { name: '纵向插图' });
  const surface = dialog.locator('.reader-image-surface');
  await expect(image).toBeVisible();
  // Browser automation has no native iOS pinch. Exercise the same two-pointer math;
  // real pointer capture, taps and dragging are covered by the first test.
  await dialog.evaluate((element) => {
    const capture = element.setPointerCapture;
    element.setPointerCapture = () => {};
    const rect = element.getBoundingClientRect();
    const send = (type: string, pointerId: number, offset: number) =>
      element.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId,
          pointerType: 'touch',
          button: 0,
          clientX: rect.left + rect.width / 2 + offset,
          clientY: rect.top + rect.height / 2,
        }),
      );
    try {
      send('pointerdown', 11, -40);
      send('pointerdown', 12, 40);
      send('pointermove', 11, -80);
      send('pointermove', 12, 80);
      send('pointercancel', 11, -80);
      send('pointerup', 12, 80);
    } finally {
      element.setPointerCapture = capture;
    }
  });
  await expect(surface).toHaveAttribute('data-zoom', '2');
  await page.waitForTimeout(400);
  await expect(dialog).toBeVisible();
  for (const viewport of [
    { width: 320, height: 568 },
    { width: 812, height: 375 },
  ]) {
    await page.setViewportSize(viewport);
    await expect(surface).toHaveAttribute('data-zoom', '1');
    await expect(dialog.locator('button, header, footer, svg')).toHaveCount(0);
    const box = (await image.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 1);
    await page.screenshot({
      path: `output/playwright/reader-image-${viewport.width}x${viewport.height}.png`,
    });
  }
  await image.tap();
  await expect(dialog).toHaveCount(0);
});
