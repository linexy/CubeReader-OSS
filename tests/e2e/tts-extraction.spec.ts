import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { makeEpub } from '../helpers/epub';
import { startReaderHarness } from '../helpers/browserReaderHarness';
import type { ReaderTtsChapter } from '../../apps/web/src/reader/engine/types';

const xhtml = (head: string, body: string) =>
  `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>听书测试</title>${head}</head><body>${body}</body></html>`;
const firstBody = `<h1>章一</h1>
  <p>***</p><p>😀😀</p><p>……</p><p>——</p>
  <p id="english">Dr. Smith paid 3.14 on 2026.09.16.</p>
  <p>换行无句号</p><p>内联 <span>English</span> <span>words</span> 继续。</p>
  <p><ruby>汉<rp>（</rp><rt>hàn</rt><rp>）</rp></ruby>字注音后面。</p>
  <p>正文保留<sup><a role="doc-noteref" href="#legacy">1</a></sup>完成。</p>
  <p id="legacy"><a role="doc-backlink" href="#english">↩</a>旧式脚注正文不朗读。</p>
  <aside epub:type="footnote"><p>语义脚注正文不朗读。</p></aside>
  <nav><p>正文内目录不朗读。</p></nav>
  <p hidden="hidden">属性隐藏不朗读。</p><p aria-hidden="true">辅助隐藏不朗读。</p>
  <p class="concealed">外链样式隐藏不朗读。</p><p class="import-hidden">导入样式隐藏不朗读。</p>
  <p style="visibility:hidden">行内隐藏不朗读。</p>
  <p class="inline-hidden">内嵌样式隐藏不朗读。</p>
  <object><style>body { display:none }</style></object>
  <style>.after-forbidden { display:none }</style><p class="after-forbidden">净化后样式隐藏不朗读。</p>
  <script>window.top.ttsUnsafeExecuted = true;</script>
  <img alt="一张山水图" src="cover.png"/>
  <figure><img alt="不要重复图片替代说明" src="cover.png"/><figcaption>正文图片说明。</figcaption></figure>
  <p>${'长'.repeat(420)}</p>`;
const bytes = makeEpub({
  opf: `<?xml version="1.0"?><package version="3.0" unique-identifier="uid" xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">tts-test</dc:identifier><dc:title>听书测试</dc:title><dc:language>zh</dc:language><meta property="dcterms:modified">2020-01-01T00:00:00Z</meta></metadata><manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/>
    <item id="notes" href="notes.xhtml" media-type="application/xhtml+xml"/>
    <item id="empty" href="empty.xhtml" media-type="application/xhtml+xml"/>
    <item id="last" href="last.xhtml" media-type="application/xhtml+xml"/>
    <item id="style" href="main.css" media-type="text/css"/>
    <item id="import" href="extra.css" media-type="text/css"/>
    <item id="cover" href="cover.png" media-type="image/png"/>
    </manifest><spine><itemref idref="nav"/><itemref idref="chapter"/><itemref idref="notes" linear="no"/><itemref idref="empty"/><itemref idref="last"/></spine></package>`,
  additions: {
    'OPS/chapter.xhtml': xhtml(
      '<link rel="stylesheet" href="main.css"/><link rel="stylesheet" href="https://tts-untrusted.invalid/style.css"/><style>@import "https://tts-untrusted.invalid/import.css"; .inline-hidden { display:none } body { background-image:url("https://tts-untrusted.invalid/image.png") }</style>',
      firstBody,
    ),
    'OPS/nav.xhtml': xhtml(
      '',
      '<nav epub:type="toc"><ol><li><a href="chapter.xhtml">章一</a></li><li><a href="empty.xhtml">空章</a></li><li><a href="last.xhtml">终章</a></li></ol></nav>',
    ),
    'OPS/notes.xhtml': xhtml('', '<aside epub:type="footnotes"><p>非线性注释。</p></aside>'),
    'OPS/empty.xhtml': xhtml('', '<p hidden="hidden">无可朗读文字。</p>'),
    'OPS/last.xhtml': xhtml('', '<h1>终章</h1><p id="last">来到最后一章。故事结束。</p>'),
    'OPS/main.css': '@import "extra.css"; .concealed { display:none }',
    'OPS/extra.css': '.import-hidden { display:none }',
  },
});
const input = {
  bytes: Buffer.from(bytes).toString('base64'),
  sha256: createHash('sha256').update(bytes).digest('hex'),
};
async function open(page: Page) {
  await startReaderHarness(page);
  await page.evaluate((input) => window.readerHarness.open(input), input);
}
async function read(page: Page, index = 1) {
  return page.evaluate((index) => window.readerHarness.ttsRead(index), index);
}

test('extracts safe audible text from a real EPUB with original spine indices and stable sentence CFIs', async ({
  page,
}) => {
  const externalRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith('https://tts-untrusted.invalid/'))
      externalRequests.push(request.url());
  });
  await open(page);
  const before = await page.evaluate(() => window.readerHarness.state());
  expect(await page.evaluate(() => window.readerHarness.ttsChapters())).toEqual([
    { index: 1, href: 'OPS/chapter.xhtml', title: '章一' },
    { index: 3, href: 'OPS/empty.xhtml', title: '空章' },
    { index: 4, href: 'OPS/last.xhtml', title: '终章' },
  ]);
  const chapter = await read(page);
  expect(chapter.sentences.slice(0, 8).map((sentence) => sentence.text)).toEqual([
    '章一',
    'Dr. Smith paid 3.14 on 2026.09.16.',
    '换行无句号',
    '内联 English words 继续。',
    '汉字注音后面。',
    '正文保留完成。',
    '一张山水图',
    '正文图片说明。',
  ]);
  expect(
    chapter.sentences
      .slice(8)
      .map((sentence) => sentence.text)
      .join(''),
  ).toBe('长'.repeat(420));
  expect(chapter.sentences.every((sentence) => Array.from(sentence.text).length <= 200)).toBe(true);
  expect((await read(page, 3)).sentences).toEqual([]);
  const after = await page.evaluate(() => window.readerHarness.state());
  expect(after.locator).toEqual(before.locator);
  expect(after.relocations).toEqual(before.relocations);
  expect(after.errors).toEqual([]);
  expect(await page.evaluate(() => Object.hasOwn(window, 'ttsUnsafeExecuted'))).toBe(false);
  expect(externalRequests).toEqual([]);
  expect(await page.locator('[data-reader-tts-document]').count()).toBe(0);
  const english = chapter.sentences[1]!;
  expect(
    await page.evaluate(({ chapter, cfi }) => window.readerHarness.ttsFind(chapter, cfi), {
      chapter,
      cfi: english.cfi,
    }),
  ).toBe(1);
  await page.evaluate((cfi) => window.readerHarness.goTo(cfi), english.cfi);
  expect(
    await page.evaluate((cfi) => window.readerHarness.capture(cfi), english.cfi),
  ).toMatchObject({ text: english.text, visible: true });
  const again = await read(page);
  expect(again.sentences.map((sentence) => sentence.cfi)).toEqual(
    chapter.sentences.map((sentence) => sentence.cfi),
  );
});

test('keeps audible highlighting separate from annotations and restores it on chapter remount and font reflow', async ({
  page,
}) => {
  await open(page);
  const chapter = await read(page),
    english = chapter.sentences[1]!;
  await page.evaluate((sentence) => window.readerHarness.ttsReturn(sentence.cfi), english);
  const body = await page.evaluate((cfi) => window.readerHarness.capture(cfi).body, english.cfi);
  await page.evaluate(
    (cfi) =>
      window.readerHarness.annotations([
        { id: 'user-mark', cfi, kind: 'highlight', color: '#ffe28a' },
      ]),
    english.cfi,
  );
  const before = await page.evaluate(() => window.readerHarness.state());
  await page.evaluate((cfi) => window.readerHarness.ttsHighlight(cfi), english.cfi);
  expect(await page.evaluate(() => window.readerHarness.ttsOverlays())).toBe(1);
  expect(await page.evaluate(() => window.readerHarness.overlays())).toHaveLength(1);
  expect((await page.evaluate(() => window.readerHarness.state())).relocations).toEqual(
    before.relocations,
  );
  expect(await page.evaluate((cfi) => window.readerHarness.capture(cfi).body, english.cfi)).toBe(
    body,
  );
  await page.evaluate(() => window.readerHarness.preferences({ fontSize: 28 }));
  expect(await page.evaluate(() => window.readerHarness.ttsOverlays())).toBe(1);
  const last = (await read(page, 4)).sentences[1]!;
  await page.evaluate((cfi) => window.readerHarness.ttsHighlight(cfi), last.cfi);
  expect(await page.evaluate(() => window.readerHarness.ttsOverlays())).toBe(0);
  await page.evaluate((cfi) => window.readerHarness.goTo(cfi), last.cfi);
  await expect.poll(() => page.evaluate(() => window.readerHarness.ttsOverlays())).toBe(1);
  expect(await page.evaluate((cfi) => window.readerHarness.capture(cfi), last.cfi)).toMatchObject({
    text: last.text,
    visible: true,
  });
  await page.evaluate((cfi) => window.readerHarness.goTo(cfi), english.cfi);
  await page.evaluate(() => window.readerHarness.ttsHighlight(null));
  expect(await page.evaluate(() => window.readerHarness.ttsOverlays())).toBe(0);
  expect(await page.evaluate(() => window.readerHarness.overlays())).toHaveLength(1);
  await page.evaluate(() => window.readerHarness.close());
  expect(await page.locator('[data-reader-tts-document]').count()).toBe(0);
});

test('cancels delayed EPUB stylesheet reads and prevents retired sessions from creating extraction frames', async ({
  page,
}) => {
  await open(page);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  expect(await page.evaluate(() => window.readerHarness.cancelTtsRead(1))).toBe('AbortError');
  expect(await page.locator('[data-reader-tts-document]').count()).toBe(0);
  expect((await read(page)).sentences.length).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.readerHarness.cancelTtsRead(1, true))).toBe('AbortError');
  expect(await page.locator('[data-reader-tts-document]').count()).toBe(0);
  await page.evaluate((input) => window.readerHarness.open(input), input);
  const chapter: ReaderTtsChapter = await read(page);
  expect(chapter.sentences[0]!.text).toBe('章一');
  expect(errors).toEqual([]);
});

test('bounds repeated cached CSS imports before creating a styled extraction document', async ({
  page,
}) => {
  await startReaderHarness(page);
  const files = unzipSync(bytes);
  for (let index = 0; index < 6; index++)
    files[`OPS/${index === 0 ? 'main' : `amplify-${index}`}.css`] = strToU8(
      `@import "amplify-${index + 1}.css";`.repeat(4),
    );
  files['OPS/amplify-6.css'] = strToU8('.example { color: red; }'.repeat(64));
  const amplified = Buffer.from(zipSync(files));
  await page.evaluate((input) => window.readerHarness.open(input), {
    bytes: amplified.toString('base64'),
    sha256: createHash('sha256').update(amplified).digest('hex'),
  });
  const before = await page.evaluate(() => window.readerHarness.state().locator);
  const result = await page.evaluate(async () => {
    try {
      await window.readerHarness.ttsRead(1);
      return 'unexpected-success';
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  });
  expect(result).toContain('章节样式过大');
  expect(await page.locator('[data-reader-tts-document]').count()).toBe(0);
  expect(await page.evaluate(() => window.readerHarness.state().locator)).toEqual(before);
});
