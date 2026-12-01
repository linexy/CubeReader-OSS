import { describe, expect, it, vi } from 'vitest';
import { FoliateTts } from '../../apps/web/src/reader/engine/foliate/tts';
import { archiveHref } from '../../apps/web/src/reader/engine/foliate/ttsDocument';
import type {
  FoliateBook,
  FoliateView,
} from '../../apps/web/src/reader/engine/foliate/vendorTypes';
import type { ReaderTtsChapter } from '../../apps/web/src/reader/engine/types';

function harness() {
  const abort = new AbortController();
  const book = {
    sections: [
      { id: 'OPS/nav.xhtml', linear: 'yes', createDocument: vi.fn() },
      { id: 'OPS/first.xhtml', linear: 'yes', createDocument: vi.fn() },
      { id: 'OPS/notes.xhtml', linear: 'no', createDocument: vi.fn() },
      { id: 'OPS/last.xhtml', createDocument: vi.fn() },
    ],
    toc: [
      {
        label: '开始',
        href: 'OPS/first.xhtml#heading',
        subitems: [{ label: '结尾', href: 'OPS/last.xhtml' }],
      },
    ],
    resources: { navPath: 'OPS/nav.xhtml' },
  } as unknown as FoliateBook;
  const overlay = { add: vi.fn(), remove: vi.fn() };
  const range = { startContainer: {}, commonAncestorContainer: {}, collapsed: false };
  const doc = { body: { contains: () => true } };
  let contents = [{ index: 1, doc, overlayer: overlay }];
  const view = Object.assign(new EventTarget(), {
    renderer: { getContents: () => contents, goTo: vi.fn() },
    resolveNavigation: vi.fn((cfi: string) => ({
      index: cfi.includes('/6/8!') ? 3 : 1,
      anchor: () => range,
    })),
    getCFI: vi.fn(),
  }) as unknown as FoliateView;
  const tts = new FoliateTts(view, book, abort.signal, new Map());
  return {
    tts,
    book,
    view,
    abort,
    overlay,
    remount: () => {
      contents = [{ index: 3, doc, overlayer: overlay }];
    },
  };
}
const sentence = (start: number, end: number, index: number) => ({
  index,
  text: '句子',
  start,
  end,
  cfi: `epubcfi(/6/4!/4/2/1:${start})`,
  startCfi: `epubcfi(/6/4!/4/2/1:${start})`,
  endCfi: `epubcfi(/6/4!/4/2/1:${end})`,
});

describe('Foliate TTS session boundaries', () => {
  it('uses the original linear spine indices and actual nested TOC labels', () => {
    const { tts, abort } = harness();
    expect(tts.getChapters()).toEqual([
      { index: 1, href: 'OPS/first.xhtml', title: '开始' },
      { index: 3, href: 'OPS/last.xhtml', title: '结尾' },
    ]);
    abort.abort();
  });
  it.each(['request', 'session'] as const)(
    'cancels a pending chapter read on %s abort and ignores its late document',
    async (kind) => {
      const { tts, abort, book, view } = harness();
      let release!: (doc: Document) => void;
      vi.mocked(book.sections[1]!.createDocument).mockReturnValue(
        new Promise((resolve) => {
          release = resolve;
        }),
      );
      const request = new AbortController();
      const reading = tts.readChapter(1, request.signal);
      (kind === 'request' ? request : abort).abort();
      await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
      const late = new Proxy(
        {},
        {
          get() {
            throw new Error('A retired read accessed its document');
          },
        },
      ) as Document;
      release(late);
      await Promise.resolve();
      expect(view.getCFI).not.toHaveBeenCalled();
      abort.abort();
    },
  );
  it('finds the current or next sentence from a range CFI, including gaps and chapter boundaries', () => {
    const { tts, abort } = harness();
    const chapter: ReaderTtsChapter = {
      index: 1,
      href: 'OPS/first.xhtml',
      title: '开始',
      textLength: 50,
      sentences: [sentence(0, 10, 0), sentence(12, 30, 1), sentence(31, 50, 2)],
    };
    expect(tts.findSentence(chapter, 'epubcfi(/6/4!/4/2/1:4)')).toBe(0);
    expect(tts.findSentence(chapter, 'epubcfi(/6/4!/4/2/1:10)')).toBe(1);
    expect(tts.findSentence(chapter, 'epubcfi(/6/4!/4/2,/1:20,/1:28)')).toBe(1);
    expect(tts.findSentence(chapter, 'epubcfi(/6/4!/4/2/1:80)')).toBe(2);
    expect(tts.findSentence(chapter, 'epubcfi(/6/8!/4/2/1:4)')).toBe(-1);
    expect(tts.findSentence({ ...chapter, sentences: [] }, 'epubcfi(/6/4!/4/2/1:0)')).toBe(-1);
    abort.abort();
  });
  it('replays only its own overlay across remounts and cancels queued painting on destruction without navigating', async () => {
    const { tts, view, abort, overlay, remount } = harness();
    tts.setHighlight('epubcfi(/6/4!/4/2/1:0)');
    expect(overlay.add).toHaveBeenCalledTimes(1);
    tts.refreshHighlight();
    expect(overlay.add).toHaveBeenCalledTimes(2);
    remount();
    view.dispatchEvent(new Event('create-overlay'));
    await Promise.resolve();
    expect(overlay.add).toHaveBeenCalledTimes(2);
    tts.setHighlight('epubcfi(/6/8!/4/2/1:0)');
    expect(overlay.add).toHaveBeenCalledTimes(3);
    view.dispatchEvent(new Event('create-overlay'));
    abort.abort();
    await Promise.resolve();
    tts.setHighlight(null);
    expect(overlay.add).toHaveBeenCalledTimes(3);
    expect(overlay.remove.mock.calls.every(([key]) => key === 'cubereader:tts-sentence')).toBe(
      true,
    );
    expect(view.renderer.goTo).not.toHaveBeenCalled();
  });
  it('resolves local CSS only inside the EPUB archive', () => {
    expect(archiveHref('../styles/main.css', 'OPS/text/chapter.xhtml')).toBe('OPS/styles/main.css');
    expect(archiveHref('https://example.com/style.css', 'OPS/chapter.xhtml')).toBeNull();
    expect(archiveHref('file:///etc/passwd', 'OPS/chapter.xhtml')).toBeNull();
    expect(archiveHref('//example.com/style.css', 'OPS/chapter.xhtml')).toBeNull();
  });
});
