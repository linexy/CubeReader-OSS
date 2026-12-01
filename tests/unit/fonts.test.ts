import { afterEach, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { bundledFont, bundledFonts } from '../../apps/web/src/reader/fonts/catalog';
import { loadFontResources, type FontAsset } from '../../apps/web/src/reader/fonts/resources';
import { SessionFonts } from '../../apps/web/src/reader/engine/foliate/fonts';
import { restorePreferences } from '../../apps/web/src/reader/preferences';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it('restores valid preference fields while rejecting unknown CSS/font IDs and invalid values', () => {
  const value = restorePreferences({
    fontFamily: 'url(https://example.invalid/font)',
    fontSize: 28,
    theme: 'unexpected',
    flow: 'scrolled',
    letterSpacing: -0.04,
  });
  expect(value).toMatchObject({
    fontFamily: 'system-serif',
    fontSize: 28,
    theme: 'light',
    flow: 'scrolled',
    letterSpacing: 0,
  });
});
it('migrates the removed system sans font without resetting other preferences', () => {
  expect(restorePreferences({ fontFamily: 'system-sans', fontSize: 28 })).toMatchObject({
    fontFamily: 'system-serif',
    fontSize: 28,
  });
});
it('ships every licensed WOFF2 subset with its real content hash and byte count', async () => {
  expect(bundledFont.license).toBe('OFL-1.1');
  expect(bundledFont.files).toHaveLength(101);
  expect(new Set(bundledFont.files.map((file) => file.url)).size).toBe(101);
  for (const file of bundledFont.files) {
    const data = await readFile(`apps/web/public${file.url}`);
    expect(data.length).toBe(file.bytes);
    expect(data.subarray(0, 4).toString()).toBe('wOF2');
    const hash = createHash('sha256').update(data).digest('hex');
    expect(hash).toBe(file.sha256);
    expect(file.url).toBe(`/assets/fonts/${hash}.woff2`);
  }
  expect(await readFile('apps/web/public/assets/fonts/OFL.txt', 'utf8')).toContain(
    'SIL OPEN FONT LICENSE',
  );
});

it('ships both additional fonts with validated content-addressed subsets', async () => {
  for (const font of bundledFonts.slice(1)) {
    expect(restorePreferences({ fontFamily: font.id }).fontFamily).toBe(font.id);
    expect(font.files.length).toBeGreaterThan(0);
    for (const file of font.files) {
      const data = await readFile(`apps/web/public${file.url}`);
      expect(data.length).toBe(file.bytes);
      expect(data.length).toBeLessThan(3 * 1024 * 1024);
      expect(data.subarray(0, 4).toString()).toBe('wOF2');
      expect(createHash('sha256').update(data).digest('hex')).toBe(file.sha256);
    }
  }
});

it('switches between bundled families without reusing the wrong prepared font', async () => {
  vi.stubGlobal('location', { origin: 'https://reader.test' });
  const fetch = vi.fn(
    async (url: URL) =>
      new Response(new Uint8Array(await readFile(`apps/web/public${url.pathname}`))),
  );
  vi.stubGlobal('fetch', fetch);
  const session = new SessionFonts();
  try {
    const loaded = [];
    for (const font of bundledFonts) {
      const prepared = await session.prepare(font.id, new AbortController().signal);
      expect(prepared.id).toBe(font.id);
      expect(prepared.faces).toContain(`font-family: "${font.family}"`);
      loaded.push(prepared);
    }
    const calls = fetch.mock.calls.length;
    for (const font of loaded)
      expect(await session.prepare(font.id, new AbortController().signal)).toBe(font);
    expect(fetch).toHaveBeenCalledTimes(calls);
  } finally {
    session.destroy();
  }
});

function fixture(): { asset: FontAsset; bytes: Uint8Array<ArrayBuffer> } {
  const bytes = new TextEncoder().encode('wOF2font-test-bytes');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return {
    bytes,
    asset: {
      url: `/assets/fonts/${sha256}.woff2`,
      sha256,
      bytes: bytes.length,
      unicodeRange: 'U+0-FF',
    },
  };
}
it('rejects partial files, same-size corruption, and resources outside the font catalog path', async () => {
  vi.stubGlobal('location', { origin: 'https://reader.test' });
  const { asset, bytes } = fixture();
  const fetch = vi.fn(async () => new Response(bytes.slice(0, -1)));
  vi.stubGlobal('fetch', fetch);
  await expect(loadFontResources([asset], new AbortController().signal)).rejects.toThrow('不完整');
  const corrupt = bytes.slice();
  corrupt[corrupt.length - 1] = 0;
  fetch.mockImplementation(async () => new Response(corrupt));
  await expect(loadFontResources([asset], new AbortController().signal)).rejects.toThrow(
    '校验失败',
  );
  const before = fetch.mock.calls.length;
  await expect(
    loadFontResources(
      [{ ...asset, url: 'https://external.test/font.woff2' }],
      new AbortController().signal,
    ),
  ).rejects.toThrow('地址无效');
  expect(fetch).toHaveBeenCalledTimes(before);
});
it('cancels all pending font reads when a newer selection or closed session aborts them', async () => {
  vi.stubGlobal('location', { origin: 'https://reader.test' });
  const signals: AbortSignal[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (_url, options: RequestInit) =>
        new Promise((_resolve, reject) => {
          const signal = options.signal!;
          signals.push(signal);
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        }),
    ),
  );
  const { asset } = fixture(),
    controller = new AbortController();
  const read = loadFontResources([asset, asset], controller.signal);
  controller.abort();
  await expect(read).rejects.toMatchObject({ name: 'AbortError' });
  expect(signals).toHaveLength(2);
  expect(signals.every((signal) => signal.aborted)).toBe(true);
});
it('reuses session font URLs and revokes only the disposed session resources', async () => {
  vi.stubGlobal('location', { origin: 'https://reader.test' });
  const fetch = vi.fn(
    async (url: URL) =>
      new Response(new Uint8Array(await readFile(`apps/web/public${url.pathname}`))),
  );
  vi.stubGlobal('fetch', fetch);
  const create = vi.spyOn(URL, 'createObjectURL'),
    revoke = vi.spyOn(URL, 'revokeObjectURL');
  const first = new SessionFonts(),
    second = new SessionFonts(),
    signal = new AbortController().signal;
  const loaded = await first.prepare('app-cjk-serif', signal);
  await first.prepare('system-sans', signal);
  expect(await first.prepare('app-cjk-serif', signal)).toBe(loaded);
  expect(fetch).toHaveBeenCalledTimes(101);
  const firstUrls = create.mock.results.map((result) => result.value);
  await second.prepare('app-cjk-serif', signal);
  const secondUrls = create.mock.results.slice(101).map((result) => result.value);
  first.destroy();
  first.destroy();
  expect(revoke.mock.calls.flat()).toEqual(firstUrls);
  expect(revoke.mock.calls.flat().some((url) => secondUrls.includes(url))).toBe(false);
  second.destroy();
  expect(revoke).toHaveBeenCalledTimes(202);
});
