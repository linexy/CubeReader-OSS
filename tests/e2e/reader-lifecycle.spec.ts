import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { startReaderHarness } from '../helpers/browserReaderHarness';
import { makeEpub } from '../helpers/epub';
import type { FoliateView } from '../../apps/web/src/reader/engine/foliate/vendorTypes';

declare global {
  interface Window {
    readerLifecycleProbe: { resizeCalls: number };
  }
}

function bookInput(bytes: Uint8Array) {
  return {
    bytes: Buffer.from(bytes).toString('base64'),
    sha256: createHash('sha256').update(bytes).digest('hex'),
    preferences: { fontFamily: 'system-serif' as const },
  };
}

async function openFixture(page: Page, bytes: Uint8Array) {
  const input = bookInput(bytes);
  await page.evaluate((input) => window.readerHarness.open(input), input);
  return input;
}

test('chapter changes release document selections and window listeners before the book closes', async ({
  page,
}) => {
  await startReaderHarness(page, { fontFamily: 'system-serif' });
  await page.evaluate(async () => {
    await window.readerHarness.close();
    window.readerLifecycleProbe = { resizeCalls: 0 };
    const add = window.addEventListener.bind(window);
    window.addEventListener = (
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ) => {
      if (type !== 'resize') return add(type, listener, options);
      add(
        type,
        (event) => {
          window.readerLifecycleProbe.resizeCalls++;
          if (typeof listener === 'function') listener.call(window, event);
          else listener?.handleEvent(event);
        },
        options,
      );
    };
  });
  const files = unzipSync(makeEpub({ title: 'Lifecycle', body: '<p>ChapterMarker000</p>' }));
  let manifest = '',
    spine = '';
  for (let index = 1; index < 40; index++) {
    manifest += `<item id="c${index}" href="c${index}.xhtml" media-type="application/xhtml+xml"/>`;
    spine += `<itemref idref="c${index}"/>`;
    files[`OPS/c${index}.xhtml`] = strToU8(
      `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter ${index}</title></head><body><p>ChapterMarker${String(index).padStart(3, '0')}</p></body></html>`,
    );
  }
  files['OPS/package.opf'] = strToU8(
    strFromU8(files['OPS/package.opf']!)
      .replace('</manifest>', `${manifest}</manifest>`)
      .replace('</spine>', `${spine}</spine>`),
  );
  await openFixture(page, zipSync(files));
  const result = await page.evaluate(async () => {
    const view = document.querySelector('#reader-test-host foliate-view') as FoliateView;
    const documents = [view.renderer.getContents()[0]!.doc];
    view.addEventListener('load', (event) => {
      documents.push((event as CustomEvent<{ doc: Document }>).detail.doc);
    });
    const countResizeCallbacks = () => {
      window.readerLifecycleProbe.resizeCalls = 0;
      window.dispatchEvent(new Event('resize'));
      return window.readerLifecycleProbe.resizeCalls;
    };
    const initialCallbacks = countResizeCallbacks();
    const hits = await window.readerHarness.search('ChapterMarker');
    for (const hit of hits.slice(1)) await window.readerHarness.goTo(hit.cfi);
    const whileOpen = countResizeCallbacks();
    const retiredOverlays = documents
      .slice(0, -1)
      .filter((doc) => doc.querySelector('[data-touch-selection-overlay]')).length;
    await window.readerHarness.goTo(hits[0]!.cfi);
    const afterReturn = countResizeCallbacks();
    const current = view.renderer.getContents()[0]!;
    // A repeated load delivery must replace the chapter binding, not duplicate it.
    view.dispatchEvent(new CustomEvent('load', { detail: current }));
    const afterRebind = countResizeCallbacks();
    const currentOverlays = current.doc.querySelectorAll('[data-touch-selection-overlay]').length;
    const noteStyles = current.doc.querySelectorAll('style[data-reader-note-markers]').length;
    const errors = window.readerHarness.state().errors;
    await window.readerHarness.close();
    return {
      visited: hits.length,
      initialCallbacks,
      whileOpen,
      afterReturn,
      afterRebind,
      afterClose: countResizeCallbacks(),
      retiredOverlays,
      currentOverlays,
      noteStyles,
      errors,
    };
  });
  expect(result).toEqual({
    visited: 40,
    initialCallbacks: 1,
    whileOpen: 1,
    afterReturn: 1,
    afterRebind: 1,
    afterClose: 0,
    retiredOverlays: 0,
    currentOverlays: 1,
    noteStyles: 1,
    errors: [],
  });
});

test('non-text footnotes and navigated text notes remain visible with their original CFIs', async ({
  page,
}) => {
  await startReaderHarness(page, { fontFamily: 'system-serif' });
  const input = await openFixture(
    page,
    makeEpub({
      title: 'Footnotes',
      body: `<p>Main text <a role="doc-noteref" href="#image-note">1</a>, <a role="doc-noteref" href="#mixed-note">2</a>, <a role="doc-noteref" href="#text-note">3</a>.</p>
        <div><h2>Notes</h2>
          <aside role="doc-footnote" id="image-note" hidden="hidden"><img src="cover.png" alt="diagram" width="70" height="90"/></aside>
          <aside role="doc-footnote" id="mixed-note"><p>Caption must not replace the diagram.</p><svg xmlns="http://www.w3.org/2000/svg" width="80" height="60"><rect width="80" height="60" fill="green"/></svg></aside>
          <aside role="doc-footnote" id="text-note" hidden="hidden"><p>TextNoteLookup</p></aside>
        </div>`,
    }),
  );
  const frame = page.frames().find((frame) => frame.url().startsWith('blob:'))!;
  await expect(frame.locator('#mixed-note')).toBeVisible();
  await expect(frame.locator('#mixed-note svg')).toBeVisible();
  await expect(frame.locator('#text-note')).toBeHidden();
  await frame.locator('a[href="#image-note"]').click();
  await expect(frame.locator('#image-note')).toBeVisible();
  await expect(frame.getByAltText('diagram')).toBeInViewport();
  const hit = await page.evaluate(
    async () => (await window.readerHarness.search('TextNoteLookup'))[0]!,
  );
  const before = await page.evaluate((cfi) => window.readerHarness.capture(cfi), hit.cfi);
  expect(before.text).toBe('TextNoteLookup');
  expect(before.visible).toBe(false);
  await page.evaluate(async (hit) => {
    await window.readerHarness.annotations([
      { id: 'note-location', cfi: hit.cfi, kind: 'highlight', color: '#ffe082' },
    ]);
    await window.readerHarness.goTo(hit.cfi);
  }, hit);
  const after = await page.evaluate((cfi) => window.readerHarness.capture(cfi), hit.cfi);
  expect(after.visible).toBe(true);
  expect(after.text).toBe(before.text);
  expect(
    await page.evaluate(() => window.readerHarness.overlays().map((item) => item.id)),
  ).toContain('note-location');
  // Restore from the saved CFI into a newly created chapter, before initial pagination.
  await page.evaluate(
    ({ input, hit }) =>
      window.readerHarness.open({
        ...input,
        locator: { cfi: hit.cfi, chapterHref: hit.chapterHref, sectionIndex: 0, progress: 0.8 },
      }),
    { input, hit },
  );
  const restored = await page.evaluate((cfi) => window.readerHarness.capture(cfi), hit.cfi);
  expect(restored.visible).toBe(true);
  expect(restored.text).toBe(before.text);
  expect(await page.evaluate(() => window.readerHarness.state().errors)).toEqual([]);
  await page.evaluate(() => window.readerHarness.close());
});

test('cross-chapter hidden notes are revealed before search and annotation navigation paginate', async ({
  page,
}) => {
  await startReaderHarness(page, { fontFamily: 'system-serif' });
  const files = unzipSync(
    makeEpub({
      title: 'Cross-chapter note',
      body: '<p>Main chapter <a role="doc-noteref" href="notes.xhtml#note">1</a></p>',
    }),
  );
  files['OPS/package.opf'] = strToU8(
    strFromU8(files['OPS/package.opf']!)
      .replace(
        '</manifest>',
        '<item id="notes" href="notes.xhtml" media-type="application/xhtml+xml"/></manifest>',
      )
      .replace('</spine>', '<itemref idref="notes"/></spine>'),
  );
  files['OPS/notes.xhtml'] = strToU8(
    '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Notes</title></head><body><div role="doc-endnotes" style="display:none"><h1>Notes</h1><aside role="doc-footnote" id="note"><p>CrossChapterNoteTarget</p></aside></div></body></html>',
  );
  await openFixture(page, zipSync(files));
  const result = await page.evaluate(async () => {
    const hit = (await window.readerHarness.search('CrossChapterNoteTarget'))[0]!;
    const quote = await window.readerHarness.quote(hit.cfi);
    await window.readerHarness.goTo(hit.cfi);
    const first = window.readerHarness.capture(hit.cfi);
    await window.readerHarness.previous();
    await window.readerHarness.goTo(hit.cfi);
    const again = window.readerHarness.capture(hit.cfi);
    return { first, again, quote, errors: window.readerHarness.state().errors };
  });
  expect(result.first.visible).toBe(true);
  expect(result.again.visible).toBe(true);
  expect(result.first.text).toBe('CrossChapterNoteTarget');
  expect(result.again.text).toBe(result.quote?.exact);
  expect(result.errors).toEqual([]);
  await page.evaluate(() => window.readerHarness.close());
});
