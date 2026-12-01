import { test, expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { cpus, platform, arch, release } from 'node:os';
import { startReaderHarness } from '../helpers/browserReaderHarness';
import { bundledFonts } from '../../apps/web/src/reader/fonts/catalog';

test('records a reproducible adapter performance baseline for the fixed typography fixture', async ({
  page,
  browser,
}, info) => {
  const sample = await startReaderHarness(page);
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const requests = (
          await Promise.all(
            (await caches.keys()).map(async (name) => (await caches.open(name)).keys()),
          )
        ).flat();
        return new Set(
          requests
            .filter((request) => new URL(request.url).pathname.endsWith('.woff2'))
            .map((request) => request.url),
        ).size;
      }),
    )
    .toBe(bundledFonts.reduce((count, font) => count + font.files.length, 0));
  const measurement = await page.evaluate(
    async ({ input, firstOpen }) => {
      const open = [firstOpen],
        pageTurn = [],
        layout = [];
      for (let index = 0; index < 4; index++) {
        const started = performance.now();
        await window.readerHarness.open(input);
        open.push(performance.now() - started);
      }
      for (let index = 0; index < 12; index++) {
        const before = window.readerHarness.state().locator?.cfi;
        const started = performance.now();
        if (index % 2) await window.readerHarness.previous();
        else await window.readerHarness.next();
        pageTurn.push(performance.now() - started);
        if (window.readerHarness.state().locator?.cfi === before)
          throw new Error('A measured page turn did not change location.');
      }
      let started = performance.now();
      await window.readerHarness.preferences({
        respectPublisherStyles: false,
        fontFamily: 'app-cjk-serif',
      });
      const firstBundledFont = performance.now() - started;
      if (window.readerHarness.state().typography?.status !== 'ready')
        throw new Error('Font fallback cannot be measured as a successful font load.');
      for (let index = 0; index < 12; index++) {
        started = performance.now();
        await window.readerHarness.preferences({
          fontFamily: index % 2 ? 'app-cjk-serif' : 'system-serif',
          fontSize: index % 2 ? 22 : 18,
        });
        layout.push(performance.now() - started);
      }
      const errors = window.readerHarness.state().errors;
      await window.readerHarness.close();
      return { open, pageTurn, layout, firstBundledFont, errors };
    },
    { input: sample.input, firstOpen: sample.openMs },
  );
  expect(measurement.errors).toEqual([]);
  const summarize = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    return {
      n: sorted.length,
      p50: sorted[Math.ceil(sorted.length * 0.5) - 1],
      p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
    };
  };
  const record = {
    measuredAt: new Date().toISOString(),
    project: info.project.name,
    environment: {
      platform: platform(),
      arch: arch(),
      os: release(),
      cpu: cpus()[0]?.model,
      node: process.version,
      browser: browser.version(),
      viewport: info.project.use.viewport,
    },
    fixture: sample.fixture,
    scope:
      'HTTPS production-mode adapter harness; warm application shell, in-memory local EPUB Blob; bundled font bytes already precached; not a device or full-app cold-start benchmark.',
    milliseconds: {
      open: summarize(measurement.open),
      pageTurn: summarize(measurement.pageTurn),
      layout: summarize(measurement.layout),
      firstBundledFont: measurement.firstBundledFont,
    },
    samples: measurement,
  };
  const json = JSON.stringify(record, null, 2) + '\n';
  await mkdir('test-results', { recursive: true });
  await writeFile(`test-results/reader-performance-${info.project.name}.json`, json);
  await info.attach('reader-performance', { body: json, contentType: 'application/json' });
});
