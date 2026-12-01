/** An E2E entry emitted only by --mode reader-test. Normal production builds contain no harness. */
import { FoliateReaderEngine } from '../../apps/web/src/reader/engine/FoliateReaderEngine';
import { DEFAULT_READER_PREFERENCES, type ReaderPreferences } from '../../packages/shared/src';
import type {
  ReaderAnnotation,
  ReaderEventMap,
  ReaderLocator,
  ReaderSearchHit,
  ReaderAnchorInput,
  ReaderAnchorResult,
  ReaderTtsChapter,
} from '../../apps/web/src/reader/engine/types';
import { textIndex } from '../../apps/web/src/reader/engine/foliate/text';
import type { FoliateView } from '../../apps/web/src/reader/engine/foliate/vendorTypes';

let run: { engine: FoliateReaderEngine; abort: AbortController; host: HTMLElement } | null = null;
let preferences: ReaderPreferences = { ...DEFAULT_READER_PREFERENCES };
let relocations: ReaderEventMap['relocated'][] = [];
let typography: ReaderEventMap['typographyChanged']['typography'] | null = null;
let activations: string[] = [];
let errors: string[] = [];
async function close() {
  const old = run;
  run = null;
  if (old) {
    old.abort.abort();
    await old.engine.destroy();
    old.host.remove();
  }
}
const readerHarness = {
  async open(input: {
    bytes: string;
    sha256: string;
    preferences?: Partial<ReaderPreferences>;
    locator?: ReaderLocator;
  }) {
    await close();
    const host = document.createElement('div');
    host.id = 'reader-test-host';
    host.style.cssText = 'position:fixed;inset:0;z-index:100;background:white;';
    document.body.append(host);
    const active = { engine: new FoliateReaderEngine(), abort: new AbortController(), host };
    run = active;
    preferences = { ...DEFAULT_READER_PREFERENCES, ...input.preferences };
    relocations = [];
    typography = null;
    activations = [];
    errors = [];
    active.engine.on('relocated', (event) => {
      if (run === active) relocations.push(event);
    });
    active.engine.on('typographyChanged', (event) => {
      if (run === active) typography = event.typography;
    });
    active.engine.on('annotationActivated', (event) => {
      if (run === active) activations.push(event.annotationId);
    });
    active.engine.on('error', (event) => {
      if (run === active)
        errors.push(event.error instanceof Error ? event.error.message : String(event.error));
    });
    const bookId = crypto.randomUUID();
    const blob = new Blob([Uint8Array.from(atob(input.bytes), (char) => char.charCodeAt(0))], {
      type: 'application/epub+zip',
    });
    await active.engine.mount(host);
    await active.engine.open(
      { kind: 'local', bookId, sha256: input.sha256, blob },
      {
        session: { bookId, sessionId: crypto.randomUUID() },
        initialLocator: input.locator ?? null,
        preferences,
        signal: active.abort.signal,
      },
    );
  },
  close,
  async search(query: string) {
    const hits: ReaderSearchHit[] = [];
    for await (const batch of run!.engine.search({
      query,
      searchId: crypto.randomUUID(),
      signal: run!.abort.signal,
    }))
      hits.push(...batch.hits);
    return hits;
  },
  async preferences(patch: Partial<ReaderPreferences>) {
    preferences = { ...preferences, ...patch };
    await run!.engine.setPreferences(preferences);
  },
  annotations: (annotations: ReaderAnnotation[]) => run!.engine.setAnnotations(annotations),
  ttsChapters: () => run!.engine.getTtsChapters(),
  ttsRead: (index: number) => run!.engine.readTtsChapter(index),
  ttsFind: (chapter: ReaderTtsChapter, cfi: string) => run!.engine.findTtsSentence(chapter, cfi),
  ttsHighlight: (cfi: string | null) => run!.engine.setTtsHighlight(cfi),
  ttsReturn: (cfi: string) =>
    run!.engine.goToCfi(cfi, { source: 'user', action: 'tts', intentId: crypto.randomUUID() }),
  ttsOverlays() {
    const view = run!.host.querySelector('foliate-view') as FoliateView;
    return view.renderer
      .getContents()
      .flatMap(({ overlayer }) =>
        Array.from(overlayer?.element.querySelectorAll('[data-reader-tts-highlight]') ?? []),
      ).length;
  },
  async cancelTtsRead(index: number, closeSession = false) {
    const active = run!,
      view = active.host.querySelector('foliate-view') as FoliateView;
    const original = view.book.loadText!;
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    view.book.loadText = async (href) => {
      if (!href.endsWith('.css')) return original.call(view.book, href);
      entered();
      await pending;
      return '.concealed { display:none }';
    };
    const abort = new AbortController();
    const reading = active.engine.readTtsChapter(index, abort.signal).then(
      () => 'completed',
      (error: unknown) => (error instanceof DOMException ? error.name : 'error'),
    );
    try {
      await started;
      if (closeSession) await close();
      else abort.abort();
      return await reading;
    } finally {
      view.book.loadText = original;
      release();
    }
  },
  async resolve(anchors: ReaderAnchorInput[], cancelAfter?: number) {
    const abort = new AbortController(),
      results: ReaderAnchorResult[] = [];
    try {
      for await (const result of run!.engine.resolveAnchors(anchors, { signal: abort.signal })) {
        results.push(result);
        if (cancelAfter && results.length >= cancelAfter) abort.abort();
      }
    } catch (error) {
      if (!abort.signal.aborted) throw error;
    }
    return results;
  },
  async quote(cfi: string) {
    const view = run!.host.querySelector('foliate-view') as FoliateView;
    const target = view.resolveNavigation(cfi)!;
    const doc = await view.book.sections[target.index]!.createDocument();
    return textIndex(doc).quote(target.anchor!(doc) as Range);
  },
  add: (annotation: ReaderAnnotation) => run!.engine.addAnnotation(annotation),
  update: (annotation: ReaderAnnotation) => run!.engine.updateAnnotation(annotation),
  remove: (id: string) => run!.engine.removeAnnotation(id),
  goTo: (cfi: string) => run!.engine.goToCfi(cfi, { source: 'restore' }),
  next: () => run!.engine.next({ source: 'user', action: 'next', intentId: crypto.randomUUID() }),
  previous: () =>
    run!.engine.previous({ source: 'user', action: 'previous', intentId: crypto.randomUUID() }),
  state: () => ({
    locator: run?.engine.getCurrentLocator() ?? null,
    relocations,
    typography,
    activations,
    errors,
  }),
  overlays() {
    const view = run!.host.querySelector('foliate-view') as FoliateView;
    return view.renderer.getContents().flatMap(({ overlayer }) =>
      Array.from(overlayer?.element.querySelectorAll('[data-annotation-id]') ?? [], (element) => ({
        id: element.getAttribute('data-annotation-id'),
        fill: element.getAttribute('fill'),
        shapes: Array.from(element.children, (child) => child.localName),
      })),
    );
  },
  layout() {
    const view = run!.host.querySelector('foliate-view') as FoliateView;
    return { maxColumns: view.renderer.getAttribute('max-column-count') };
  },
  capture(cfi: string) {
    const view = run!.host.querySelector('foliate-view') as FoliateView;
    const resolved = view.resolveNavigation(cfi)!;
    const content = view.renderer.getContents().find((item) => item.index === resolved.index)!;
    const range = resolved.anchor!(content.doc) as Range;
    const frame = content.doc.defaultView!.frameElement!.getBoundingClientRect();
    const host = view.getBoundingClientRect();
    const rects = Array.from(range.getClientRects());
    return {
      text: range.toString(),
      visible: rects.some(
        (rect) =>
          rect.right + frame.x > host.left &&
          rect.left + frame.x < host.right &&
          rect.bottom + frame.y > host.top &&
          rect.top + frame.y < host.bottom,
      ),
      body: content.doc.body.innerHTML,
    };
  },
};
export type ReaderHarness = typeof readerHarness;
declare global {
  interface Window {
    readerHarness: ReaderHarness;
  }
}
window.readerHarness = readerHarness;
