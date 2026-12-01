import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { ReaderDatabase } from '../../apps/web/src/db/database';
import { LocalLibraryRepository } from '../../apps/web/src/db/repositories/LibraryRepository';
import { ReaderController } from '../../apps/web/src/reader/ReaderController';
import { BookSourceRepository } from '../../apps/web/src/reader/BookSourceRepository';
import { LocalReadingService } from '../../apps/web/src/local/LocalReadingService';
import { canApplyUpdate, setAppUpdatePreparing } from '../../apps/web/src/pwa/pendingWork';
import type { ReaderEngine } from '../../apps/web/src/reader/engine/ReaderEngine';
import type {
  ReaderEventMap,
  ReaderOpenOptions,
  ReaderLocator,
} from '../../apps/web/src/reader/engine/types';
import {
  DEFAULT_READER_PREFERENCES,
  type Book,
  type ReaderPreferences,
} from '../../packages/shared/src';
let db: ReaderDatabase, book: Book;
beforeEach(async () => {
  db = new ReaderDatabase(`reader-${randomUUID()}`);
  await db.initialize();
  book = {
    id: randomUUID(),
    sha256: 'a'.repeat(64),
    title: 'Reader test',
    author: null,
    language: null,
    identifier: null,
    publisher: null,
    fileSize: 4,
    hasCover: false,
    coverMediaType: null,
    revision: 1,
    createdAt: 0,
    updatedAt: 0,
    deletedAt: null,
  };
  await new LocalLibraryRepository(db).installBootstrap(
    {
      protocolVersion: 1,
      syncEpoch: randomUUID(),
      serverHeadSeq: 1,
      books: [book],
      readingStates: [],
      annotations: [],
      recoveryItems: [],
    },
    await new LocalLibraryRepository(db).context(),
  );
  vi.stubGlobal('navigator', { onLine: true });
});
afterEach(async () => {
  setAppUpdatePreparing(false);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  db.close();
  await db.delete();
});
function fakeEngine() {
  let options: ReaderOpenOptions;
  let locator: ReaderLocator | null = null;
  const listeners = new Map<string, (event: ReaderEventMap['relocated']) => void>();
  const value = {
    mount: vi.fn(async () => {}),
    open: vi.fn(async (_source, input: ReaderOpenOptions) => {
      options = input;
    }),
    destroy: vi.fn(async () => {}),
    clearSearch: vi.fn(async () => {}),
    next: vi.fn(async () => {}),
    previous: vi.fn(async () => {}),
    goToHref: vi.fn(async () => {}),
    goToCfi: vi.fn(async () => {}),
    goTo: vi.fn(async () => {}),
    getCurrentLocator: vi.fn(() => locator),
    goToProgress: vi.fn(async () => {}),
    setAnnotations: vi.fn(async () => {}),
    getToc: vi.fn(() => []),
    getTtsChapters: vi.fn(() => []),
    readTtsChapter: vi.fn(async () => ({
      index: 0,
      href: '',
      title: '',
      sentences: [],
      textLength: 0,
    })),
    findTtsSentence: vi.fn(() => -1),
    setTtsHighlight: vi.fn(),
    setPreferences: vi.fn(async (_value: ReaderPreferences) => {}),
    on: vi.fn((name, handler) => {
      listeners.set(name, handler);
      return () => listeners.delete(name);
    }),
  };
  const emit = (
    source: 'user' | 'layout' | 'initialization' | 'restore',
    progress: number,
    session = options.session,
  ) => {
    locator = {
      cfi: `epubcfi(/6/2!/4/2:${progress * 10})`,
      chapterHref: 'chapter.xhtml',
      sectionIndex: 0,
      progress,
    };
    listeners.get('relocated')?.({
      session,
      locator: {
        cfi: `epubcfi(/6/2!/4/2:${progress * 10})`,
        chapterHref: 'chapter.xhtml',
        sectionIndex: 0,
        progress,
      },
      pageProgress: null,
      cause: source === 'user' ? { source, action: 'next', intentId: randomUUID() } : { source },
    });
  };
  return { engine: value as unknown as ReaderEngine, value, emit, options: () => options };
}
const callbacks = () => ({
  ready: vi.fn(),
  relocated: vi.fn(),
  saved: vi.fn(),
  error: vi.fn(),
  selection: vi.fn(),
  link: vi.fn(),
});
function deferred() {
  let resolve!: () => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
it('freezes new reader inputs during an update while an accepted save still drains', async () => {
  const mock = fakeEngine(),
    cb = callbacks(),
    controller = new ReaderController(db, () => mock.engine, cb),
    pending = deferred();
  vi.spyOn(LocalReadingService.prototype, 'commitUserProgress').mockImplementationOnce(
    () => pending.promise,
  );
  await controller.openBook(book.id, {} as HTMLElement);
  const preferencesBefore = await db.preferences.get('reader');
  mock.emit('user', 0.2);
  setAppUpdatePreparing(true);
  try {
    await controller.next();
    await controller.previous();
    await controller.goToHref('chapter.xhtml');
    await controller.goToProgress(0.8);
    expect(mock.value.next).not.toHaveBeenCalled();
    expect(mock.value.previous).not.toHaveBeenCalled();
    expect(mock.value.goToHref).not.toHaveBeenCalled();
    expect(mock.value.goToProgress).not.toHaveBeenCalled();
    await expect(controller.updatePreferences({ fontSize: 32 })).rejects.toThrow('应用正在更新');
    expect(await db.preferences.get('reader')).toEqual(preferencesBefore);
    pending.resolve();
    await controller.flush();
    expect(cb.saved).toHaveBeenLastCalledWith('saved');
    expect(canApplyUpdate()).toBe(true);
    setAppUpdatePreparing(false);
    await controller.next();
    expect(mock.value.next).toHaveBeenCalledOnce();
  } finally {
    setAppUpdatePreparing(false);
    pending.resolve();
    await controller.close();
  }
});
it('keeps navigation protected until every queued progress write has settled', async () => {
  const mock = fakeEngine(),
    cb = callbacks(),
    controller = new ReaderController(db, () => mock.engine, cb);
  const first = deferred(),
    second = deferred();
  const write = vi
    .spyOn(LocalReadingService.prototype, 'commitUserProgress')
    .mockImplementationOnce(() => first.promise)
    .mockImplementationOnce(() => second.promise);
  await controller.openBook(book.id, {} as HTMLElement);
  try {
    mock.emit('user', 0.6);
    mock.emit('user', 0.3); // Going back is the latest intent, not the largest fraction.
    first.resolve();
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(cb.saved).toHaveBeenLastCalledWith('saving');
    expect(canApplyUpdate()).toBe(false);
    second.reject(new Error('QuotaExceededError'));
    await controller.flush();
    expect(cb.saved).toHaveBeenLastCalledWith('failed');
    expect(controller.getUnsavedProgress()?.locator.progress).toBe(0.3);
    expect(cb.error).toHaveBeenCalledOnce();
  } finally {
    first.resolve();
    second.resolve();
    await controller.flush();
    controller.acknowledgeUnsavedProgress();
    await controller.close();
  }
});
it('waits for accepted progress writes before closing and restores their final position on reopen', async () => {
  const first = fakeEngine(),
    second = fakeEngine(),
    firstController = new ReaderController(db, () => first.engine, callbacks()),
    secondController = new ReaderController(db, () => second.engine, callbacks());
  const pending = deferred();
  const original = LocalReadingService.prototype.commitUserProgress;
  const write = vi
    .spyOn(LocalReadingService.prototype, 'commitUserProgress')
    .mockImplementationOnce(async function (this: LocalReadingService, value) {
      await pending.promise;
      return original.call(this, value);
    });
  await firstController.openBook(book.id, {} as HTMLElement);
  first.emit('user', 0.7);
  await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
  let closed = false;
  const closing = firstController.close().then(() => {
    closed = true;
  });
  const opening = secondController.openBook(book.id, {} as HTMLElement);
  try {
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(closed).toBe(false);
    expect(second.value.open).not.toHaveBeenCalled();
    pending.resolve();
    await Promise.all([closing, opening]);
    expect(second.options().initialLocator?.progress).toBe(0.7);
    expect(canApplyUpdate()).toBe(true);
  } finally {
    pending.resolve();
    await Promise.all([closing, opening]);
    await secondController.close();
  }
});
it.each(['retry', 'acknowledge'] as const)(
  'transfers a late failed save to a reopened book and clears its original update blocker on %s',
  async (recovery) => {
    const first = fakeEngine(),
      second = fakeEngine(),
      firstController = new ReaderController(db, () => first.engine, callbacks()),
      cb = callbacks(),
      secondController = new ReaderController(db, () => second.engine, cb);
    const pending = deferred();
    const write = vi
      .spyOn(LocalReadingService.prototype, 'commitUserProgress')
      .mockImplementationOnce(() => pending.promise);
    await firstController.openBook(book.id, {} as HTMLElement);
    first.emit('user', 0.45);
    await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
    const closing = firstController.close();
    pending.reject(new Error('QuotaExceededError'));
    await closing;
    await firstController.flush();
    await secondController.openBook(book.id, {} as HTMLElement);
    try {
      expect(cb.saved).toHaveBeenLastCalledWith('failed');
      expect(secondController.getUnsavedProgress()?.locator.progress).toBe(0.45);
      expect(canApplyUpdate()).toBe(false);
      if (recovery === 'retry') {
        secondController.retrySave();
        await secondController.flush();
        expect((await db.readingStates.get(book.id))?.effective?.progress).toBe(0.45);
        expect(cb.saved).toHaveBeenLastCalledWith('saved');
      } else secondController.acknowledgeUnsavedProgress();
      expect(secondController.getUnsavedProgress()).toBeNull();
      expect(canApplyUpdate()).toBe(true);
    } finally {
      firstController.acknowledgeUnsavedProgress();
      secondController.acknowledgeUnsavedProgress();
      await secondController.close();
    }
  },
);
it('does not let a retired controller acknowledge a newer failure after the book reopens', async () => {
  const first = fakeEngine(),
    second = fakeEngine(),
    firstController = new ReaderController(db, () => first.engine, callbacks()),
    secondController = new ReaderController(db, () => second.engine, callbacks());
  vi.spyOn(LocalReadingService.prototype, 'commitUserProgress').mockRejectedValue(
    new Error('QuotaExceededError'),
  );
  await firstController.openBook(book.id, {} as HTMLElement);
  first.emit('user', 0.2);
  await firstController.flush();
  await firstController.close();
  await secondController.openBook(book.id, {} as HTMLElement);
  second.emit('user', 0.8);
  await secondController.flush();
  try {
    firstController.acknowledgeUnsavedProgress();
    expect(secondController.getUnsavedProgress()?.locator.progress).toBe(0.8);
    expect(canApplyUpdate()).toBe(false);
    secondController.acknowledgeUnsavedProgress();
    expect(canApplyUpdate()).toBe(true);
  } finally {
    secondController.acknowledgeUnsavedProgress();
    await secondController.close();
  }
});
it('filters initialization, layout and stale session events and commits explicit progress atomically', async () => {
  const mock = fakeEngine(),
    cb = callbacks();
  const controller = new ReaderController(db, () => mock.engine, cb);
  await controller.openBook(book.id, {} as HTMLElement);
  expect(mock.options().initialLocator).toBeNull();
  mock.emit('initialization', 0);
  mock.emit('layout', 0.2);
  mock.emit('user', 0.7, { sessionId: randomUUID(), bookId: book.id });
  await controller.flush();
  expect(await db.mutations.count()).toBe(0);
  mock.emit('user', 0.5);
  await controller.flush();
  expect((await db.readingStates.get(book.id))?.effective?.progress).toBe(0.5);
  expect(await db.mutations.count()).toBe(1);
  expect(cb.saved).toHaveBeenLastCalledWith('saved');
  await controller.close();
  mock.emit('user', 0.9);
  await controller.flush();
  expect((await db.readingStates.get(book.id))?.effective?.progress).toBe(0.5);
});
it('reports failed saves, retains a retry candidate, and does not claim persistence', async () => {
  const mock = fakeEngine(),
    cb = callbacks(),
    controller = new ReaderController(db, () => mock.engine, cb);
  await controller.openBook(book.id, {} as HTMLElement);
  const put = vi.spyOn(db.mutations, 'put').mockRejectedValueOnce(new Error('QuotaExceededError'));
  mock.emit('user', 0.4);
  await controller.flush();
  expect(cb.saved).toHaveBeenLastCalledWith('failed');
  expect(await db.readingStates.get(book.id)).toBeUndefined();
  expect(controller.getUnsavedProgress()?.locator.progress).toBe(0.4);
  put.mockRestore();
  controller.retrySave();
  await controller.flush();
  expect(cb.saved).toHaveBeenLastCalledWith('saved');
  expect(await db.mutations.count()).toBe(1);
  await controller.close();
});
it('late source resolution cannot mount an old session after a newer open or close', async () => {
  let release!: () => void;
  const original = BookSourceRepository.prototype.resolve;
  const resolve = vi
    .spyOn(BookSourceRepository.prototype, 'resolve')
    .mockImplementationOnce(async function (this: BookSourceRepository, id) {
      await new Promise<void>((done) => {
        release = done;
      });
      return original.call(this, id);
    });
  const first = fakeEngine(),
    second = fakeEngine(),
    mocks = [first, second];
  const controller = new ReaderController(db, () => mocks.shift()!.engine, callbacks());
  const opening = controller.openBook(book.id, {} as HTMLElement);
  await vi.waitFor(() => expect(resolve).toHaveBeenCalledTimes(1));
  await controller.openBook(book.id, {} as HTMLElement);
  release();
  await opening;
  expect(first.value.mount).not.toHaveBeenCalled();
  expect(second.value.mount).toHaveBeenCalledOnce();
  await controller.close();
});
it('rejects incomplete or corrupt downloads without replacing a valid existing copy', async () => {
  const blob = new Blob(['good']);
  await db.bookFiles.put({
    bookId: book.id,
    blob,
    sha256: book.sha256,
    downloadedAt: 1,
    lastAccessedAt: 1,
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('bad!', { status: 200 })),
  );
  await expect(
    new BookSourceRepository(db).download(book.id, new AbortController().signal, () => {}),
  ).rejects.toThrow('校验失败');
  expect((await db.bookFiles.get(book.id))?.downloadedAt).toBe(1);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('go', { status: 206 })),
  );
  await expect(
    new BookSourceRepository(db).download(book.id, new AbortController().signal, () => {}),
  ).rejects.toThrow('下载失败');
  expect((await db.bookFiles.get(book.id))?.downloadedAt).toBe(1);
});
it('merges rapid preference edits without waiting for an earlier font layout or changing reading intents', async () => {
  const mock = fakeEngine(),
    controller = new ReaderController(db, () => mock.engine, callbacks());
  await controller.openBook(book.id, {} as HTMLElement);
  let release!: () => void;
  mock.value.setPreferences.mockImplementationOnce(
    async () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const old = controller.updatePreferences({
    fontFamily: 'app-cjk-serif',
    respectPublisherStyles: false,
  });
  await vi.waitFor(() => expect(mock.value.setPreferences).toHaveBeenCalledTimes(1));
  await Promise.all([
    controller.updatePreferences({ fontSize: 28 }),
    controller.updatePreferences({ letterSpacing: 0.5 }),
    controller.updatePreferences({ fontFamily: 'system-serif' }),
  ]);
  expect((await db.preferences.get('reader'))?.value).toMatchObject({
    fontSize: 28,
    letterSpacing: 0.5,
    fontFamily: 'system-serif',
    respectPublisherStyles: false,
  });
  expect(mock.value.setPreferences).toHaveBeenLastCalledWith(
    expect.objectContaining({ fontFamily: 'system-serif', fontSize: 28, letterSpacing: 0.5 }),
  );
  release();
  await old;
  expect(await db.mutations.count()).toBe(0);
  await controller.close();
});
it('does not apply a failed preference write, and restores an unknown stored font safely', async () => {
  await db.preferences.put({
    key: 'reader',
    value: { ...DEFAULT_READER_PREFERENCES, fontFamily: 'retired-font', fontSize: 24 },
  });
  const mock = fakeEngine(),
    controller = new ReaderController(db, () => mock.engine, callbacks());
  await controller.openBook(book.id, {} as HTMLElement);
  expect(mock.options().preferences).toMatchObject({ fontFamily: 'system-serif', fontSize: 24 });
  vi.spyOn(db.preferences, 'put').mockRejectedValueOnce(new Error('QuotaExceededError'));
  await expect(controller.updatePreferences({ fontSize: 40 })).rejects.toThrow(
    'QuotaExceededError',
  );
  expect(mock.value.setPreferences).not.toHaveBeenCalled();
  await controller.updatePreferences({ theme: 'sepia' });
  expect((await db.preferences.get('reader'))?.value).toMatchObject({
    fontSize: 24,
    theme: 'sepia',
    fontFamily: 'system-serif',
  });
  expect(await db.mutations.count()).toBe(0);
  await controller.close();
});

it('keeps every search-preview relocation out of progress until origin restoration finishes', async () => {
  const mock = fakeEngine(),
    cb = callbacks();
  const controller = new ReaderController(db, () => mock.engine, cb);
  await controller.openBook(book.id, {} as HTMLElement);
  mock.emit('user', 0.2);
  await controller.flush();
  const before = await db.readingStates.get(book.id);
  const origin = mock.value.getCurrentLocator();
  const hit = {
    id: 'hit',
    cfi: 'epubcfi(/6/2!/4/2:8)',
    chapterHref: 'chapter.xhtml',
    excerpt: '找到',
    before: '',
    match: '找到',
    after: '',
  };
  await controller.goToSearchHit(hit);
  mock.emit('user', 0.8);
  mock.emit('user', 0.9); // Scroll/page-turn events bypass the search button.
  await controller.flush();
  expect(await db.readingStates.get(book.id)).toEqual(before);
  expect(cb.relocated).toHaveBeenCalledTimes(3);
  const restoring = deferred();
  mock.value.goTo.mockImplementationOnce(() => restoring.promise);
  const ending = controller.endSearchPreview();
  expect(mock.value.goTo).toHaveBeenCalledWith(origin, { source: 'restore' });
  mock.emit('user', 0.7);
  mock.emit('restore', 0.2);
  await controller.flush();
  expect(await db.readingStates.get(book.id)).toEqual(before);
  restoring.resolve();
  await ending;
  mock.emit('user', 0.3);
  await controller.flush();
  expect((await db.readingStates.get(book.id))?.effective?.progress).toBe(0.3);
  await controller.close();
});

it('preserves the saved position when closing a book during search preview or retrying a failed return', async () => {
  const mock = fakeEngine(),
    controller = new ReaderController(db, () => mock.engine, callbacks());
  await controller.openBook(book.id, {} as HTMLElement);
  mock.emit('user', 0.2);
  await controller.flush();
  const before = await db.readingStates.get(book.id);
  await controller.goToSearchHit({
    id: 'hit',
    cfi: 'epubcfi(/6/2!/4/2:8)',
    chapterHref: 'chapter.xhtml',
    excerpt: '找到',
    before: '',
    match: '找到',
    after: '',
  });
  mock.emit('user', 0.8);
  mock.value.goTo.mockRejectedValueOnce(new Error('restore failed'));
  await expect(controller.endSearchPreview()).rejects.toThrow('restore failed');
  mock.emit('user', 0.9);
  await controller.close();
  expect(await db.readingStates.get(book.id)).toEqual(before);
  await controller.openBook(book.id, {} as HTMLElement);
  expect(mock.options().initialLocator?.progress).toBe(0.2);
  mock.emit('user', 0.3);
  await controller.flush();
  expect((await db.readingStates.get(book.id))?.effective?.progress).toBe(0.3);
  await controller.close();
});
