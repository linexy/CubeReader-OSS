import { viewportRangeRect } from './foliate/viewportRect';
import {
  hideNoteBodies,
  installNoteMarkers,
  isNoteReference,
  noteBody,
  noteText,
  revealNoteTarget,
} from './foliate/footnotes';
import { makeBook } from '../../../../../vendor/foliate-js/view.js';
import { Overlayer } from '../../../../../vendor/foliate-js/overlayer.js';
import type { ReaderPreferences } from '@cubereader/shared';
import type { ReaderEngine } from './ReaderEngine';
import type { FoliateBook, FoliateView } from './foliate/vendorTypes';
import { installSecurity, TRANSFORM_VERSION } from './foliate/security';
import { textIndex } from './foliate/text';
import { touchSelection } from './foliate/touchSelection';
import { SessionFonts, systemFont, type PreparedFont } from './foliate/fonts';
import { applyTypography } from './foliate/typography';
import { abortable } from './foliate/async';
import { AnnotationOverlays } from './foliate/annotations';
import { plainTextNotes, PlainTextNoteMarkers } from './foliate/plainTextNotes';
import { FoliateTts } from './foliate/tts';
import { resolveAnchors } from './foliate/anchors';
import { ENGINE_VERSION } from './versions';
import { bundledFontFor } from '../fonts/catalog';
import { restorePreferences } from '../preferences';
import { hashBookBlob } from '../../offline/files';
import { isAppUpdatePreparing, setPendingWork } from '../../pwa/pendingWork';
import {
  userIntent,
  type ReaderBookSource,
  type ReaderEventMap,
  type ReaderLocator,
  type ReaderPageProgress,
  type ReaderNavigationIntent,
  type ReaderOpenOptions,
  type ReaderRelocationCause,
  type ReaderSearchBatch,
  type ReaderSearchRequest,
  type ReaderSession,
  type ReaderTocItem,
  type ReaderUserIntent,
  type ReaderAnnotation,
  type ReaderTypographyState,
  type ReaderAnchorInput,
  type ReaderTtsChapter,
} from './types';
export { ENGINE_VERSION } from './versions';
const cancelled = () => new DOMException('阅读已取消', 'AbortError');

export class FoliateReaderEngine implements ReaderEngine {
  private searchCfi: string | null = null;
  private view = document.createElement('foliate-view') as FoliateView;
  private book: FoliateBook | null = null;
  private session: ReaderSession | null = null;
  private state: 'created' | 'opening' | 'ready' | 'closed' = 'created';
  private abort = new AbortController();
  private cleanups = new AbortController();
  private listeners = new EventTarget();
  private locator: ReaderLocator | null = null;
  private pageProgress: ReaderPageProgress | null = null;
  private semanticLocator: ReaderLocator | null = null;
  private toc: ReaderTocItem[] = [];
  private work: Promise<unknown> = Promise.resolve();
  private disposal: Promise<void> | null = null;
  private busy = false;
  private tocHref: string | null = null;
  private scrollIntent: ReaderUserIntent | null = null;
  private scrollTimer: ReturnType<typeof setTimeout> | undefined;
  private searchGeneration = 0;
  private footnoteGeneration = 0;
  private noteTargets = new Map<number, Map<string, (doc: Document) => Range | Element | number>>();
  private observer: ResizeObserver | null = null;
  private resizeTimer: ReturnType<typeof setTimeout> | undefined;
  private preferences = restorePreferences(null);
  private preferenceAbort: AbortController | null = null;
  private fonts = new SessionFonts();
  private font: PreparedFont = systemFont();
  private typography: ReaderTypographyState | null = null;
  private publishedTypography: ReaderTypographyState | null = null;
  private overlays: AnnotationOverlays | null = null;
  private plainNoteMarkers: PlainTextNoteMarkers | null = null;
  private tts: FoliateTts | null = null;
  private touchSelections = new WeakMap<Document, ReturnType<typeof touchSelection>>();
  private documents = new Map<Document, AbortController>();
  async mount(container: HTMLElement) {
    this.check();
    this.view.style.cssText = 'display:block;width:100%;height:100%;';
    container.append(this.view);
    this.observer = new ResizeObserver(() => {
      this.setScrollIntent(null);
      clearTimeout(this.resizeTimer);
      if (this.state !== 'ready') return;
      this.resizeTimer = setTimeout(() => {
        if (this.state !== 'ready') return;
        void this.enqueue(
          async () => {
            const old = this.semanticLocator;
            applyTypography(this.view, this.preferences, this.font);
            await this.settle();
            if (old) await this.restoreLayoutPosition(old);
          },
          { source: 'layout' },
        ).catch((error) => this.report(error));
      }, 100);
    });
    this.observer.observe(container);
  }
  private check() {
    if (this.abort.signal.aborted || this.state === 'closed') throw cancelled();
  }
  private setScrollIntent(intent: ReaderUserIntent | null) {
    this.scrollIntent = intent;
    if (this.session) setPendingWork(`reader-scroll:${this.session.sessionId}`, intent !== null);
  }
  private emit<K extends keyof ReaderEventMap>(type: K, payload: ReaderEventMap[K]) {
    if (type === 'dismissOverlays') this.footnoteGeneration++;
    if (!this.abort.signal.aborted && this.state !== 'closed')
      this.listeners.dispatchEvent(new CustomEvent(type, { detail: payload }));
  }
  on<K extends keyof ReaderEventMap>(event: K, handler: (payload: ReaderEventMap[K]) => void) {
    const listener = (e: Event) => handler((e as CustomEvent<ReaderEventMap[K]>).detail);
    this.listeners.addEventListener(event, listener);
    return () => this.listeners.removeEventListener(event, listener);
  }
  open(source: ReaderBookSource, options: ReaderOpenOptions): Promise<void> {
    if (this.state !== 'created' || source.bookId !== options.session.bookId)
      return Promise.reject(new Error('无效的阅读会话'));
    this.state = 'opening';
    this.session = options.session;
    options.signal.addEventListener(
      'abort',
      () => {
        void this.close();
      },
      { once: true, signal: this.cleanups.signal },
    );
    if (options.signal.aborted) this.abort.abort();
    const task = this.openInternal(source, options);
    this.work = task.catch(() => {});
    return task;
  }
  private async openInternal(source: ReaderBookSource, options: ReaderOpenOptions) {
    this.check();
    let blob: Blob;
    if (source.kind === 'local') blob = source.blob;
    else {
      const url = new URL(source.url, location.href);
      if (url.origin !== location.origin) throw new Error('书籍必须来自当前书库');
      let response: Response;
      try {
        response = await fetch(url, { credentials: 'same-origin', signal: this.abort.signal });
      } catch (error) {
        this.check();
        throw new Error('此书尚未下载到设备，暂时无法连接服务器。请联网后打开或下载。', {
          cause: error,
        });
      }
      if (response.status !== 200)
        throw new Error(
          response.status === 401
            ? '请先登录书库，再打开未下载的书籍'
            : '无法下载完整 EPUB，请连接服务器后重试',
        );
      try {
        blob = await response.blob();
      } catch (error) {
        this.check();
        throw new Error('EPUB 下载中断，请连接服务器后重新打开。阅读记录已保留。', {
          cause: error,
        });
      }
    }
    this.check();
    const hash = await hashBookBlob(blob, this.abort.signal);
    this.check();
    if (hash !== source.sha256) throw new Error('EPUB 校验失败，请重新下载。阅读记录已保留。');
    this.book = await makeBook(
      new File([blob], `${source.bookId}.epub`, { type: 'application/epub+zip' }),
    );
    this.check();
    if (this.book.rendition?.layout === 'pre-paginated')
      throw new Error('当前阅读器暂不支持固定版式 EPUB');
    installSecurity(this.book, this.cleanups.signal);
    const map = (items: FoliateBook['toc'], prefix = ''): ReaderTocItem[] =>
      (items ?? []).map((item, i) => ({
        id: `${prefix}${i}`,
        label: item.label,
        href: item.href,
        children: map(item.subitems, `${prefix}${i}.`),
      }));
    this.toc = map(this.book.toc);
    this.view.addEventListener(
      'relocate',
      (event) => {
        if (this.abort.signal.aborted) return;
        const data = (
          event as CustomEvent<{
            cfi: string;
            fraction: number;
            tocItem?: { href: string } | null;
            range?: Range;
            section?: { current: number };
            location?: { current: number; next: number; total: number };
          }>
        ).detail;
        if (!data.cfi || !Number.isFinite(data.fraction)) return;
        // Focus and touch snapping can report the same page while a note is loading.
        if (data.cfi !== this.locator?.cfi) this.footnoteGeneration++;
        const index = data.section?.current ?? null;
        let tocItem = data.tocItem;
        if (index !== null && data.range) {
          // A viewport can contain several headings. Mark its reading start, not the last one.
          const start = data.range.cloneRange();
          start.collapse(true);
          tocItem = this.view.getProgressOf(index, start).tocItem;
        }
        this.tocHref = tocItem?.href ?? null;
        this.locator = {
          cfi: data.cfi,
          progress: Math.max(0, Math.min(1, data.fraction)),
          sectionIndex: index,
          chapterHref: index === null ? null : (this.book?.sections[index]?.id ?? null),
        };
        this.pageProgress = this.estimatePageProgress(index, data.location);
        if (!this.busy)
          this.publish({ source: this.state === 'opening' ? 'initialization' : 'layout' });
        if (this.scrollIntent && !this.busy) {
          clearTimeout(this.scrollTimer);
          this.scrollTimer = setTimeout(() => {
            const intent = this.scrollIntent;
            this.setScrollIntent(null);
            if (intent && this.state === 'ready' && !this.busy) this.publish(intent);
          }, 240);
        }
      },
      { signal: this.cleanups.signal },
    );
    this.view.addEventListener(
      'load',
      (event) => {
        if (this.abort.signal.aborted) return;
        const { doc, index } = (event as CustomEvent<{ doc: Document; index: number }>).detail;
        this.bindDocument(doc, index);
      },
      { signal: this.cleanups.signal },
    );
    this.view.addEventListener(
      'unload',
      (event) => this.unbindDocument((event as CustomEvent<{ doc: Document }>).detail.doc),
      { signal: this.cleanups.signal },
    );
    for (const name of ['link', 'external-link'])
      this.view.addEventListener(
        name,
        (event) => {
          event.preventDefault();
          if (this.state !== 'ready' || !this.session) return;
          const detail = (event as CustomEvent<{ href?: string; href_?: string; a: Element }>)
            .detail;
          const href = detail.href ?? detail.href_ ?? '';
          if (name === 'external-link') {
            if (/^https?:\/\//i.test(href))
              this.emit('linkActivated', { session: this.session, href, external: true });
          } else {
            const generation = ++this.footnoteGeneration;
            void this.openInternalLink(href, detail.a, generation).catch((error) =>
              this.report(error),
            );
          }
        },
        { signal: this.cleanups.signal },
      );
    await this.view.open(this.book);
    this.check();
    this.plainNoteMarkers = new PlainTextNoteMarkers(
      this.view,
      this.abort.signal,
      (text, range) => {
        const viewportRect = viewportRangeRect(range, this.view);
        if (viewportRect && this.session && this.state === 'ready') {
          this.clearSelection();
          this.emit('footnoteActivated', { session: this.session, text, viewportRect });
        }
      },
    );
    this.tts = new FoliateTts(this.view, this.book, this.abort.signal, this.noteTargets);
    this.overlays = new AnnotationOverlays(
      this.view,
      this.abort.signal,
      (annotationId, viewportRect) => {
        if (this.session && this.state === 'ready')
          this.emit('annotationActivated', { session: this.session, annotationId, viewportRect });
      },
      (_id, error) => this.report(error),
    );
    await this.preparePreferences(restorePreferences(options.preferences), this.abort.signal);
    this.check();
    let status: 'restored' | 'default' | 'fallback' = 'default';
    if (options.initialLocator) {
      try {
        await this.navigateTo(options.initialLocator.cfi, true);
        status = 'restored';
      } catch (error) {
        this.check();
        status = 'fallback';
        if (options.initialLocator.chapterHref) {
          try {
            await this.navigateTo(options.initialLocator.chapterHref);
          } catch {
            this.check();
            await this.view.init({ showTextStart: true });
          }
        } else await this.view.init({ showTextStart: true });
        void error;
      }
    } else await this.view.init({ showTextStart: true });
    await this.settle();
    this.check();
    if (!this.locator) throw new Error('无法定位书籍正文');
    this.semanticLocator = this.locator;
    this.state = 'ready';
    this.publishTypography();
    this.emit('ready', {
      session: options.session,
      toc: this.toc,
      locator: this.locator,
      tocHref: this.tocHref,
      pageProgress: this.pageProgress,
      atEnd: this.isAtBookEnd(),
      initialLocationStatus: status,
      engineVersion: ENGINE_VERSION,
      transformVersion: TRANSFORM_VERSION,
    });
  }
  private isAtBookEnd() {
    if (!this.locator || !this.book) return false;
    const renderer = this.view.renderer;
    if (!renderer.scrolled) return renderer.atEnd === true;
    const last = this.book.sections.reduce(
      (last, section, index) => (section.linear === 'no' ? last : index),
      -1,
    );
    return (
      this.locator.sectionIndex === last &&
      renderer.viewSize !== undefined &&
      renderer.end !== undefined &&
      renderer.viewSize - renderer.end <= 2
    );
  }
  private requestBookEnd() {
    if (this.state === 'ready' && this.session && this.locator && !isAppUpdatePreparing())
      this.emit('endRequested', { session: this.session, locator: this.locator });
  }
  private estimatePageProgress(
    index: number | null,
    location: { current: number; next: number; total: number } | undefined,
  ): ReaderPageProgress | null {
    const renderer = this.view.renderer;
    const section = index === null ? null : this.book?.sections[index];
    const sectionPages = (renderer.pages ?? 0) - 2;
    if (
      !renderer.scrolled &&
      section &&
      section.size > 0 &&
      sectionPages > 0 &&
      Number.isFinite(renderer.page)
    ) {
      const sizeBefore =
        this.book?.sections
          .slice(0, index ?? 0)
          .reduce(
            (sum, item) => sum + (item.linear !== 'no' && item.size > 0 ? item.size : 0),
            0,
          ) ?? 0;
      const sizeTotal =
        this.book?.sections.reduce(
          (sum, item) => sum + (item.linear !== 'no' && item.size > 0 ? item.size : 0),
          0,
        ) ?? section.size;
      const sizePerPage = section.size / sectionPages;
      const currentInSection = Math.min(sectionPages, Math.max(1, renderer.page ?? 1));
      const total = Math.max(1, Math.ceil(sizeTotal / sizePerPage));
      return {
        current: Math.min(total, Math.round(sizeBefore / sizePerPage) + currentInSection),
        total,
      };
    }
    return location && Number.isFinite(location.total) && location.total > 0
      ? {
          current: Math.min(location.total, Math.max(1, location.current + 1, location.next)),
          total: location.total,
        }
      : null;
  }
  private report(error: unknown) {
    if (error instanceof DOMException && error.name === 'AbortError') return;
    if (this.session)
      this.emit('error', {
        session: this.session,
        code: 'READER_OPERATION',
        recoverable: true,
        error,
      });
  }
  private async openInternalLink(href: string, link: Element, generation: number) {
    if (isNoteReference(link) && this.book && this.session) {
      const target = this.view.resolveNavigation(href);
      const section = target && this.book.sections[target.index];
      if (section && target?.anchor) {
        const doc =
          this.view.renderer.getContents().find((item) => item.index === target.index)?.doc ??
          (await section.createDocument());
        if (generation !== this.footnoteGeneration || this.abort.signal.aborted) return;
        const anchor = target.anchor(doc);
        // Some EPUB 2 notes put the fragment on an empty <a> inside the note paragraph.
        const element =
          anchor && typeof anchor === 'object' && 'nodeType' in anchor && anchor.nodeType === 1
            ? (anchor as Element)
            : null;
        const body = element && noteBody(element);
        const text = body && noteText(body);
        const range = link.ownerDocument.createRange();
        range.selectNode(link);
        const viewportRect = viewportRangeRect(range, this.view);
        if (text && viewportRect) {
          this.clearSelection();
          this.emit('footnoteActivated', { session: this.session, text, viewportRect });
          return;
        }
      }
    }
    if (generation === this.footnoteGeneration && !this.abort.signal.aborted)
      await this.goToHref(href, userIntent('internal-link'));
  }
  private unbindDocument(doc: Document) {
    this.documents.get(doc)?.abort();
    this.documents.delete(doc);
    this.touchSelections.delete(doc);
  }
  private bindDocument(doc: Document, index: number) {
    this.unbindDocument(doc);
    const cleanup = new AbortController();
    const { signal } = cleanup;
    this.documents.set(doc, cleanup);
    const section = this.book?.sections[index];
    if (section) {
      for (const link of doc.querySelectorAll('a[href]')) {
        if (!isNoteReference(link)) continue;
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
          // Malformed publisher links retain the existing navigation fallback.
        }
      }
    }
    const targetsFor = (document: Document, sectionIndex: number) => {
      const elements: Element[] = [];
      for (const anchor of this.noteTargets.get(sectionIndex)?.values() ?? []) {
        const target = anchor(document);
        if (target && typeof target === 'object' && 'nodeType' in target && target.nodeType === 1)
          elements.push(target as Element);
      }
      return elements;
    };
    installNoteMarkers(doc, [
      ...targetsFor(doc, index),
      ...plainTextNotes(doc).map((note) => note.body),
    ]);
    for (const content of this.view.renderer.getContents()) {
      if (content.doc !== doc) hideNoteBodies(content.doc, targetsFor(content.doc, content.index));
    }
    const publishSelection = (range: Range | null) => {
      if (!this.session || this.state !== 'ready') return;
      const quote = range && textIndex(doc).quote(range);
      const rect = range && viewportRangeRect(range, this.view);
      if (!range || !quote || !rect) {
        this.emit('selection', { session: this.session, selection: null });
        return;
      }
      this.setScrollIntent(null);
      this.emit('selection', {
        session: this.session,
        selection: {
          cfi: this.view.getCFI(index, range),
          chapterHref: this.book?.sections[index]?.id ?? null,
          text: range.toString(),
          ...quote,
          viewportRect: rect,
        },
      });
    };
    const touch = touchSelection(doc, signal, publishSelection);
    this.touchSelections.set(doc, touch);
    let press: {
      x: number;
      y: number;
      started: number;
      cancelled: boolean;
    } | null = null;
    const isMobile = () => window.matchMedia('(max-width: 767px)').matches;
    let gesture: {
      x: number;
      y: number;
      started: number;
      mode: 'pending' | 'swipe' | 'selection';
      atEnd: boolean;
    } | null = null;
    const guardTouch = (event: TouchEvent) => {
      if (!isMobile()) return;
      const point = event.touches[0] ?? event.changedTouches[0];
      if (event.type === 'touchstart' && point) {
        gesture = {
          x: point.clientX,
          y: point.clientY,
          started: performance.now(),
          mode: doc.getSelection()?.isCollapsed === false ? 'selection' : 'pending',
          atEnd: this.isAtBookEnd(),
        };
      }
      if (!gesture) return;
      if (
        doc.getSelection()?.isCollapsed === false ||
        (gesture.mode === 'pending' && performance.now() - gesture.started >= 350)
      )
        gesture.mode = 'selection';
      if (
        gesture.mode === 'pending' &&
        event.type === 'touchmove' &&
        point &&
        Math.hypot(point.clientX - gesture.x, point.clientY - gesture.y) > 8
      )
        gesture.mode = 'swipe';
      if (gesture.mode === 'selection') {
        // Stop foliate's scrollBy/snap listeners, not the browser's selection handles.
        event.stopImmediatePropagation();
        this.setScrollIntent(null);
      }
      if (event.type === 'touchend' && point && gesture.atEnd && gesture.mode === 'swipe') {
        const dx = gesture.x - point.clientX;
        const dy = gesture.y - point.clientY;
        if (
          this.view.renderer.scrolled ? dy > 48 && Math.abs(dx) < dy : dx > 48 && Math.abs(dy) < dx
        )
          this.requestBookEnd();
      }
      if (event.type === 'touchend' || event.type === 'touchcancel') gesture = null;
    };
    for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const)
      doc.addEventListener(type, guardTouch, {
        capture: true,
        passive: true,
        signal,
      });
    const mark = (event: Event) => {
      if (
        event.isTrusted &&
        !isAppUpdatePreparing() &&
        this.state === 'ready' &&
        !this.busy &&
        doc.getSelection()?.isCollapsed !== false
      ) {
        this.setScrollIntent(userIntent('scroll'));
        clearTimeout(this.scrollTimer);
        this.scrollTimer = setTimeout(() => {
          this.setScrollIntent(null);
        }, 800);
      }
    };
    // Desktop keeps native selection; coarse-pointer mobile uses its own ranges and handles.
    const coarseMobileMedia = window.matchMedia('(max-width: 767px) and (pointer: coarse)');
    let calloutStyle: HTMLStyleElement | null = null;
    const syncTouchGuard = () => {
      if (coarseMobileMedia.matches) {
        doc.documentElement.style.setProperty('touch-action', 'pan-x pan-y');
        doc.body?.style.setProperty('touch-action', 'pan-x pan-y');
        doc.documentElement.style.setProperty('-webkit-touch-callout', 'none');
        doc.body?.style.setProperty('-webkit-touch-callout', 'none');
        if (!calloutStyle) {
          calloutStyle = doc.createElement('style');
          calloutStyle.dataset.cubereaderCalloutGuard = '';
          calloutStyle.textContent =
            'html, body, body * { -webkit-touch-callout: none !important; }';
          doc.head.append(calloutStyle);
        }
      } else {
        doc.documentElement.style.removeProperty('touch-action');
        doc.body?.style.removeProperty('touch-action');
        doc.documentElement.style.removeProperty('-webkit-touch-callout');
        doc.body?.style.removeProperty('-webkit-touch-callout');
        calloutStyle?.remove();
        calloutStyle = null;
      }
    };
    syncTouchGuard();
    coarseMobileMedia.addEventListener('change', syncTouchGuard, { signal });
    signal.addEventListener('abort', () => calloutStyle?.remove(), { once: true });
    doc.addEventListener(
      'contextmenu',
      (event) => {
        if (coarseMobileMedia.matches) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      },
      { capture: true, signal },
    );
    doc.addEventListener('wheel', mark, { passive: true, signal });
    doc.addEventListener('touchmove', mark, { passive: true, signal });
    doc.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Escape' && this.session && this.state === 'ready') {
          event.preventDefault();
          this.clearSelection();
          this.emit('dismissOverlays', { session: this.session });
          return;
        }
        if (
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          doc.getSelection()?.isCollapsed === false ||
          (event.target as Element)?.closest('input,textarea,select,[contenteditable]')
        )
          return;
        if (['ArrowRight', 'PageDown', 'ArrowLeft', 'PageUp'].includes(event.key)) {
          event.preventDefault();
          void (
            ['ArrowRight', 'PageDown'].includes(event.key)
              ? this.next(userIntent('next'))
              : this.previous(userIntent('previous'))
          ).catch((error) => this.report(error));
        }
      },
      { signal },
    );
    doc.addEventListener(
      'pointerdown',
      (event) => {
        // Foliate otherwise starts its automatic cross-page selection navigation.
        if (isMobile()) event.stopImmediatePropagation();
        press = {
          x: event.clientX,
          y: event.clientY,
          started: performance.now(),
          cancelled:
            !event.isPrimary || event.button !== 0 || doc.getSelection()?.isCollapsed === false,
        };
        if (this.session && this.state === 'ready')
          this.emit('dismissOverlays', { session: this.session });
      },
      { capture: true, signal },
    );
    doc.addEventListener(
      'pointermove',
      (event) => {
        if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 8)
          press.cancelled = true;
      },
      { passive: true, signal },
    );
    doc.addEventListener('pointercancel', () => (press = null), {
      signal,
    });
    const openImage = (target: Element | null) => {
      if (!this.session || this.state !== 'ready' || this.busy || isAppUpdatePreparing())
        return false;
      const picture = target?.closest('img,svg');
      if (!picture || picture.closest('[data-touch-selection-overlay]')) return false;
      const link = picture.closest('a');
      if (link && isNoteReference(link)) return false;
      let src: string;
      if (picture.localName === 'img') {
        const img = picture as HTMLImageElement;
        src = img.currentSrc || img.src;
      } else {
        const image = picture.querySelector('image');
        src =
          image?.getAttribute('href') ||
          image?.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ||
          `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(picture))}`;
      }
      if (!src) return false;
      this.clearSelection();
      this.emit('imageActivated', {
        session: this.session,
        image: {
          src,
          alt:
            picture.getAttribute('alt') ||
            picture.getAttribute('aria-label') ||
            picture.querySelector('title')?.textContent ||
            '书中图片',
        },
      });
      return true;
    };
    // Capture before Foliate follows image links or the reader handles page-edge taps.
    doc.addEventListener(
      'click',
      (event) => {
        if (
          !press ||
          press.cancelled ||
          performance.now() - press.started > 500 ||
          event.detail !== 1 ||
          doc.getSelection()?.isCollapsed === false ||
          touch.active
        )
          return;
        if (openImage(event.target as Element)) {
          press = null;
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      },
      { capture: true, signal },
    );
    for (const picture of doc.querySelectorAll('img,svg')) {
      if (picture.closest('a,button,[contenteditable]') || picture.parentElement?.closest('svg'))
        continue;
      picture.setAttribute('tabindex', '0');
      picture.setAttribute('aria-haspopup', 'dialog');
      (picture as HTMLElement | SVGElement).style.cursor = 'zoom-in';
    }
    doc.addEventListener(
      'keydown',
      (event) => {
        if ((event.key === 'Enter' || event.key === ' ') && openImage(event.target as Element)) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      },
      { capture: true, signal },
    );
    doc.addEventListener(
      'click',
      (event) => {
        const start = press;
        press = null;
        if (
          !start ||
          start.cancelled ||
          performance.now() - start.started > 500 ||
          event.detail !== 1 ||
          !this.session ||
          this.state !== 'ready' ||
          doc.getSelection()?.isCollapsed === false ||
          (event.target as Element | null)?.closest?.(
            'a,button,input,textarea,select,[contenteditable]',
          )
        )
          return;
        const content = this.view.renderer.getContents().find((content) => content.doc === doc);
        const [annotation] = content?.overlayer?.hitTest(event) ?? [];
        if (annotation?.startsWith('cubereader:annotation:')) return;
        const nearHit = this.overlays?.hitTestPoint(doc, event.clientX, event.clientY);
        if (nearHit) {
          this.overlays?.activate(nearHit.id, nearHit.rect);
          return;
        }
        const iframe = doc.defaultView?.frameElement;
        const viewport = this.view.getBoundingClientRect();
        if (!iframe?.clientWidth || !viewport.width) return;
        const frame = iframe.getBoundingClientRect();
        // Paginated chapters use a wide, shifted iframe; its clientX is not the screen position.
        const x = frame.left + event.clientX * (frame.width / iframe.clientWidth);
        // Layout can still be settling after a font fallback. Deliver taps so controls
        // can close and page turns queue behind layout, just like keyboard navigation.
        this.emit('contentTapped', {
          session: this.session,
          fractionX: Math.max(0, Math.min(1, (x - viewport.left) / viewport.width)),
        });
      },
      { signal },
    );
    doc.addEventListener(
      'selectionchange',
      () => {
        if (touch.active) return;
        const selection = doc.getSelection();
        publishSelection(
          selection && !selection.isCollapsed && selection.rangeCount
            ? selection.getRangeAt(0)
            : null,
        );
      },
      { signal },
    );
  }

  private publish(cause: ReaderRelocationCause) {
    if (cause.source === 'user' || cause.source === 'tts') this.semanticLocator = this.locator;
    if (this.locator && this.session)
      this.emit('relocated', {
        session: this.session,
        locator: this.locator,
        tocHref: this.tocHref,
        pageProgress: this.pageProgress,
        atEnd: this.isAtBookEnd(),
        cause,
      });
  }
  private async settleFonts(signal = this.abort.signal) {
    // Force style resolution before reading fonts.ready, which can otherwise be an old promise.
    for (const { doc } of this.view.renderer.getContents()) {
      (doc.body ?? doc.documentElement)?.getBoundingClientRect();
      const deadline = new AbortController();
      const timer = setTimeout(() => deadline.abort(new Error('字体排版超时')), 8000);
      let failed: boolean;
      try {
        await abortable(doc.fonts.ready, AbortSignal.any([signal, deadline.signal]));
        failed = Array.from(doc.fonts).some(
          (face) =>
            face.family.replace(/['"]/g, '') === bundledFontFor(this.font.id)?.family &&
            face.status === 'error',
        );
      } catch {
        signal.throwIfAborted();
        failed = true;
      } finally {
        clearTimeout(timer);
      }
      signal.throwIfAborted();
      this.check();
      if (failed && bundledFontFor(this.font.id) && !this.preferences.respectPublisherStyles) {
        this.font = systemFont();
        this.typography = {
          requestedFont: this.preferences.fontFamily,
          appliedFont: this.font.id,
          status: 'fallback',
          reason: '此浏览器未能加载字体，已使用系统宋体。',
        };
        applyTypography(this.view, this.preferences, this.font);
        await abortable(doc.fonts.ready, signal);
      }
    }
  }
  private async settle(signal = this.abort.signal) {
    await this.settleFonts(signal);
    await abortable(new Promise((resolve) => setTimeout(resolve, 150)), signal);
    this.check();
    this.overlays?.refresh();
    this.plainNoteMarkers?.refresh();
    this.paintSearchHit();
    this.tts?.refreshHighlight();
  }
  private enqueue(
    action: () => Promise<void | false>,
    cause: ReaderRelocationCause,
    signal = this.abort.signal,
  ) {
    if (this.state !== 'ready') return Promise.reject(cancelled());
    if (cause.source === 'user' && isAppUpdatePreparing()) return Promise.resolve();
    const key = cause.source === 'user' ? `reader-navigation:${crypto.randomUUID()}` : null;
    if (key) setPendingWork(key, true);
    const task = this.work
      .then(async () => {
        this.check();
        signal.throwIfAborted();
        this.busy = true;
        this.setScrollIntent(null);
        this.clearSelection();
        try {
          const moved = await action();
          this.check();
          signal.throwIfAborted();
          // Opening the end page leaves the EPUB in place, with no layout to settle.
          if (moved === false) return;
          await this.settle(signal);
          signal.throwIfAborted();
          this.publishTypography();
          this.publish(cause);
        } finally {
          this.busy = false;
        }
      })
      .finally(() => {
        if (key) setPendingWork(key, false);
      });
    this.work = task.catch(() => {});
    return task;
  }
  private async navigateTo(target: string, validateRange = false) {
    this.check();
    const resolved = this.view.resolveNavigation(target);
    if (!resolved || resolved.index < 0 || !this.book?.sections[resolved.index])
      throw new Error('无法定位此位置');
    if (validateRange && resolved.anchor) {
      const doc = await this.book.sections[resolved.index]!.createDocument();
      this.check();
      const anchor = resolved.anchor(doc);
      if (!anchor) throw new Error('原阅读位置无法恢复');
      if (typeof anchor !== 'number' && 'startContainer' in anchor) {
        const body = doc.body ?? doc.querySelector('body');
        const validContainer =
          body !== null &&
          (body.contains(anchor.startContainer) || anchor.startContainer === doc.documentElement);
        if (!validContainer) throw new Error('原阅读位置无法恢复');
      }
    }
    const anchor = resolved.anchor;
    await this.view.renderer.goTo({
      ...resolved,
      ...(anchor ? { prepare: (doc: Document) => revealNoteTarget(anchor(doc)) } : {}),
    });
    this.check();
  }
  next(intent: ReaderUserIntent) {
    return this.enqueue(async () => {
      if (this.isAtBookEnd()) {
        this.requestBookEnd();
        return false;
      }
      await this.view.next();
    }, intent);
  }
  previous(intent: ReaderUserIntent) {
    return this.enqueue(() => this.view.prev(), intent);
  }
  goTo(locator: ReaderLocator, intent: ReaderNavigationIntent) {
    return this.goToCfi(locator.cfi, intent);
  }
  goToCfi(cfi: string, intent: ReaderNavigationIntent) {
    return this.enqueue(async () => {
      await this.navigateTo(cfi, true);
      if (intent.source === 'user' && intent.action === 'search-result') this.searchCfi = cfi;
    }, intent);
  }
  goToHref(href: string, intent: ReaderUserIntent) {
    return this.enqueue(() => this.navigateTo(href), intent);
  }
  goToProgress(progress: number, intent: ReaderUserIntent) {
    return this.enqueue(async () => {
      if (!Number.isFinite(progress) || progress < 0 || progress > 1) throw new Error('无效进度');
      await this.view.goToFraction(progress);
    }, intent);
  }
  getCurrentLocator() {
    return this.locator;
  }
  getToc() {
    return this.toc;
  }
  private publishTypography() {
    if (this.session && this.typography && this.typography !== this.publishedTypography) {
      this.publishedTypography = this.typography;
      this.emit('typographyChanged', { session: this.session, typography: this.typography });
    }
  }
  private async preparePreferences(preferences: ReaderPreferences, signal: AbortSignal) {
    let font = systemFont();
    let typography: ReaderTypographyState = {
      requestedFont: preferences.fontFamily,
      appliedFont: null,
      status: 'publisher',
    };
    if (!preferences.respectPublisherStyles) {
      if (bundledFontFor(preferences.fontFamily) && this.session)
        this.emit('typographyChanged', {
          session: this.session,
          typography: {
            requestedFont: preferences.fontFamily,
            appliedFont: this.typography?.appliedFont ?? null,
            status: 'loading',
          },
        });
      try {
        font = await this.fonts.prepare(preferences.fontFamily, signal);
        signal.throwIfAborted();
        typography = {
          requestedFont: preferences.fontFamily,
          appliedFont: font.id,
          status: 'ready',
        };
      } catch (error) {
        signal.throwIfAborted();
        this.check();
        typography = {
          requestedFont: preferences.fontFamily,
          appliedFont: font.id,
          status: 'fallback',
          reason:
            error instanceof Error
              ? `${error.message}，已使用系统宋体。`
              : '字体暂不可用，已使用系统宋体。',
        };
      }
    }
    signal.throwIfAborted();
    this.check();
    this.preferences = preferences;
    this.font = font;
    this.typography = typography;
    applyTypography(this.view, preferences, font);
  }
  private async restoreLayoutPosition(old: ReaderLocator) {
    try {
      await this.navigateTo(old.cfi, true);
    } catch {
      this.check();
      try {
        await this.navigateTo(old.cfi, false);
      } catch {
        this.check();
        if (old.chapterHref) {
          try {
            await this.navigateTo(old.chapterHref);
            return;
          } catch {
            this.check();
          }
        }
        if (Number.isFinite(old.progress) && old.progress >= 0 && old.progress <= 1) {
          await this.view.goToFraction(old.progress);
        }
      }
    }
  }
  setPreferences(preferences: ReaderPreferences) {
    this.preferenceAbort?.abort();
    const request = new AbortController();
    this.preferenceAbort = request;
    const signal = AbortSignal.any([this.abort.signal, request.signal]);
    return this.enqueue(
      async () => {
        const old = this.semanticLocator;
        await this.preparePreferences(restorePreferences(preferences), signal);
        await this.settleFonts(signal);
        signal.throwIfAborted();
        if (old) await this.restoreLayoutPosition(old);
      },
      { source: 'layout' },
      signal,
    ).catch((error) => {
      // A newer settings request replaces this one. Closing still rejects the operation.
      if (request.signal.aborted && !this.abort.signal.aborted) return;
      throw error;
    });
  }
  resolveAnchors(anchors: readonly ReaderAnchorInput[], options: { signal: AbortSignal }) {
    this.check();
    if (this.state !== 'ready' || !this.session) throw cancelled();
    return resolveAnchors(
      this.view,
      anchors,
      {
        session: this.session,
        engineVersion: ENGINE_VERSION,
        transformVersion: TRANSFORM_VERSION,
      },
      AbortSignal.any([this.abort.signal, options.signal]),
    );
  }
  async setAnnotations(annotations: readonly ReaderAnnotation[]) {
    this.check();
    if (this.state !== 'ready') throw cancelled();
    this.overlays!.set(annotations);
  }
  async addAnnotation(annotation: ReaderAnnotation) {
    this.check();
    if (this.state !== 'ready') throw cancelled();
    this.overlays!.upsert(annotation);
  }
  updateAnnotation(annotation: ReaderAnnotation) {
    return this.addAnnotation(annotation);
  }
  async removeAnnotation(annotationId: string) {
    this.check();
    if (this.state !== 'ready') throw cancelled();
    this.overlays!.remove(annotationId);
  }
  async *search(request: ReaderSearchRequest): AsyncIterable<ReaderSearchBatch> {
    const generation = ++this.searchGeneration;
    const check = () => {
      this.check();
      request.signal.throwIfAborted();
      if (generation !== this.searchGeneration) throw cancelled();
    };
    check();
    if (this.state !== 'ready' || !this.book || !this.session) throw cancelled();
    const { sections } = this.book,
      session = this.session;
    const query = request.query.replace(/\s+/g, ' ').trim();
    let count = 0;
    for (let index = 0; index < sections.length && query; index++) {
      check();
      const section = sections[index]!;
      const doc = await section.createDocument();
      check();
      const mapped = textIndex(doc),
        hits = [];
      // Case-insensitive regexp preserves original UTF-16 offsets even for Unicode case mappings.
      const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const pattern = new RegExp(escaped, 'giu');
      for (const match of mapped.text.matchAll(pattern)) {
        check();
        const start = match.index,
          end = start + match[0].length;
        const range = mapped.range(start, end);
        let before = mapped.text.slice(Math.max(0, start - 50), start),
          after = mapped.text.slice(end, end + 50);
        const container = range.commonAncestorContainer;
        const block = (
          container.nodeType === 1 ? (container as Element) : container.parentElement
        )?.closest('p,li,blockquote,h1,h2,h3,h4,h5,h6');
        if (block && !block.querySelector('script,style,noscript')) {
          const prefix = doc.createRange(),
            suffix = doc.createRange();
          prefix.selectNodeContents(block);
          prefix.setEnd(range.startContainer, range.startOffset);
          suffix.selectNodeContents(block);
          suffix.setStart(range.endContainer, range.endOffset);
          before = prefix.toString().replace(/\s+/g, ' ').slice(-50);
          after = suffix.toString().replace(/\s+/g, ' ').slice(0, 50);
        }
        hits.push({
          id: `${request.searchId}:${index}:${start}`,
          cfi: this.view.getCFI(index, range),
          chapterHref: section.id,
          excerpt: before + match[0] + after,
          before,
          match: match[0],
          after,
        });
        if (++count >= 200) break;
      }
      const done = index === sections.length - 1 || count >= 200;
      yield {
        session,
        searchId: request.searchId,
        hits,
        scannedSections: index + 1,
        totalSections: sections.length,
        done,
      };
      if (done) return;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    check();
    yield {
      session,
      searchId: request.searchId,
      hits: [],
      scannedSections: sections.length,
      totalSections: sections.length,
      done: true,
    };
  }
  async clearSearch() {
    this.searchGeneration++;
    this.searchCfi = null;
    this.paintSearchHit();
  }
  getTtsChapters() {
    return this.state === 'ready' ? this.tts!.getChapters() : [];
  }
  readTtsChapter(index: number, signal?: AbortSignal) {
    this.check();
    if (this.state !== 'ready') return Promise.reject(cancelled());
    return this.tts!.readChapter(index, signal);
  }
  findTtsSentence(chapter: ReaderTtsChapter, cfi: string) {
    return this.state === 'ready' ? this.tts!.findSentence(chapter, cfi) : -1;
  }
  setTtsHighlight(cfi: string | null) {
    if (this.state === 'ready') this.tts!.setHighlight(cfi);
  }
  private paintSearchHit() {
    const key = 'cubereader:search-hit';
    const target = this.searchCfi && this.view?.resolveNavigation(this.searchCfi);
    for (const { doc, index, overlayer } of this.view?.renderer?.getContents() ?? []) {
      if (!overlayer) continue;
      overlayer.remove(key);
      if (!target || target.index !== index) continue;
      const range = target.anchor?.(doc);
      if (!range || typeof range === 'number' || !('startContainer' in range)) continue;
      overlayer.add(key, range, Overlayer.highlight, {
        color: '#83bfff',
        writingMode:
          (doc.body && doc.defaultView?.getComputedStyle(doc.body).writingMode) ?? 'horizontal-tb',
      });
    }
  }
  clearSelection() {
    this.footnoteGeneration++;
    if (this.state === 'ready') {
      for (const { doc } of this.view.renderer.getContents())
        this.touchSelections.get(doc)?.clear();
      this.view.deselect();
    }
  }
  close(): Promise<void> {
    if (this.disposal) return this.disposal;
    this.state = 'closed';
    this.abort.abort();
    this.preferenceAbort?.abort();
    this.searchGeneration++;
    clearTimeout(this.scrollTimer);
    this.setScrollIntent(null);
    clearTimeout(this.resizeTimer);
    this.view.style.pointerEvents = 'none';
    this.observer?.disconnect();
    for (const doc of this.documents.keys()) this.unbindDocument(doc);
    this.disposal = this.work.then(() => {
      this.cleanups.abort();
      // Upstream close assumes the paginator has a chapter; open may have failed earlier.
      try {
        this.view.close();
      } catch {
        /* Partial-open cleanup continues below. */
      }
      this.book?.destroy();
      this.book = null;
      this.view.remove();
      this.overlays?.destroy();
      this.overlays = null;
      this.plainNoteMarkers = null;
      this.tts = null;
      this.fonts.destroy();
    });
    return this.disposal;
  }
  destroy() {
    return this.close();
  }
}
