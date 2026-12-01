import {
  chromium,
  firefox,
  webkit,
  expect,
  test,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import { createHash } from 'node:crypto';
import { request as httpsRequest } from 'node:https';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { BootstrapResponse } from '../../packages/shared/src';
import { containerFixture, docker } from '../helpers/container';
import {
  login,
  upload,
  open,
  waitForReader,
  intents,
  saved,
  showReaderControls,
} from '../helpers/reader';

async function shellStatus(page: Page): Promise<{ buildId: string; ready: boolean }> {
  return page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    const controller = navigator.serviceWorker.controller;
    if (!controller) throw new Error('The application is not controlled by its service worker');
    return new Promise((resolve, reject) => {
      const channel = new MessageChannel();
      const deadline = setTimeout(() => {
        channel.port1.close();
        reject(new Error('Service worker did not report its build'));
      }, 5000);
      channel.port1.onmessage = (event) => {
        clearTimeout(deadline);
        channel.port1.close();
        resolve(event.data);
      };
      controller.postMessage({ type: 'CHECK_SHELL' }, [channel.port2]);
    });
  });
}

test('production container preserves reading through upgrade, offline restart and backup restore', async ({
  browserName,
}, info) => {
  test.setTimeout(300_000);
  const runtime = await containerFixture();
  const browserType = { chromium, firefox, webkit }[browserName];
  let context: BrowserContext | undefined;
  const launch = async (name: string) => {
    const profile = path.join(runtime.directory, name);
    await mkdir(profile, { recursive: true });
    return browserType.launchPersistentContext(profile, {
      headless: true,
      baseURL: runtime.origin,
      ignoreHTTPSErrors: true,
      args: browserName === 'chromium' ? ['--ignore-certificate-errors'] : [],
      viewport:
        browserName === 'webkit' ? { width: 375, height: 812 } : { width: 1280, height: 900 },
      ...(browserName === 'webkit' ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}),
    });
  };
  try {
    const id = await runtime.containerId();
    const host = JSON.parse(
      (await docker(['inspect', id, '--format', '{{json .HostConfig}}'])).stdout,
    );
    expect(host.ReadonlyRootfs).toBe(true);
    expect(host.Privileged).toBe(false);
    expect(host.CapDrop).toContain('ALL');
    expect((await docker(['inspect', id, '--format', '{{.Config.User}}'])).stdout.trim()).toBe(
      '1000:1000',
    );
    expect((await runtime.compose(['run', '--rm', '--no-deps', 'reader'], true)).code).toBe(73);
    const rootWrite = await docker([
      'exec',
      id,
      'node',
      '-e',
      'try{require("node:fs").writeFileSync("/app/forbidden-test","x");process.exitCode=1}catch(e){console.log(e.code)}',
    ]);
    expect(rootWrite.stdout.trim()).toBe('EROFS');
    const contents = await docker([
      'exec',
      id,
      'node',
      '-e',
      'const fs=require("node:fs");console.log(JSON.stringify({testEntries:fs.readdirSync("/app/apps/web/dist/assets").filter(x=>/harness/.test(x)),env:fs.existsSync("/app/.env")}))',
    ]);
    expect(JSON.parse(contents.stdout)).toEqual({ testEntries: [], env: false });

    context = await launch('device');
    let page = context.pages()[0] || (await context.newPage());
    expect((await context.request.get('/api/v1/bootstrap')).status()).toBe(401);
    expect(
      (
        await context.request.post('/api/v1/auth/login', {
          data: { password: 'cubereader-e2e-only' },
        })
      ).status(),
    ).toBe(403);
    const publicResponse = await context.request.get('/');
    expect(publicResponse.headers()['content-security-policy']).toContain("script-src 'self'");
    expect(publicResponse.headers()['content-security-policy']).not.toContain("'unsafe-eval'");
    await login(page);
    const cookies = await context.cookies();
    expect(
      cookies.some(
        (cookie) =>
          cookie.name === '__Host-reader_session' &&
          cookie.secure &&
          cookie.httpOnly &&
          cookie.sameSite === 'Strict',
      ),
    ).toBe(true);

    await upload(page, {
      body: '<p id="container-note">用容器阅读，离线写下想法，再验证服务器备份。</p><p>这是自行生成的验收书样。</p>',
    });
    const bookId = new URL(page.url()).pathname.split('/').at(-1)!;
    await page.getByRole('button', { name: '下载到设备', exact: true }).click();
    await expect(page.getByRole('button', { name: '删除本地下载', exact: true })).toBeVisible();
    await page.goto('/downloads');
    await expect(page.getByText('可离线阅读', { exact: true })).toBeVisible();
    await page.goto('/books/' + bookId);
    await open(page);
    const frame = page.frames().find((candidate) => candidate.url().startsWith('blob:'))!;
    await frame.locator('#container-note').evaluate((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      // This assertion exercises the native annotation path; the production
      // touch path uses its own range and handles to avoid the iOS edit menu.
      document.documentElement.removeAttribute('data-touch-selection');
      const selection = document.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await page
      .getByRole('toolbar', { name: '选文操作' })
      .getByRole('button', { name: '写想法', exact: true })
      .click();
    const originalNote = '服务器备份中的想法。';
    await page.getByLabel('想法', { exact: true }).fill(originalNote);
    await page.getByRole('button', { name: '保存笔记', exact: true }).click();
    await showReaderControls(page);
    await page.getByRole('button', { name: '目录', exact: true }).click();
    await page.getByRole('button', { name: '第二章', exact: true }).click();
    await saved(page);
    await page.goto('/settings/device');
    await expect(page.getByText('笔记与阅读位置已同步', { exact: true })).toBeVisible();
    const bootstrap = async (): Promise<BootstrapResponse> =>
      (await (await page.request.get('/api/v1/bootstrap')).json()).data;
    await expect.poll(async () => (await bootstrap()).annotations[0]?.note).toBe(originalNote);
    const before = await bootstrap();
    const book = before.books.find((item) => item.id === bookId)!;
    expect(before.readingStates.find((item) => item.bookId === bookId)?.chapterHref).toBe(
      'OPS/second.xhtml',
    );
    await expect
      .poll(async () => {
        const response = await page.request.post('/api/v1/reading-time/sync', {
          headers: { Origin: runtime.origin },
          data: { syncEpoch: before.syncEpoch, afterSeq: 0, segments: [] },
        });
        return (await response.json()).data.segments.length;
      })
      .toBeGreaterThan(0);
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    if (browserName === 'chromium') {
      const boundary = 'm8-shutdown-stream';
      const stream = httpsRequest(runtime.origin + '/api/v1/books', {
        method: 'POST',
        rejectUnauthorized: false,
        headers: {
          Origin: runtime.origin,
          'X-Sync-Epoch': before.syncEpoch,
          'Content-Type': 'multipart/form-data; boundary=' + boundary,
          Cookie: (await context.cookies())
            .map((cookie) => cookie.name + '=' + cookie.value)
            .join('; '),
        },
      });
      stream.on('error', () => {});
      stream.on('response', (response) => response.resume());
      stream.write(
        '--' +
          boundary +
          '\r\nContent-Disposition: form-data; name="file"; filename="interrupted.epub"\r\nContent-Type: application/epub+zip\r\n\r\n',
      );
      stream.write(Buffer.alloc(128 * 1024, 65));
      try {
        await expect
          .poll(async () =>
            Number(
              (
                await docker([
                  'exec',
                  id,
                  'node',
                  '-e',
                  'console.log(require("node:fs").readdirSync("/data/tmp").filter(x=>/^[0-9a-f-]{36}$/.test(x)).length)',
                ])
              ).stdout,
            ),
          )
          .toBe(1);
        await runtime.stop();
        expect(
          (await docker(['inspect', id, '--format', '{{.State.ExitCode}}'])).stdout.trim(),
        ).toBe('0');
      } finally {
        stream.destroy();
      }
      await runtime.start();
      await login(page);
      expect((await bootstrap()).syncEpoch).toBe(before.syncEpoch);
      expect((await bootstrap()).books).toEqual(before.books);
    }
    await test.step('upgrade the actual image and activate its service worker after saving other tabs', async () => {
      const oldShell = await shellStatus(page);
      expect(oldShell.ready).toBe(true);
      const oldWorker = await (await page.request.get('/sw.js')).text();
      const other = await context!.newPage();
      await other.goto('/books/' + bookId);
      await other.getByLabel('书名', { exact: true }).fill(book.title + ' 未保存');
      const nextImage = process.env.CUBEREADER_TEST_UPDATE_IMAGE || 'cubereader:m8-update';
      await runtime.upgrade(nextImage);
      expect(
        (
          await docker(['inspect', await runtime.containerId(), '--format', '{{.Config.Image}}'])
        ).stdout.trim(),
      ).toBe(nextImage);
      expect(await (await page.request.get('/sw.js')).text()).not.toBe(oldWorker);
      await page.evaluate(async () => {
        await (await navigator.serviceWorker.getRegistration())!.update();
      });
      await expect(page.getByRole('button', { name: '更新应用', exact: true })).toBeVisible();
      await page.getByRole('button', { name: '更新应用', exact: true }).click();
      await expect(page.getByText(/请先保存编辑，完成或取消上传和下载/)).toBeVisible();
      await expect(other.getByLabel('书名', { exact: true })).toHaveValue(book.title + ' 未保存');
      expect((await shellStatus(page)).buildId).toBe(oldShell.buildId);
      await other.getByLabel('书名', { exact: true }).fill(book.title);
      const reload = page.waitForEvent('framenavigated', (frame) => frame === page.mainFrame());
      await page.getByRole('button', { name: '更新应用', exact: true }).click();
      await reload;
      await page.waitForLoadState('domcontentloaded');
      await expect.poll(async () => (await shellStatus(page)).buildId).not.toBe(oldShell.buildId);
      await expect.poll(async () => (await shellStatus(page)).ready).toBe(true);
      await other.close();
      await login(page);
      const afterUpgrade = await bootstrap();
      expect(afterUpgrade.syncEpoch).toBe(before.syncEpoch);
      expect(afterUpgrade.books).toEqual(before.books);
      expect(afterUpgrade.annotations).toEqual(before.annotations);
      expect(afterUpgrade.readingStates).toEqual(before.readingStates);
      await page.goto('/downloads');
      await expect(page.getByText('可离线阅读', { exact: true })).toBeVisible();
      await page.screenshot({
        path: 'output/playwright/m8-upgraded-' + browserName + '.png',
        fullPage: true,
      });
    });
    await context.close();
    context = undefined;

    await runtime.backup();
    const validated = await runtime.maintenanceJson(['verify', '--source', '/restore']);
    expect(validated.validation).toMatchObject({ verifiedFiles: 2, annotations: 1 });
    const tooSmall = await docker(
      [
        'run',
        '--rm',
        '--network',
        'none',
        '--read-only',
        '--env-file',
        runtime.envFile,
        '--tmpfs',
        '/data:size=16m,uid=1000,gid=1000,mode=0750',
        '--mount',
        'type=volume,source=' + runtime.backupVolume + ',target=/restore,readonly',
        runtime.image,
        'node',
        '/app/apps/server/dist/maintenance.js',
        'restore',
        '--source',
        '/restore',
      ],
      true,
    );
    expect(tooSmall.code).not.toBe(0);
    expect(tooSmall.stderr).toContain('Not enough free space');
    const denied = await docker(
      [
        'run',
        '--rm',
        '--network',
        'none',
        '--read-only',
        '--env-file',
        runtime.envFile,
        '--tmpfs',
        '/data:size=16m,uid=0,gid=0,mode=0555',
        runtime.image,
      ],
      true,
    );
    expect(denied.code).not.toBe(0);
    expect(denied.stderr).toContain('UID=1000');

    await runtime.stopProxy();
    context = await launch('device');
    page = context.pages()[0] || (await context.newPage());
    await page.goto(runtime.origin + '/read/' + bookId);
    await waitForReader(page);
    await expect(
      page
        .frames()
        .find((candidate) => candidate.url().startsWith('blob:'))!
        .locator('h1'),
    ).toHaveText('第二章');
    await page.goto('/notebook?book=' + bookId + '&manage=true');
    await expect(page.getByTestId('notebook-entry')).toContainText(originalNote);
    await page.getByRole('button', { name: '编辑', exact: true }).click();
    const offlineNote = '断网后保存在旧设备上的想法，恢复服务器后仍保留。';
    await page.getByLabel('想法', { exact: true }).fill(offlineNote);
    await page.getByRole('button', { name: '保存笔记', exact: true }).click();
    await expect(page.getByTestId('notebook-entry')).toContainText(offlineNote);
    const pending = (await intents(page)).map((intent) => intent.id).sort();
    expect(pending.length).toBeGreaterThan(0);
    let restored: Awaited<ReturnType<typeof runtime.maintenanceJson>>;
    if (browserName === 'chromium') {
      const interrupted = await runtime.killRestoreAfterMarker(bookId);
      const refused = await runtime.compose(['run', '--rm', '--no-deps', 'reader'], true);
      expect(refused.code).not.toBe(0);
      expect(refused.stderr).toContain('Restore maintenance is incomplete');
      restored = await runtime.maintenanceJson(['restore', '--source', '/restore', '--resume']);
      expect(restored.syncEpoch).toBe(interrupted.syncEpoch);
    } else {
      restored = await runtime.maintenanceJson(['restore', '--source', '/restore']);
    }
    expect(restored.syncEpoch).not.toBe(before.syncEpoch);
    expect(restored.validation.annotations).toBe(1);
    expect(restored.validation.readingTimeSegments).toBeGreaterThan(0);
    await runtime.start();
    const generations = await runtime.readData(
      'const fs=require("node:fs");console.log(JSON.stringify({files:fs.readdirSync("/data/books/' +
        bookId +
        '").filter(x=>x.endsWith(".epub")).length,previous:fs.existsSync("' +
        restored.previous +
        '/reader.db")}))',
    );
    expect(JSON.parse(generations.stdout)).toEqual({ files: 1, previous: true });
    await page.goto('/login?returnTo=%2Fsettings%2Fdevice');
    await page.getByLabel('书库访问密码').fill('cubereader-e2e-only');
    await page.getByRole('button', { name: '登录书库', exact: true }).click();
    await expect(page).toHaveURL(/\/settings\/device$/);
    await expect(
      page.getByRole('status').filter({ hasText: '书库历史已变化' }).first(),
    ).toBeVisible();
    expect((await intents(page)).map((intent) => intent.id).sort()).toEqual(pending);
    await page.goto('/notebook?book=' + bookId + '&manage=true');
    await expect(page.getByTestId('notebook-entry')).toContainText(offlineNote);
    const oldWrite = await page.request.post('/api/v1/sync', {
      headers: { Origin: runtime.origin },
      data: {
        protocolVersion: 1,
        syncEpoch: before.syncEpoch,
        deviceId: before.readingStates[0]!.originDeviceId,
        lastServerSeq: 500,
        mutations: [],
      },
    });
    expect(oldWrite.status()).toBe(409);
    expect((await oldWrite.json()).error.code).toBe('SYNC_EPOCH_MISMATCH');
    expect((await bootstrap()).annotations[0]?.note).toBe(originalNote);
    await page.screenshot({
      path: 'output/playwright/m8-preserved-device-' + browserName + '.png',
      fullPage: true,
    });
    await context.close();
    context = await launch('fresh-device');
    page = context.pages()[0] || (await context.newPage());
    await login(page);
    await page.goto('/books/' + bookId);
    await open(page);
    const file = await page.request.get('/api/v1/books/' + bookId + '/file');
    expect(
      createHash('sha256')
        .update(await file.body())
        .digest('hex'),
    ).toBe(book.sha256);
    expect((await page.request.get('/api/v1/books/' + bookId + '/cover')).status()).toBe(200);
    await page.screenshot({
      path: 'output/playwright/m8-restored-reader-' + browserName + '.png',
      fullPage: true,
    });
    await context.close();
    context = undefined;
    const log = (await runtime.compose(['logs', '--no-color', 'reader'])).stdout;
    expect(log).toContain('server.stopped');
    expect(log).not.toContain(originalNote);
    expect(log).not.toContain('cubereader-e2e-only');
    await runtime.stop();
    expect(
      (await runtime.maintenanceJson(['cleanup-restore', '--id', restored.restoreId])).status,
    ).toBe('cleaned');
    const marker = await runtime.readData(
      'console.log(require("node:fs").existsSync("/data/.restore-in-progress.json"))',
    );
    expect(marker.stdout.trim()).toBe('false');
  } finally {
    if (context) {
      const page = context.pages()[0];
      if (page)
        await page
          .screenshot({ path: info.outputPath('failure.png'), fullPage: true })
          .catch(() => {});
      await context.close().catch(() => {});
    }
    await runtime.dispose();
  }
});
