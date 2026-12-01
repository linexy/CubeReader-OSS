import { expect, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { test } from '../helpers/isolatedTest';
import {
  login,
  upload,
  open,
  waitForReader,
  showReaderControls,
  setReaderTheme,
  localActions,
} from '../helpers/reader';
import { makeEpub } from '../helpers/epub';
import type { ListeningPosition } from '../../apps/web/src/reader/tts/types';

interface SpeechRequest {
  bookId: string;
  bookSha256: string;
  text: string;
  voice: string;
}
declare global {
  interface Window {
    ttsFixtureAudioLabels: Map<string, string>;
    ttsFixturePendingLabels: string[];
    ttsFixtureAudioEvents: Record<string, unknown>[];
  }
}

/** Audible PCM16 with only the required RIFF/WAVE chunks for Firefox compatibility. */
function wav(_text: string, seconds: number) {
  const rate = 24_000,
    samples = Math.round(seconds * rate);
  const pcmSize = samples * 2;
  const bytes = Buffer.alloc(44 + pcmSize);
  bytes.write('RIFF');
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(pcmSize, 40);
  for (let i = 0; i < samples; i++)
    bytes.writeInt16LE(Math.round(Math.sin((i * 2 * Math.PI * 220) / rate) * 4096), 44 + i * 2);
  return bytes;
}

async function mockTts(page: Page, duration = 10) {
  await page.evaluate(() => {
    const create = URL.createObjectURL;
    window.ttsFixtureAudioLabels = new Map();
    window.ttsFixturePendingLabels = [];
    window.ttsFixtureAudioEvents = [];
    for (const type of [
      'loadstart',
      'loadedmetadata',
      'canplay',
      'play',
      'playing',
      'pause',
      'seeking',
      'seeked',
      'ended',
      'error',
    ]) {
      document.addEventListener(
        type,
        (event) => {
          const audio = event.target;
          if (!(audio instanceof HTMLAudioElement) || audio.dataset.ttsAudio !== 'true') return;
          window.ttsFixtureAudioEvents.push({
            type,
            at: performance.now(),
            src: audio.currentSrc,
            time: audio.currentTime,
            duration: audio.duration,
            paused: audio.paused,
            ended: audio.ended,
            ready: audio.readyState,
            error: audio.error?.code ?? null,
          });
          window.ttsFixtureAudioEvents.splice(
            0,
            Math.max(0, window.ttsFixtureAudioEvents.length - 80),
          );
        },
        true,
      );
    }
    // Observe real audio blobs without fetching blob: URLs through the application's connect CSP.
    URL.createObjectURL = function (source) {
      const url = create.call(this, source);
      if (source instanceof Blob && source.type === 'audio/wav') {
        const label = window.ttsFixturePendingLabels.shift();
        if (label) window.ttsFixtureAudioLabels.set(url, label);
      }
      return url;
    };
  });
  const bootstrap = await (
    await page.request.get(new URL('/api/v1/bootstrap', page.url()).href)
  ).json();
  const epoch = bootstrap.data.syncEpoch as string;
  const waiters = new Set<() => void>();
  const control = {
    requests: [] as SpeechRequest[],
    hold: false,
    fail: false,
    offline: false,
    successes: 0,
    successLimit: Number.POSITIVE_INFINITY,
    memoryReleases: 0,
    release() {
      this.hold = false;
      for (const release of waiters) release();
      waiters.clear();
    },
  };
  page.once('close', () => control.release());
  await page.route('**/api/v1/tts/status', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'X-Sync-Epoch': epoch },
      body: JSON.stringify({
        data: {
          enabled: true,
          ready: true,
          voices: [
            { id: 'mimo_default', name: 'MiMo 默认', language: 'auto' },
            { id: '冰糖', name: '冰糖', language: 'zh-CN' },
            { id: '茉莉', name: '茉莉', language: 'zh-CN' },
            { id: '苏打', name: '苏打', language: 'zh-CN' },
            { id: '白桦', name: '白桦', language: 'zh-CN' },
            { id: 'Mia', name: 'Mia', language: 'en' },
            { id: 'Chloe', name: 'Chloe', language: 'en' },
            { id: 'Milo', name: 'Milo', language: 'en' },
            { id: 'Dean', name: 'Dean', language: 'en' },
          ],
        },
      }),
    }),
  );
  await page.route('**/api/v1/tts/speech', async (route) => {
    const request = route.request();
    expect(request.method()).toBe('POST');
    expect(request.headers()['x-sync-epoch']).toBe(epoch);
    const body = request.postDataJSON() as SpeechRequest;
    control.requests.push(body);
    if (control.hold) await new Promise<void>((resolve) => waiters.add(resolve));
    try {
      if (control.offline || control.successes >= control.successLimit)
        await route.abort('internetdisconnected');
      else if (control.fail)
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          headers: { 'X-Sync-Epoch': epoch },
          body: JSON.stringify({
            error: {
              code: 'TTS_UNAVAILABLE',
              message: '听书服务暂不可用，请稍后重试。',
              details: null,
            },
          }),
        });
      else {
        control.successes++;
        await page.evaluate((label) => window.ttsFixturePendingLabels.push(label), body.text);
        await route.fulfill({
          status: 200,
          contentType: 'audio/wav',
          headers: { 'X-Sync-Epoch': epoch },
          body: wav(body.text, duration),
        });
      }
    } catch (error) {
      if (!page.isClosed() && !request.failure()) throw error;
    }
  });
  await page.route('**/api/v1/tts/release', async (route) => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().headers()['x-sync-epoch']).toBe(epoch);
    control.memoryReleases++;
    await route.fulfill({ status: 204, headers: { 'X-Sync-Epoch': epoch } });
  });
  return control;
}

const dialog = (page: Page) => page.getByRole('dialog', { name: '听书播放器', exact: true });
const audio = (page: Page) => page.locator('audio[data-tts-audio="true"]');
function media(page: Page) {
  return audio(page).evaluate((audio: HTMLAudioElement) => {
    const label = window.ttsFixtureAudioLabels.get(audio.currentSrc || audio.src) ?? null;
    return {
      label,
      src: audio.currentSrc,
      paused: audio.paused,
      ended: audio.ended,
      currentTime: audio.currentTime,
      duration: audio.duration,
      rate: audio.playbackRate,
      preservesPitch: audio.preservesPitch,
      readyState: audio.readyState,
      seeking: audio.seeking,
      error: audio.error?.code ?? null,
    };
  });
}
async function playing(page: Page) {
  await expect(dialog(page)).toHaveAttribute('data-state', 'playing');
  await expect.poll(async () => (await media(page)).paused).toBe(false);
  await expect.poll(async () => (await media(page)).label).not.toBeNull();
}
async function finishClip(page: Page) {
  await playing(page);
  await expect
    .poll(async () => {
      const state = await media(page);
      return state.readyState >= 2 && !state.seeking;
    })
    .toBe(true);
  const before = (await media(page)).src;
  await audio(page).evaluate((audio: HTMLAudioElement) => {
    audio.currentTime = audio.duration - 0.05;
  });
  await expect
    .poll(async () => {
      const state = await media(page);
      return state.src !== before || state.ended;
    })
    .toBe(true);
}
async function position(page: Page): Promise<ListeningPosition | null> {
  return page.evaluate(() => {
    const key = Object.keys(localStorage).find((key) => key.startsWith('cubereader:tts:v1:'));
    return key ? JSON.parse(localStorage.getItem(key)!) : null;
  });
}
async function seekEnd(page: Page) {
  const progress = dialog(page).getByRole('slider', { name: '听书章节进度' });
  await progress.focus();
  await progress.press('End');
}

test.describe('real browser audio with bounded same-origin speech fixtures', () => {
  test.describe.configure({ timeout: 90_000 });
  // API routing needs to see every request; it cannot intercept requests owned by a Service Worker.
  test.use({ serviceWorkers: 'block' });
  test.afterEach(async ({ page, context }, info) => {
    if (info.status !== info.expectedStatus && !page.isClosed()) {
      const diagnostics = await page.evaluate(() => ({
        events: window.ttsFixtureAudioEvents,
        activeTag: document.activeElement?.tagName,
        activeLabel: document.activeElement?.getAttribute('aria-label'),
        activeClass: document.activeElement?.className,
      }));
      await info.attach('audio-and-focus.json', {
        body: JSON.stringify(diagnostics, null, 2),
        contentType: 'application/json',
      });
    }
    await context.setOffline(false);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test('plays real audio, seeks by duration, switches voice/rate and persists listening separately from explicit original navigation', async ({
    page,
  }) => {
    await login(page);
    const title = await upload(page, {
      body: '<p>第一句正文。</p><p>第二句正文。</p><p>第三句正文。</p>',
    });
    const control = await mockTts(page);
    await open(page);
    const hostBefore = await page.getByTestId('reader-host').boundingBox();
    const original = await localActions(page);
    await page.getByRole('button', { name: '听书', exact: true }).click();
    await playing(page);
    expect(await page.getByTestId('reader-host').boundingBox()).toEqual(hostBefore);
    await expect.poll(async () => (await media(page)).currentTime).toBeGreaterThan(0);
    await dialog(page).getByRole('button', { name: '暂停听书', exact: true }).click();
    await expect(dialog(page)).toHaveAttribute('data-state', 'paused');
    expect((await media(page)).paused).toBe(true);
    await seekEnd(page);
    await expect.poll(async () => (await media(page)).label).toBe('第三句正文。');
    await dialog(page).getByRole('button', { name: '后退15秒', exact: true }).click();
    await expect.poll(async () => (await media(page)).label).toBe('第一句正文。');
    expect((await media(page)).currentTime).toBeCloseTo(5, 1);
    await dialog(page).getByRole('button', { name: '前进15秒', exact: true }).click();
    await expect.poll(async () => (await media(page)).label).toBe('第三句正文。');
    expect((await media(page)).currentTime).toBeCloseTo(0, 1);
    await dialog(page).getByRole('button', { name: '音色', exact: true }).click();
    const voices = page.getByRole('dialog', { name: '听书音色', exact: true });
    await expect(voices.locator('button[aria-pressed]')).toHaveText([
      'MiMo 默认',
      '冰糖使用中',
      '茉莉',
      '苏打',
      '白桦',
      'Mia',
      'Chloe',
      'Milo',
      'Dean',
    ]);
    await voices.getByRole('button', { name: '白桦', exact: true }).click();
    await expect
      .poll(() => control.requests.some((request) => request.voice === '白桦'))
      .toBe(true);
    await expect(dialog(page)).toHaveAttribute('data-state', 'paused');
    await dialog(page).getByRole('button', { name: '语速', exact: true }).click();
    await page
      .getByRole('dialog', { name: '听书语速', exact: true })
      .getByRole('button', { name: '1.5×', exact: true })
      .click();
    expect(await media(page)).toMatchObject({
      label: '第三句正文。',
      rate: 1.5,
      preservesPitch: true,
      duration: 10,
    });
    expect(
      control.requests.every(
        (request) => Object.keys(request).sort().join(',') === 'bookId,bookSha256,text,voice',
      ),
    ).toBe(true);
    expect(await localActions(page)).toEqual(original);
    await dialog(page).getByRole('button', { name: '播放听书', exact: true }).click();
    await playing(page);
    await dialog(page).getByRole('button', { name: '收起听书', exact: true }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: '展开听书播放器', exact: true })).toBeVisible();
    expect((await media(page)).paused).toBe(false);
    await page.getByRole('button', { name: '展开听书播放器', exact: true }).click();
    await dialog(page).getByRole('button', { name: '暂停听书', exact: true }).click();
    await dialog(page).getByRole('button', { name: '原文', exact: true }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect.poll(async () => (await localActions(page)).length).toBe(original.length + 1);
    await showReaderControls(page);
    await page
      .getByRole('link', {
        name: page.viewportSize()!.width < 768 ? '返回书架' : '我的书架',
        exact: true,
      })
      .click();
    await expect(audio(page)).toHaveCount(0);
    const saved = await position(page);
    expect(saved).toMatchObject({ voice: '白桦', rate: 1.5 });
    await page.getByRole('link', { name: `查看《${title}》`, exact: true }).click();
    await waitForReader(page);
    await expect(audio(page)).toHaveCount(0);
    await page.getByRole('button', { name: '听书', exact: true }).click();
    await playing(page);
    expect(await media(page)).toMatchObject({ label: '第三句正文。', rate: 1.5 });
    expect((await media(page)).currentTime).toBeGreaterThanOrEqual(
      Math.max(0, (saved?.seconds ?? 0) - 0.2),
    );
    await dialog(page).getByRole('button', { name: '结束听书', exact: true }).click();
    await expect(audio(page)).toHaveCount(0);
  });

  test('offers the current page when reading and saved listening positions differ, with icon-only reader controls', async ({
    page,
  }) => {
    await login(page);
    await upload(page, { body: '<p>第一章保存的听书位置。</p>' });
    await mockTts(page, 30);
    await open(page);
    const entry = page.getByRole('button', { name: '听书', exact: true });
    await expect(entry).toHaveText('');
    await entry.click();
    await playing(page);
    await expect(dialog(page)).not.toContainText('本章文字进度');
    await dialog(page).getByRole('button', { name: '暂停听书', exact: true }).click();
    await dialog(page).getByRole('button', { name: '结束听书', exact: true }).click();

    await showReaderControls(page);
    await page.getByRole('button', { name: '目录', exact: true }).click();
    await page.getByRole('button', { name: '第二章', exact: true }).click();
    await page.getByRole('button', { name: '听书', exact: true }).click();
    await playing(page);
    const notice = dialog(page).getByRole('status').filter({
      hasText: '当前阅读与播放位置不一致',
    });
    await expect(notice).toBeVisible();
    await notice.getByRole('button', { name: '听当前', exact: true }).click();
    await expect.poll(async () => (await media(page)).label).toBe('第二章');
    await expect(notice).toHaveCount(0);
    await dialog(page).getByRole('button', { name: '收起听书', exact: true }).click();
    const mini = page.getByRole('button', { name: '展开听书播放器', exact: true });
    await expect(mini).toHaveText('');
  });

  test('honors a chapter timer, skips an empty spine section and ends at the real book boundary', async ({
    page,
  }) => {
    await login(page);
    const title = '听书跨章与空章测试';
    const xhtml = (body: string) =>
      `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title></head><body>${body}</body></html>`;
    const fixture = makeEpub({
      title,
      opf: `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">tts-spine</dc:identifier><dc:title>${title}</dc:title><dc:language>zh</dc:language><meta property="dcterms:modified">2020-01-01T00:00:00Z</meta></metadata><manifest><item id="a" href="chapter.xhtml" media-type="application/xhtml+xml"/><item id="empty" href="empty.xhtml" media-type="application/xhtml+xml"/><item id="b" href="last.xhtml" media-type="application/xhtml+xml"/><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/></manifest><spine><itemref idref="a"/><itemref idref="empty"/><itemref idref="b"/></spine></package>`,
      additions: {
        'OPS/chapter.xhtml': xhtml('<h1>起始章</h1><p>第一章第一句。</p><p>第一章最后一句。</p>'),
        'OPS/empty.xhtml': xhtml('<p>***</p><p>😀</p><p hidden="hidden">隐藏文字。</p>'),
        'OPS/last.xhtml': xhtml('<h1>终章</h1><p>最后一句。</p>'),
        'OPS/nav.xhtml': `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>目录</title></head><body><nav epub:type="toc"><ol><li><a href="chapter.xhtml">起始章</a></li><li><a href="empty.xhtml">空白章</a></li><li><a href="last.xhtml">终章</a></li></ol></nav></body></html>`,
      },
    });
    await page.goto(new URL('/', page.url()).href);
    await expect(page.getByRole('button', { name: '导入 EPUB', exact: true })).toBeEnabled();
    await page.getByLabel('选择 EPUB 文件').setInputFiles({
      name: 'tts-spine.epub',
      mimeType: 'application/epub+zip',
      buffer: Buffer.from(fixture),
    });
    await page.getByRole('link', { name: `查看《${title}》`, exact: true }).click();
    await waitForReader(page);
    const control = await mockTts(page),
      original = await localActions(page);
    await page.getByRole('button', { name: '听书', exact: true }).click();
    await playing(page);
    await finishClip(page);
    await expect.poll(async () => (await media(page)).label).toBe('第一章第一句。');
    await dialog(page).getByRole('button', { name: '定时关闭', exact: true }).click();
    await page
      .getByRole('dialog', { name: '定时关闭设置', exact: true })
      .getByRole('button', { name: '播完本章', exact: true })
      .click();
    await seekEnd(page);
    await expect.poll(async () => (await media(page)).label).toBe('第一章最后一句。');
    await finishClip(page);
    await expect(dialog(page)).toHaveAttribute('data-state', 'paused');
    await expect(dialog(page)).toContainText('本章已播完。');
    await expect(dialog(page).getByRole('heading', { name: '起始章', exact: true })).toBeVisible();
    await dialog(page).getByRole('button', { name: '播放听书', exact: true }).click();
    await playing(page);
    await expect.poll(async () => (await media(page)).label).toBe('终章');
    await expect(
      dialog(page).getByRole('button', { name: '听书下一章', exact: true }),
    ).toBeDisabled();
    await finishClip(page);
    await expect.poll(async () => (await media(page)).label).toBe('最后一句。');
    await finishClip(page);
    await expect(dialog(page)).toHaveAttribute('data-state', 'ended');
    await expect(dialog(page)).toContainText('全书已播完');
    expect(
      control.requests.some((request) => ['***', '😀', '隐藏文字。'].includes(request.text)),
    ).toBe(false);
    expect(await localActions(page)).toEqual(original);
    await dialog(page).getByRole('button', { name: '听书目录', exact: true }).click();
    await page
      .getByRole('dialog', { name: '听书章节目录', exact: true })
      .getByRole('button', { name: '空白章', exact: true })
      .click();
    await expect.poll(async () => (await media(page)).label).toBe('终章');
    await expect(dialog(page)).toHaveAttribute('data-state', 'paused');
    await dialog(page).getByRole('button', { name: '听书上一章', exact: true }).click();
    await expect.poll(async () => (await media(page)).label).toBe('起始章');
  });

  test('restores the current sentence after preview and preserves playback intent when selecting the previewed voice', async ({
    page,
  }) => {
    await login(page);
    await upload(page, { body: '<p>试听之后继续当前句。</p>' });
    const control = await mockTts(page, 30);
    await open(page);
    const original = await localActions(page);
    await page.getByRole('button', { name: '听书', exact: true }).click();
    await playing(page);
    const current = (await media(page)).label;
    const sample = '你好，让我们一起翻开书页，听听文字里的故事。';
    const voices = page.getByRole('dialog', { name: '听书音色', exact: true });
    await dialog(page).getByRole('button', { name: '音色', exact: true }).click();
    await voices.getByRole('button', { name: '关闭听书设置', exact: true }).focus();
    await page.keyboard.press('Shift+Tab');
    await expect(voices.getByRole('button', { name: '试听Dean', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(voices.getByRole('button', { name: '关闭听书设置', exact: true })).toBeFocused();
    control.hold = true;
    const previewSince = await page.evaluate(() => performance.now());
    await voices.getByRole('button', { name: '试听白桦', exact: true }).click();
    // A slow speech response must outlive the real short unlock clip's native ended event.
    await expect.poll(() => control.requests.some((request) => request.text === sample)).toBe(true);
    await expect
      .poll(() =>
        page.evaluate(
          (since) =>
            window.ttsFixtureAudioEvents.some(
              (event) =>
                event.type === 'ended' && Number(event.duration) < 1 && Number(event.at) >= since,
            ),
          previewSince,
        ),
      )
      .toBe(true);
    await expect(voices.getByRole('button', { name: '停止试听白桦', exact: true })).toBeVisible();
    control.release();
    await expect.poll(async () => (await media(page)).label).toBe(sample);
    await expect.poll(async () => (await media(page)).paused).toBe(false);
    await page.keyboard.press('Escape');
    await expect(voices).toHaveCount(0);
    await expect(dialog(page).getByRole('button', { name: '音色', exact: true })).toBeFocused();
    await playing(page);
    await expect.poll(async () => (await media(page)).label).toBe(current);
    await dialog(page).getByRole('button', { name: '音色', exact: true }).click();
    await voices.getByRole('button', { name: '试听白桦', exact: true }).click();
    await expect.poll(async () => (await media(page)).label).toBe(sample);
    await voices.getByRole('button', { name: '白桦', exact: true }).click();
    await expect(voices).toHaveCount(0);
    await playing(page);
    await expect.poll(async () => (await media(page)).label).toBe(current);
    expect(
      control.requests.some((request) => request.voice === '白桦' && request.text === current),
    ).toBe(true);
    await dialog(page).getByRole('button', { name: '前进15秒', exact: true }).click();
    await playing(page);
    await expect.poll(async () => (await media(page)).currentTime).toBeGreaterThanOrEqual(15);
    await dialog(page).getByRole('button', { name: '暂停听书', exact: true }).click();
    const pausedAt = (await media(page)).currentTime;
    await dialog(page).getByRole('button', { name: '音色', exact: true }).click();
    await voices.getByRole('button', { name: '试听冰糖', exact: true }).click();
    await expect.poll(async () => (await media(page)).label).toBe(sample);
    await voices.getByRole('button', { name: '关闭听书设置', exact: true }).click();
    await expect(dialog(page)).toHaveAttribute('data-state', 'paused');
    await expect.poll(async () => (await media(page)).label).toBe(current);
    expect(await media(page)).toMatchObject({ paused: true, rate: 1 });
    await expect.poll(async () => (await media(page)).currentTime).toBeCloseTo(pausedAt, 1);
    expect(await localActions(page)).toEqual(original);
  });

  test('does not restart after delayed responses or stop, retries service failure and consumes buffered audio before offline recovery', async ({
    page,
    context,
    browserName,
  }) => {
    await login(page);
    await upload(page, {
      body: '<p>缓冲第一句。</p><p>缓冲第二句。</p><p>缓冲第三句。</p><p>缓冲第四句。</p>',
    });
    const control = await mockTts(page);
    control.hold = true;
    await open(page);
    const original = await localActions(page);
    await page.getByRole('button', { name: '听书', exact: true }).click();
    await expect.poll(() => control.requests.length).toBe(1);
    await dialog(page).getByRole('button', { name: '暂停听书', exact: true }).click();
    control.release();
    await expect.poll(async () => (await media(page)).label).not.toBeNull();
    await expect(dialog(page)).toHaveAttribute('data-state', 'paused');
    expect((await media(page)).paused).toBe(true);
    await dialog(page).getByRole('button', { name: '结束听书', exact: true }).click();
    control.hold = true;
    const before = control.requests.length;
    await page.getByRole('button', { name: '听书', exact: true }).click();
    await expect.poll(() => control.requests.length).toBeGreaterThan(before);
    await dialog(page).getByRole('button', { name: '结束听书', exact: true }).click();
    control.release();
    await expect(audio(page)).toHaveCount(0);
    await expect(dialog(page)).toHaveCount(0);
    control.fail = true;
    await page.getByRole('button', { name: '听书', exact: true }).click();
    await expect(dialog(page)).toHaveAttribute('data-state', 'error');
    await expect(dialog(page).getByRole('alert')).toContainText('听书服务暂不可用');
    control.fail = false;
    control.successLimit = control.successes + 2;
    await dialog(page).getByRole('button', { name: '重试听书', exact: true }).click();
    await playing(page);
    await expect.poll(() => control.successes).toBe(control.successLimit);
    control.offline = true;
    const networkUrls = /^https?:\/\//u;
    if (browserName === 'webkit') {
      // Playwright WebKit's setOffline also rejects pre-created local Blob media with error 4.
      // Interrupt HTTP(S) and publish the offline state while keeping native Blob playback intact.
      await page.route(networkUrls, (route) => route.abort('internetdisconnected'));
      await page.evaluate(() => {
        Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
        window.dispatchEvent(new Event('offline'));
      });
    } else await context.setOffline(true);
    await finishClip(page);
    await expect.poll(async () => (await media(page)).label).toBe('缓冲第一句。');
    await expect(dialog(page)).toHaveAttribute('data-state', 'playing');
    await finishClip(page);
    await expect(dialog(page)).toHaveAttribute('data-state', 'error');
    expect((await media(page)).paused).toBe(true);
    await context.setOffline(false);
    if (browserName === 'webkit') {
      await page.unroute(networkUrls);
      await page.evaluate(() => {
        Reflect.deleteProperty(navigator, 'onLine');
        window.dispatchEvent(new Event('online'));
      });
    }
    control.offline = false;
    control.successLimit = Number.POSITIVE_INFINITY;
    await dialog(page).getByRole('button', { name: '重试听书', exact: true }).click();
    await playing(page);
    await expect.poll(async () => (await media(page)).label).toBe('缓冲第二句。');
    expect(await localActions(page)).toEqual(original);
  });

  test('keeps the cover and main controls reachable for long titles on narrow, landscape and desktop screens in both themes', async ({
    page,
  }, info) => {
    await login(page);
    const title = await upload(page, { body: '<p>这是一段用于真实播放器截图验证的正文。</p>' });
    await page
      .getByLabel('书名', { exact: true })
      .fill(`${title}：山川、海风与那些值得反复聆听的漫长故事——从清晨走到深夜的阅读手记`);
    await page.getByRole('button', { name: '保存修改', exact: true }).click();
    await expect(page.getByText('书籍信息已保存', { exact: true })).toBeVisible();
    await mockTts(page, 30);
    await open(page);
    await page.getByRole('button', { name: '听书', exact: true }).click();
    await playing(page);
    await dialog(page).getByRole('button', { name: '暂停听书', exact: true }).click();
    await dialog(page).getByRole('button', { name: '收起听书', exact: true }).focus();
    await page.keyboard.press('Shift+Tab');
    await expect(dialog(page).getByRole('button', { name: '听书目录', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(dialog(page).getByRole('button', { name: '收起听书', exact: true })).toBeFocused();
    await mkdir('output/playwright/tts', { recursive: true });
    for (const theme of ['light', 'dark'] as const) {
      await dialog(page).getByRole('button', { name: '收起听书', exact: true }).click();
      await setReaderTheme(page, theme);
      await page.getByRole('button', { name: '展开听书播放器', exact: true }).click();
      for (const size of [
        { width: 320, height: 740 },
        { width: 375, height: 812 },
        { width: 430, height: 932 },
        { width: 1280, height: 900 },
        { width: 812, height: 375 },
      ]) {
        await page.setViewportSize(size);
        await expect(dialog(page).locator('.reader-audio-cover img')).toBeVisible();
        // Assert the rendered cover frame; WebKit rounds a fraction of its cropped image border.
        await expect(dialog(page).locator('.reader-audio-cover')).toBeInViewport({ ratio: 1 });
        await expect(dialog(page).locator('.reader-audio-chapter')).toBeInViewport({ ratio: 1 });
        await expect(
          dialog(page).getByRole('button', { name: '音色', exact: true }),
        ).toBeInViewport({ ratio: 1 });
        await expect(
          dialog(page).getByRole('button', { name: '定时关闭', exact: true }),
        ).toBeInViewport({ ratio: 1 });
        const play = dialog(page).getByRole('button', { name: '播放听书', exact: true });
        const box = await play.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.y).toBeGreaterThanOrEqual(0);
        expect(box!.y + box!.height).toBeLessThanOrEqual(size.height);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        await page.keyboard.press('Tab');
        expect(
          await page.evaluate(
            () => document.activeElement?.closest('.reader-audio-dialog') !== null,
          ),
        ).toBe(true);
        await page.mouse.move(1, 1);
        await page.screenshot({
          path: `output/playwright/tts/player-${info.project.name}-${size.width}x${size.height}-${theme}.png`,
        });
      }
    }
  });
});
