import { expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import type {} from './reader-harness';
import type { ReaderPreferences } from '../../packages/shared/src';

export async function startReaderHarness(page: Page, preferences?: Partial<ReaderPreferences>) {
  const manifest = JSON.parse(
    await readFile('apps/web/dist/.vite/manifest.json', 'utf8'),
  ) as Record<string, { file: string; src?: string }>;
  const entry = Object.values(manifest).find((entry) => entry.src?.endsWith('reader-harness.ts'));
  if (!entry) throw new Error('Reader harness missing: run pnpm test:e2e to build the test entry.');
  await page.goto('/');
  await page.addScriptTag({ type: 'module', url: `/${entry.file}` });
  await expect.poll(() => page.evaluate(() => typeof window.readerHarness)).toBe('object');
  const filename = 'tests/fixtures/epub/typography-overlay.epub';
  const bytes = await readFile(filename);
  const input = {
    bytes: bytes.toString('base64'),
    sha256: createHash('sha256').update(bytes).digest('hex'),
    ...(preferences ? { preferences } : {}),
  };
  const openMs = await page.evaluate(async (input) => {
    const started = performance.now();
    await window.readerHarness.open(input);
    return performance.now() - started;
  }, input);
  return { input, openMs, fixture: { filename, sha256: input.sha256, bytes: bytes.length } };
}
