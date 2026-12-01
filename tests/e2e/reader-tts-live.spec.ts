import { expect } from '@playwright/test';
import { test } from '../helpers/isolatedTest';
import { mkdir, writeFile } from 'node:fs/promises';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { makeEpub } from '../helpers/epub';
import { localActions, login, waitForReader } from '../helpers/reader';

// Opt-in integration: it consumes real MiMo output for ten minutes. CI without a configured
// key runs the deterministic controller/API/browser suites instead of pretending to synthesize.
test.skip(!process.env.MIMO_API_KEY, 'Set MIMO_API_KEY to a MiMo API key for live playback.');
const seconds = Number(process.env.TTS_LIVE_SECONDS ?? 600);

interface PlaybackEvidence {
  completedSeconds: number;
  lastDuration: number;
  ended: number;
  startedAt: number | null;
  playingEvents: number;
  waitingEvents: number;
}
declare global {
  interface Window {
    ttsLiveEvidence: PlaybackEvidence;
  }
}

test('plays actual MiMo speech continuously across EPUB chapters and returns to the spoken text', async ({
  page,
}, testInfo) => {
  test.setTimeout((seconds + 180) * 1000);
  await login(page);
  await page.goto('/');
  const title = '山间来信 · 听书长时验证';
  const paragraph = (index: number) =>
    `<p>这是旅途中的第${index + 1}封信。清晨的风吹过山坡，河水沿着石头慢慢流动，我们把沿途的故事写在纸上，等待远方的朋友打开书页。</p>`;
  const files = unzipSync(
    makeEpub({ title, body: Array.from({ length: 8 }, (_, i) => paragraph(i)).join('') }),
  );
  files['OPS/package.opf'] = strToU8(
    strFromU8(files['OPS/package.opf']!)
      .replace(
        '</manifest>',
        '<item id="second" href="second.xhtml" media-type="application/xhtml+xml"/></manifest>',
      )
      .replace('</spine>', '<itemref idref="second"/></spine>'),
  );
  files['OPS/second.xhtml'] = strToU8(
    `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>沿河而行</title></head><body><h1>沿河而行</h1>${Array.from({ length: 90 }, (_, i) => paragraph(i + 8)).join('')}</body></html>`,
  );
  files['OPS/nav.xhtml'] = strToU8(
    strFromU8(files['OPS/nav.xhtml']!).replace(
      '</ol>',
      '<li><a href="second.xhtml">沿河而行</a></li></ol>',
    ),
  );
  await expect(page.getByRole('button', { name: '导入 EPUB', exact: true })).toBeEnabled();
  await page.getByLabel('选择 EPUB 文件').setInputFiles({
    name: 'listening-live.epub',
    mimeType: 'application/epub+zip',
    buffer: Buffer.from(zipSync(files)),
  });
  await page.getByRole('link', { name: `查看《${title}》`, exact: true }).click();
  await waitForReader(page);
  const before = await localActions(page);
  const requests: { status: number; milliseconds: number }[] = [];
  page.on('response', (response) => {
    if (response.url().endsWith('/api/v1/tts/speech')) {
      const timing = response.request().timing();
      requests.push({ status: response.status(), milliseconds: timing.responseStart });
    }
  });
  const clickAt = Date.now();
  await page.getByRole('button', { name: '听书', exact: true }).click();
  const audio = page.locator('audio[data-tts-audio]');
  await audio.evaluate((element: HTMLAudioElement) => {
    const evidence: PlaybackEvidence = {
      completedSeconds: 0,
      lastDuration: 0,
      ended: 0,
      startedAt: null,
      playingEvents: 0,
      waitingEvents: 0,
    };
    window.ttsLiveEvidence = evidence;
    element.addEventListener('loadedmetadata', () => {
      if (element.duration > 0.2) evidence.lastDuration = element.duration;
    });
    element.addEventListener('ended', () => {
      if (evidence.lastDuration > 0.2) {
        evidence.completedSeconds += evidence.lastDuration;
        evidence.ended++;
      }
    });
    element.addEventListener('playing', () => {
      if (element.duration <= 0.2) return;
      evidence.startedAt ??= Date.now();
      evidence.playingEvents++;
    });
    element.addEventListener('waiting', () => {
      evidence.waitingEvents++;
    });
  });
  const player = page.getByRole('dialog', { name: '听书播放器', exact: true });
  await expect
    .poll(
      async () => {
        const state = await player.getAttribute('data-state');
        return state === 'playing' || state === 'paused' || state === 'error';
      },
      { timeout: 70_000 },
    )
    .toBe(true);
  if ((await player.getAttribute('data-state')) === 'paused')
    await player.getByRole('button', { name: '播放听书', exact: true }).click();
  await expect(player).toHaveAttribute('data-state', 'playing');
  await expect
    .poll(() => audio.evaluate((element: HTMLAudioElement) => element.duration))
    .toBeGreaterThan(0.2);
  const firstAudioMs = Date.now() - clickAt;
  const samples: { elapsed: number; played: number; state: string | null }[] = [];
  const began = Date.now();
  let lastProgress = 0,
    lastProgressAt = began;
  for (;;) {
    const played = await audio.evaluate(
      (element: HTMLAudioElement) =>
        window.ttsLiveEvidence.completedSeconds +
        (Number.isFinite(element.currentTime) ? element.currentTime : 0),
    );
    const state = await player.getAttribute('data-state');
    expect(state, (await player.locator('.reader-audio-status').textContent()) ?? '').not.toBe(
      'error',
    );
    expect(state).not.toBe('paused');
    const now = Date.now();
    if (played > lastProgress + 0.05) {
      lastProgress = played;
      lastProgressAt = now;
    }
    expect(now - lastProgressAt, 'No media progress for 20 seconds').toBeLessThan(20_000);
    samples.push({ elapsed: (now - began) / 1000, played, state });
    if (played >= seconds) break;
    expect(now - began).toBeLessThan((seconds + 90) * 1000);
    // This is a measured-duration acceptance run, intentionally allowing real media time to pass.
    await page.waitForTimeout(5000);
  }
  const evidence = await page.evaluate(() => window.ttsLiveEvidence);
  await player.getByRole('button', { name: '暂停听书', exact: true }).click();
  expect(evidence.ended).toBeGreaterThan(1);
  expect(requests.length).toBeGreaterThan(2);
  expect(requests.every((request) => request.status === 200)).toBe(true);
  expect(await localActions(page)).toEqual(before);
  if (seconds >= 600)
    await expect(player.locator('.reader-audio-chapter h3')).toHaveText('沿河而行');
  await mkdir('output/playwright/tts', { recursive: true });
  await page.screenshot({ path: `output/playwright/tts/live-${testInfo.project.name}.png` });
  await writeFile(
    `output/playwright/tts/live-${testInfo.project.name}.json`,
    JSON.stringify(
      {
        source: 'real MiMo HTTPS synthesis; native HTMLAudioElement; no API/media mocks',
        requestedSeconds: seconds,
        firstAudioMs,
        wallSeconds: (Date.now() - began) / 1000,
        evidence,
        requests,
        samples,
      },
      null,
      2,
    ),
  );
  await player.getByRole('button', { name: '原文', exact: true }).click();
  await expect(player).toHaveCount(0);
  await expect.poll(async () => (await localActions(page)).length).toBeGreaterThan(before.length);
  await expect(page.locator('audio[data-tts-audio]')).toHaveCount(1);
});
