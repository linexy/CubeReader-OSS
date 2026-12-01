import 'fake-indexeddb/auto';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnnotationValue, Book } from '../../packages/shared/src';
import { ReaderDatabase } from '../../apps/web/src/db/database';
import { AnnotationController } from '../../apps/web/src/reader/AnnotationController';
import { anchorFingerprint, anchorInput } from '../../apps/web/src/reader/anchors';
import type { ReaderEngine } from '../../apps/web/src/reader/engine/ReaderEngine';
import type {
  ReaderAnchorInput,
  ReaderAnchorResult,
  ReaderAnnotation,
  ReaderSession,
} from '../../apps/web/src/reader/engine/types';
import { AnnotationOverlays } from '../../apps/web/src/reader/engine/foliate/annotations';
import type {
  FoliateOverlayer,
  FoliateView,
  OverlayDraw,
} from '../../apps/web/src/reader/engine/foliate/vendorTypes';
import { ENGINE_VERSION, TRANSFORM_VERSION } from '../../apps/web/src/reader/engine/versions';

let db: ReaderDatabase, book: Book;
const cleanups: (() => void)[] = [];
const chapterHref = (index: number) => `OPS/chapter-${index}.xhtml`;
const cfiFor = (index: number) => `epubcfi(/6/${(index + 1) * 2}!/4/2,/1:0,/1:8)`;
const keyFor = (id: string) => `cubereader:annotation:${id}`;

beforeEach(async () => {
  db = new ReaderDatabase(`annotation-performance-${randomUUID()}`);
  await db.initialize();
  book = {
    id: randomUUID(),
    sha256: 'a'.repeat(64),
    title: '批注恢复性能书样',
    author: null,
    language: 'zh-CN',
    identifier: null,
    publisher: null,
    fileSize: 4,
    hasCover: false,
    coverMediaType: null,
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
  };
  await db.books.add(book);
});

afterEach(async () => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  vi.unstubAllGlobals();
  db.close();
  await db.delete();
});

async function annotations(count: number, chapter: (index: number) => number = () => 0) {
  const values: AnnotationValue[] = Array.from({ length: count }, (_, index) => ({
    id: `annotation-${String(index).padStart(4, '0')}`,
    bookId: book.id,
    cfi: cfiFor(chapter(index)),
    chapterHref: chapterHref(chapter(index)),
    quoteExact: '山间的文字',
    quotePrefix: '清晨',
    quoteSuffix: '继续阅读',
    note: null,
    kind: 'highlight',
    color: '#e5b756',
    createdAt: 1,
    deletedAt: null,
  }));
  await db.annotations.bulkPut(
    values.map((value) => ({
      id: value.id,
      bookId: value.bookId,
      effective: value,
      canonical: null,
      deletedAt: null,
    })),
  );
  return values;
}

function overlayHarness() {
  const counts = { navigation: 0, ranges: 0, additions: 0, removals: 0 };
  const failed = vi.fn();
  const abort = new AbortController();
  const mount = (index: number) => {
    const ancestor = {};
    const doc = {
      body: { contains: (node: unknown) => node === ancestor },
      defaultView: { getComputedStyle: () => ({ writingMode: 'horizontal-tb' }) },
    } as unknown as Document;
    const drawn = new Map<
      string,
      { range: Range; draw: OverlayDraw; options: { color: string; writingMode: string } }
    >();
    const overlayer = {
      add(key, range, draw, options) {
        counts.additions++;
        drawn.set(key, { range, draw, options });
      },
      remove(key) {
        counts.removals++;
        drawn.delete(key);
      },
    } as FoliateOverlayer;
    return { index, doc, ancestor, overlayer, drawn };
  };
  let contents = [mount(0)];
  const view = Object.assign(new EventTarget(), {
    book: { sections: Array.from({ length: 3 }, (_, index) => ({ id: chapterHref(index) })) },
    renderer: { getContents: () => contents },
    resolveNavigation: (cfi: string) => {
      counts.navigation++;
      const index = Number(cfi.match(/^epubcfi\(\/6\/(\d+)/)?.[1]) / 2 - 1;
      return {
        index,
        anchor: (doc: Document) => {
          counts.ranges++;
          const mounted = contents.find((content) => content.doc === doc)!;
          return {
            startContainer: mounted.ancestor,
            commonAncestorContainer: mounted.ancestor,
            collapsed: false,
          } as Range;
        },
      };
    },
  }) as unknown as FoliateView;
  const overlays = new AnnotationOverlays(view, abort.signal, vi.fn(), failed);
  cleanups.push(() => {
    abort.abort();
    overlays.destroy();
  });
  return {
    overlays,
    view,
    counts,
    failed,
    contents: () => contents,
    remount: (indices: number[]) => {
      contents = indices.map(mount);
      view.dispatchEvent(new Event('create-overlay'));
      return contents;
    },
  };
}

type Resolver = (
  inputs: readonly ReaderAnchorInput[],
  signal: AbortSignal,
  session: ReaderSession,
) => AsyncIterable<ReaderAnchorResult>;

async function resultFor(
  input: ReaderAnchorInput,
  session: ReaderSession,
): Promise<ReaderAnchorResult> {
  return {
    session,
    annotationId: input.annotationId,
    anchorFingerprint: await anchorFingerprint(input),
    engineVersion: ENGINE_VERSION,
    transformVersion: TRANSFORM_VERSION,
    status: 'resolved',
    resolvedCfi: input.cfi,
    chapterHref: input.chapterHref,
  };
}

function controllerHarness(currentChapter = 0, resolver?: Resolver) {
  const overlay = overlayHarness();
  const session = { bookId: book.id, sessionId: randomUUID() };
  const abort = new AbortController();
  const failed = vi.fn();
  const inputs: ReaderAnchorInput[] = [];
  const methods = {
    setAnnotations: vi.fn(async (models: readonly ReaderAnnotation[]) => {
      overlay.overlays.set(models);
    }),
    addAnnotation: vi.fn(async (model: ReaderAnnotation) => {
      overlay.overlays.upsert(model);
    }),
    updateAnnotation: vi.fn(async (model: ReaderAnnotation) => {
      overlay.overlays.upsert(model);
    }),
    removeAnnotation: vi.fn(async (id: string) => {
      overlay.overlays.remove(id);
    }),
    getToc: () => [],
    getTtsChapters: () => [],
    readTtsChapter: async () => ({ index: 0, href: '', title: '', sentences: [], textLength: 0 }),
    findTtsSentence: () => -1,
    setTtsHighlight: () => {},
    getCurrentLocator: () => ({ chapterHref: `${chapterHref(currentChapter)}#position` }),
    resolveAnchors: async function* (
      anchors: readonly ReaderAnchorInput[],
      options: { signal: AbortSignal },
    ): AsyncIterable<ReaderAnchorResult> {
      if (resolver) {
        yield* resolver(anchors, options.signal, session);
      } else {
        for (const input of anchors) {
          options.signal.throwIfAborted();
          inputs.push(input);
          yield await resultFor(input, session);
        }
      }
    },
  };
  const controller = new AnnotationController(
    db,
    methods as unknown as ReaderEngine,
    session,
    book.sha256,
    abort.signal,
    failed,
  );
  cleanups.push(() => {
    abort.abort();
    controller.close();
  });
  return { ...overlay, controller, abort, session, methods, inputs, controllerFailed: failed };
}

describe('incremental annotation restoration', () => {
  it('resolves and persists all 500 annotations with linear CFI and mounted drawing work', async () => {
    const values = await annotations(500);
    const harness = controllerHarness();
    harness.controller.start();
    await vi.waitFor(() => expect(harness.contents()[0]!.drawn.size).toBe(values.length));

    expect(harness.inputs).toHaveLength(values.length);
    expect(new Set(harness.inputs.map((input) => input.annotationId)).size).toBe(values.length);
    expect(await db.anchorResolutions.count()).toBe(values.length);
    expect(harness.counts.navigation).toBeLessThanOrEqual(values.length * 2);
    expect(harness.counts.ranges).toBeLessThanOrEqual(values.length * 2);
    expect(harness.counts.additions).toBeLessThanOrEqual(values.length * 2);
    expect(harness.counts.removals).toBe(0);
    expect((await db.annotations.toArray()).map((row) => row.effective)).toEqual(values);
    expect(await db.mutations.count()).toBe(0);
    expect(harness.failed).not.toHaveBeenCalled();
    expect(harness.controllerFailed).not.toHaveBeenCalled();
  });

  it('restores the current chapter first while retaining verification of every original quote', async () => {
    const values = await annotations(90, (index) => (index < 60 ? 0 : 1));
    const harness = controllerHarness(1);
    harness.remount([1]);
    harness.controller.start();
    await vi.waitFor(async () => expect(await db.anchorResolutions.count()).toBe(values.length));
    expect(harness.inputs.slice(0, 30).map((input) => input.chapterHref)).toEqual(
      Array.from({ length: 30 }, () => chapterHref(1)),
    );
    expect(new Map(harness.inputs.map((input) => [input.annotationId, input]))).toEqual(
      new Map(values.map((value) => [value.id, anchorInput(value)])),
    );
    expect(harness.contents()[0]!.drawn.size).toBe(30);
    expect(harness.counts.additions).toBeLessThanOrEqual(60);
  });

  it('updates styles and thoughts without invalidating verified positions or unrelated layers', async () => {
    const values = await annotations(40);
    const harness = controllerHarness();
    harness.controller.start();
    await vi.waitFor(() => expect(harness.contents()[0]!.drawn.size).toBe(values.length));
    const target = values[0]!;
    const cached = await db.anchorResolutions.toArray();
    const original = new Map(harness.contents()[0]!.drawn);
    const before = { ...harness.counts };

    await db.annotations.update(target.id, {
      effective: { ...target, kind: 'wavy', color: '#abcdef', note: '阅读时写下的想法' },
    });
    await vi.waitFor(() =>
      expect(harness.contents()[0]!.drawn.get(keyFor(target.id))?.options.color).toBe('#abcdef'),
    );
    expect(harness.methods.updateAnnotation).toHaveBeenCalledWith({
      id: target.id,
      cfi: target.cfi,
      kind: 'wavy',
      color: '#abcdef',
      hasNote: true,
    });
    expect(harness.inputs).toHaveLength(values.length);
    expect(harness.counts.navigation).toBe(before.navigation);
    expect(harness.counts.additions - before.additions).toBe(1);
    for (const value of values.slice(1))
      expect(harness.contents()[0]!.drawn.get(keyFor(value.id))).toBe(
        original.get(keyFor(value.id)),
      );
    expect(await db.anchorResolutions.toArray()).toEqual(cached);
    expect((await db.annotations.get(target.id))?.effective).toMatchObject({
      cfi: target.cfi,
      quoteExact: target.quoteExact,
      quotePrefix: target.quotePrefix,
      quoteSuffix: target.quoteSuffix,
    });

    await db.annotations.delete(target.id);
    await vi.waitFor(() => expect(harness.contents()[0]!.drawn.has(keyFor(target.id))).toBe(false));
    expect(harness.contents()[0]!.drawn.size).toBe(values.length - 1);
    expect(harness.counts.additions - before.additions).toBe(1);
    expect(harness.inputs).toHaveLength(values.length);
  });

  it.each(['deleted', 'replaced', 'closed'] as const)(
    'does not restore an in-flight result when its annotation/session is %s',
    async (lifecycle) => {
      const values = await annotations(2);
      let release!: () => void;
      const pending = new Promise<void>((done) => {
        release = done;
      });
      let resolverSignal: AbortSignal | undefined;
      let finished = false;
      const harness = controllerHarness(0, async function* (inputs, signal, session) {
        resolverSignal = signal;
        try {
          yield await resultFor(inputs[0]!, session);
          await pending;
          // An already completed engine task can deliver once after cancellation.
          yield await resultFor(inputs[1]!, session);
        } finally {
          finished = true;
        }
      });
      cleanups.push(release);
      harness.controller.start();
      await vi.waitFor(() => expect(harness.contents()[0]!.drawn.size).toBe(1));
      if (lifecycle === 'deleted') await db.annotations.bulkDelete(values.map((value) => value.id));
      else if (lifecycle === 'replaced') await db.books.update(book.id, { sha256: 'b'.repeat(64) });
      else harness.controller.close();
      await vi.waitFor(() => expect(resolverSignal?.aborted).toBe(true));
      if (lifecycle !== 'closed')
        await vi.waitFor(() => expect(harness.contents()[0]!.drawn.size).toBe(0));
      const additions = harness.counts.additions;
      release();
      await vi.waitFor(() => expect(finished).toBe(true));
      expect(harness.counts.additions).toBe(additions);
      expect(harness.contents()[0]!.drawn.has(keyFor(values[1]!.id))).toBe(false);
      expect(await db.anchorResolutions.where('annotationId').equals(values[1]!.id).count()).toBe(
        0,
      );
      expect(harness.controllerFailed).not.toHaveBeenCalled();
    },
  );

  it('removes a deleted annotation after a queued engine add finishes', async () => {
    const [value] = await annotations(1);
    let release!: () => void;
    const pending = new Promise<void>((done) => {
      release = done;
    });
    let resolverSignal: AbortSignal | undefined;
    const harness = controllerHarness(0, async function* (inputs, signal, session) {
      resolverSignal = signal;
      yield await resultFor(inputs[0]!, session);
    });
    harness.methods.addAnnotation.mockImplementationOnce(async (model) => {
      await pending;
      harness.overlays.upsert(model);
    });
    cleanups.push(release);
    harness.controller.start();
    await vi.waitFor(() => expect(harness.methods.addAnnotation).toHaveBeenCalledOnce());
    await db.annotations.delete(value!.id);
    await vi.waitFor(() => expect(resolverSignal?.aborted).toBe(true));
    release();
    await vi.waitFor(() =>
      expect(harness.methods.removeAnnotation).toHaveBeenCalledWith(value!.id),
    );
    expect(harness.contents()[0]!.drawn.size).toBe(0);
    expect(harness.counts.additions).toBe(1);
    expect(harness.counts.removals).toBe(1);
    expect(harness.controllerFailed).not.toHaveBeenCalled();
  });

  it('also cancels an explicit notebook locate when the controller closes', async () => {
    const [value] = await annotations(1);
    let release!: () => void;
    const pending = new Promise<void>((done) => {
      release = done;
    });
    let resolverSignal: AbortSignal | undefined;
    const harness = controllerHarness(0, async function* (inputs, signal, session) {
      resolverSignal = signal;
      await pending;
      yield await resultFor(inputs[0]!, session);
    });
    cleanups.push(release);
    const locating = harness.controller.resolve(value!.id);
    await vi.waitFor(() => expect(resolverSignal).toBeDefined());
    harness.controller.close();
    expect(resolverSignal?.aborted).toBe(true);
    release();
    await expect(locating).rejects.toMatchObject({ name: 'AbortError' });
    expect(await db.anchorResolutions.count()).toBe(0);
    expect(harness.counts.additions).toBe(0);
  });

  it('revalidates anchors in a new session instead of trusting persistent resolution metadata', async () => {
    const [value] = await annotations(1);
    const first = controllerHarness();
    first.controller.start();
    await vi.waitFor(() => expect(first.contents()[0]!.drawn.size).toBe(1));
    first.abort.abort();
    const stored = await db.anchorResolutions.toArray();

    const verified: ReaderAnchorInput[] = [];
    const next = controllerHarness(0, async function* (inputs, _signal, session) {
      for (const input of inputs) {
        verified.push(input);
        yield {
          ...(await resultFor(input, session)),
          status: 'orphaned',
          reason: 'not-found',
        } as ReaderAnchorResult;
      }
    });
    next.controller.start();
    await vi.waitFor(async () =>
      expect((await db.anchorResolutions.get(stored[0]!.key))?.result.status).toBe('orphaned'),
    );
    expect(verified).toEqual([anchorInput(value!)]);
    expect(next.contents()[0]!.drawn.size).toBe(0);
    expect((await db.annotations.get(value!.id))?.effective).toEqual(value);
  });
});

describe('annotation overlay reconciliation', () => {
  const model = (id: string, chapter = 0): ReaderAnnotation => ({
    id,
    cfi: cfiFor(chapter),
    kind: 'highlight',
    color: '#e5b756',
    hasNote: false,
  });

  it('keeps unchanged overlays and shared-CFI IDs when receiving the same complete list', () => {
    const harness = overlayHarness();
    const models = Array.from({ length: 500 }, (_, index) => model(`overlay-${index}`));
    harness.overlays.set(models);
    const original = new Map(harness.contents()[0]!.drawn);
    harness.overlays.set(models.map((value) => ({ ...value })));
    expect(harness.contents()[0]!.drawn).toEqual(original);
    expect(harness.counts).toEqual({ navigation: 500, ranges: 500, additions: 500, removals: 0 });
  });

  it('retains positioning across a style change and repaints on chapter remount and layout', async () => {
    const harness = overlayHarness();
    harness.overlays.set([model('first'), model('same-cfi'), model('other-chapter', 1)]);
    expect(harness.contents()[0]!.drawn.size).toBe(2);
    const sameCfi = harness.contents()[0]!.drawn.get(keyFor('same-cfi'));
    harness.overlays.upsert({ ...model('first'), color: '#123456', hasNote: true });
    expect(harness.contents()[0]!.drawn.get(keyFor('same-cfi'))).toBe(sameCfi);
    expect(harness.counts.navigation).toBe(3);
    expect(harness.counts.additions).toBe(3);

    harness.overlays.upsert({ ...model('first', 1), kind: 'wavy' });
    expect(harness.contents()[0]!.drawn.has(keyFor('first'))).toBe(false);
    expect(harness.contents()[0]!.drawn.get(keyFor('same-cfi'))).toBe(sameCfi);
    const [mounted] = harness.remount([1]);
    await Promise.resolve();
    expect([...mounted!.drawn.keys()].sort()).toEqual([keyFor('first'), keyFor('other-chapter')]);
    expect(harness.counts.navigation).toBe(4);
    const before = harness.counts.additions;
    harness.overlays.refresh();
    expect(harness.counts.additions - before).toBe(2);
    expect(harness.counts.navigation).toBe(4);

    harness.overlays.remove('first');
    harness.overlays.set([model('same-cfi'), model('other-chapter', 1)]);
    expect([...mounted!.drawn.keys()]).toEqual([keyFor('other-chapter')]);
    expect(harness.failed).not.toHaveBeenCalled();
  });

  it('keeps thought styling, writing-mode changes and search overlays during incremental updates', () => {
    vi.stubGlobal('document', {
      createElementNS: () => {
        const attributes = new Map<string, string>();
        return {
          style: {},
          setAttribute: (key: string, value: string) => attributes.set(key, value),
          getAttribute: (key: string) => attributes.get(key),
        };
      },
    });
    const harness = overlayHarness();
    harness.overlays.set([model('first')]);
    const content = harness.contents()[0]!;
    const search = content.drawn.get(keyFor('first'))!;
    content.drawn.set('foliate-search:result', search);
    const style = () => {
      const { draw, options } = content.drawn.get(keyFor('first'))!;
      return draw([] as unknown as DOMRectList, options).getAttribute('data-annotation-style');
    };
    expect(style()).toBe('highlight');
    harness.overlays.upsert({ ...model('first'), kind: 'wavy', hasNote: true });
    expect(style()).toBe('thought');
    harness.overlays.upsert({ ...model('first'), kind: 'wavy', hasNote: false });
    expect(style()).toBe('wavy');
    vi.spyOn(content.doc.defaultView!, 'getComputedStyle').mockReturnValue({
      writingMode: 'vertical-rl',
    } as CSSStyleDeclaration);
    harness.overlays.refresh();
    expect(content.drawn.get(keyFor('first'))?.options.writingMode).toBe('vertical-rl');
    expect(harness.counts.navigation).toBe(1);
    harness.overlays.remove('first');
    expect(content.drawn).toEqual(new Map([['foliate-search:result', search]]));
  });
});
