import { collapse, compare } from '../../../../../../vendor/foliate-js/epubcfi.js';
import { Overlayer } from '../../../../../../vendor/foliate-js/overlayer.js';
import type { ReaderTtsChapter, ReaderTtsChapterInfo } from '../types';
import { splitTtsText } from '../../tts/text';
import { abortable } from './async';
import { isNoteReference } from './footnotes';
import { archiveHref, ttsDocumentContext } from './ttsDocument';
import { ttsNoteBodies, ttsTextIndex } from './ttsText';
import type { FoliateBook, FoliateView, OverlayDraw } from './vendorTypes';

type NoteTargets = Map<number, Map<string, (doc: Document) => Range | Element | number>>;
const overlayKey = 'cubereader:tts-sentence';
const draw: OverlayDraw = (rects, options) => {
  const result = Overlayer.highlight(rects, options);
  result.setAttribute('data-reader-tts-highlight', '');
  return result;
};

/** Session-scoped chapter extraction and an overlay independent from reading/annotation state. */
export class FoliateTts {
  private chapters: ReaderTtsChapterInfo[] | null = null;
  private highlight: ReturnType<FoliateView['resolveNavigation']> | null = null;
  constructor(
    private readonly view: FoliateView,
    private readonly book: FoliateBook,
    private readonly signal: AbortSignal,
    private readonly noteTargets: NoteTargets,
  ) {
    view.addEventListener(
      'create-overlay',
      () => {
        queueMicrotask(() => {
          if (!signal.aborted) this.refreshHighlight();
        });
      },
      { signal },
    );
    signal.addEventListener('abort', () => this.destroy(), { once: true });
  }
  getChapters() {
    this.signal.throwIfAborted();
    if (!this.chapters) {
      const labels = new Map<string, string>();
      const visit = (items: FoliateBook['toc']) => {
        for (const item of items ?? []) {
          const path = archiveHref(item.href, '');
          if (path && !labels.has(path) && item.label.trim()) labels.set(path, item.label.trim());
          visit(item.subitems);
        }
      };
      visit(this.book.toc);
      this.chapters = this.book.sections.flatMap((section, index) =>
        section.linear === 'no' || section.id === this.book.resources?.navPath
          ? []
          : [
              {
                index,
                href: section.id,
                title:
                  labels.get(archiveHref(section.id, '') ?? section.id) ?? `第 ${index + 1} 章`,
              },
            ],
      );
    }
    return this.chapters.map((chapter) => ({ ...chapter }));
  }
  async readChapter(index: number, requestSignal?: AbortSignal): Promise<ReaderTtsChapter> {
    const signal = requestSignal ? AbortSignal.any([this.signal, requestSignal]) : this.signal;
    signal.throwIfAborted();
    const info = this.getChapters().find((chapter) => chapter.index === index);
    const section = this.book.sections[index];
    if (!info || !section) throw new Error('朗读章节不存在');
    const doc = await abortable(section.createDocument(), signal);
    signal.throwIfAborted();
    if (!doc.body) return { ...info, sentences: [], textLength: 0 };
    const context = await ttsDocumentContext(doc, section.id, this.book, signal, {
      width: this.view.clientWidth || window.innerWidth,
      height: this.view.clientHeight || window.innerHeight,
    });
    try {
      signal.throwIfAborted();
      const reference = (element: Element) =>
        element.localName === 'a' && isNoteReference(context.element(element) ?? element);
      for (const link of doc.querySelectorAll('a[href]')) {
        if (!reference(link)) continue;
        try {
          const url = new URL(
            link.getAttribute('href')!,
            new URL(section.id, 'https://epub.invalid/'),
          );
          if (url.origin !== 'https://epub.invalid' || !url.hash) continue;
          const href = decodeURI(url.pathname.slice(1)) + url.hash;
          const target = this.view.resolveNavigation(href);
          if (!target?.anchor) continue;
          const targets = this.noteTargets.get(target.index) ?? new Map();
          targets.set(href, target.anchor);
          this.noteTargets.set(target.index, targets);
        } catch {
          /* Malformed note links do not make prose unreadable. */
        }
      }
      const targets: Element[] = [];
      for (const anchor of this.noteTargets.get(index)?.values() ?? []) {
        try {
          const target = anchor(doc);
          if (target && typeof target === 'object' && 'nodeType' in target && target.nodeType === 1)
            targets.push(target as Element);
        } catch {
          /* An unresolved footnote remains governed by its semantic markup. */
        }
      }
      const mapped = ttsTextIndex(doc, {
        hidden: context.hidden,
        noteReference: reference,
        noteBodies: ttsNoteBodies(doc, targets),
      });
      const sentences = splitTtsText(mapped.text).map((segment, sentenceIndex) => {
        signal.throwIfAborted();
        const cfi = this.view.getCFI(index, mapped.range(segment.start, segment.end));
        return {
          ...segment,
          index: sentenceIndex,
          cfi,
          startCfi: collapse(cfi),
          endCfi: collapse(cfi, true),
        };
      });
      signal.throwIfAborted();
      return { ...info, sentences, textLength: sentences.at(-1)?.end ?? 0 };
    } finally {
      context.dispose();
    }
  }
  findSentence(chapter: ReaderTtsChapter, cfi: string) {
    if (this.signal.aborted || !chapter.sentences.length || !cfi.startsWith('epubcfi(')) return -1;
    try {
      if (this.view.resolveNavigation(cfi)?.index !== chapter.index) return -1;
      const point = collapse(cfi);
      let from = 0,
        to = chapter.sentences.length;
      while (from < to) {
        const middle = Math.floor((from + to) / 2);
        if (compare(chapter.sentences[middle]!.endCfi, point) <= 0) from = middle + 1;
        else to = middle;
      }
      return Math.min(from, chapter.sentences.length - 1);
    } catch {
      return -1;
    }
  }
  setHighlight(cfi: string | null) {
    if (this.signal.aborted) return;
    this.highlight = cfi?.startsWith('epubcfi(') ? this.view.resolveNavigation(cfi) : null;
    this.refreshHighlight();
  }
  refreshHighlight() {
    if (this.signal.aborted) return;
    for (const { doc, index, overlayer } of this.view.renderer.getContents()) {
      if (!overlayer) continue;
      overlayer.remove(overlayKey);
      if (this.highlight?.index !== index) continue;
      const range = this.highlight.anchor?.(doc);
      if (
        !range ||
        typeof range === 'number' ||
        !('startContainer' in range) ||
        range.collapsed ||
        !doc.body.contains(range.commonAncestorContainer)
      )
        continue;
      overlayer.add(overlayKey, range, draw, {
        color: '#83bfff',
        writingMode: doc.defaultView?.getComputedStyle(doc.body).writingMode ?? 'horizontal-tb',
      });
    }
  }
  destroy() {
    this.highlight = null;
    this.chapters = null;
    for (const { overlayer } of this.view.renderer?.getContents() ?? [])
      overlayer?.remove(overlayKey);
  }
}
