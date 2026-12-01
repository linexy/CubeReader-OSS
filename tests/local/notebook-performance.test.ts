import 'fake-indexeddb/auto';
import { liveQuery } from '../../apps/web/node_modules/dexie';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AnnotationValue, Book } from '../../packages/shared/src';
import { ReaderDatabase } from '../../apps/web/src/db/database';
import { LocalLibraryRepository } from '../../apps/web/src/db/repositories/LibraryRepository';
import {
  NotebookRepository,
  summarizeNotebook,
} from '../../apps/web/src/db/repositories/NotebookRepository';
import { LocalReadingService } from '../../apps/web/src/local/LocalReadingService';
import { LocalAnnotationService } from '../../apps/web/src/local/LocalAnnotationService';
import { anchorFingerprint, anchorInput } from '../../apps/web/src/reader/anchors';
import { ENGINE_VERSION, TRANSFORM_VERSION } from '../../apps/web/src/reader/engine/versions';

let db: ReaderDatabase, book: Book, repository: NotebookRepository;
let values: AnnotationValue[];
beforeEach(async () => {
  db = new ReaderDatabase(`notebook-performance-${crypto.randomUUID()}`);
  await db.initialize();
  book = {
    id: crypto.randomUUID(),
    sha256: 'a'.repeat(64),
    title: '批注查询回归',
    author: null,
    language: null,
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
  const library = new LocalLibraryRepository(db);
  await library.installBootstrap(
    {
      protocolVersion: 1,
      syncEpoch: crypto.randomUUID(),
      serverHeadSeq: 1,
      books: [book],
      annotations: [],
      readingStates: [],
      recoveryItems: [],
    },
    await library.context(),
  );
  values = Array.from({ length: 500 }, (_, index) => ({
    id: crypto.randomUUID(),
    bookId: book.id,
    kind: 'highlight',
    color: '#e5b756',
    cfi: `epubcfi(/6/2!/4/2,/1:${index},/1:${index + 8})`,
    chapterHref: 'chapter.xhtml',
    quoteExact: `原文 ${index}`,
    quotePrefix: null,
    quoteSuffix: null,
    note: null,
    createdAt: index,
    deletedAt: null,
  }));
  await db.annotations.bulkPut(
    values.map((value) => ({
      id: value.id,
      bookId: book.id,
      canonical: null,
      effective: value,
      deletedAt: null,
    })),
  );
  await db.anchorResolutions.bulkPut(
    await Promise.all(
      values.map(async (value) => ({
        key: value.id,
        annotationId: value.id,
        bookId: book.id,
        bookSha256: book.sha256,
        anchorFingerprint: await anchorFingerprint(anchorInput(value)),
        engineVersion: ENGINE_VERSION,
        transformVersion: TRANSFORM_VERSION,
        result: {
          status: 'resolved' as const,
          resolvedCfi: value.cfi,
          chapterHref: value.chapterHref,
        },
        checkedAt: 1,
      })),
    ),
  );
  repository = new NotebookRepository(db);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete();
});

it('aggregates the notebook overview in one pass over reading history while retaining book and note counts', () => {
  const books = Array.from({ length: 500 }, () => ({ ...book, id: crypto.randomUUID() }));
  const notes = values.map((value, index) => ({
    id: value.id,
    bookId: books[index]!.id,
    canonical: null,
    effective: { ...value, bookId: books[index]!.id },
    deletedAt: null,
  }));
  let timeReads = 0;
  const time = Array.from({ length: 36_000 }, (_, index) => ({
    get bookId() {
      timeReads++;
      return books[index % books.length]!.id;
    },
    durationMs: 1000,
    startedAt: index * 1000,
  }));
  const states = books.slice(0, 2).map((book, index) => ({
    bookId: book.id,
    canonical: null,
    effective: {
      bookId: book.id,
      cfi: 'epubcfi(/6/2!/4/2)',
      chapterHref: null,
      sectionIndex: 0,
      progress: index === 0 ? 0.2 : 1,
      ...(index === 0 ? { finishedAt: 1 } : {}),
    },
    lastLocalActionAt: 1,
  }));
  const summary = summarizeNotebook({ books, notes, states, time });
  expect(summary.grouped).toHaveLength(500);
  expect(summary.noteCount).toBe(500);
  expect(summary.grouped.every((group) => group.count === 1 && group.time === 72_000)).toBe(true);
  expect(timeReads).toBe(36_000);
  expect(summary.grouped[0]?.finished).toBe(true);
  expect(summary.grouped[1]?.finished).toBe(false);
});

it('indexes matching anchors linearly and reuses fingerprints for unchanged notes', async () => {
  const digest = vi.spyOn(crypto.subtle, 'digest');
  let comparisons = 0;
  db.anchorResolutions.hook('reading', (row) => {
    const id = row.annotationId;
    Object.defineProperty(row, 'annotationId', {
      enumerable: true,
      get: () => {
        comparisons++;
        return id;
      },
    });
    return row;
  });
  const first = await repository.view(book.id);
  expect(first.entries.filter((entry) => entry.anchor)).toHaveLength(500);
  expect(comparisons).toBe(500);
  expect(digest).toHaveBeenCalledTimes(500);
  digest.mockClear();
  await db.annotations.update(values[0]!.id, { effective: { ...values[0]!, note: '仅改想法' } });
  expect((await repository.view(book.id)).entries[0]?.value.note).toBe('仅改想法');
  expect(digest).not.toHaveBeenCalled();
  await db.annotations.update(values[0]!.id, {
    effective: { ...values[0]!, quoteExact: '原文身份已变化' },
  });
  expect((await repository.view(book.id)).entries[0]?.anchor).toBeNull();
  expect(digest).toHaveBeenCalledTimes(1);
  await db.books.update(book.id, { sha256: 'b'.repeat(64) });
  expect((await repository.view(book.id)).entries.every((entry) => !entry.anchor)).toBe(true);
  await db.annotations.delete(values[0]!.id);
  expect((await repository.view(book.id)).entries).toHaveLength(499);
});

it('does not rerun the notebook for unrelated reading progress mutations, but does for relevant edits', async () => {
  const runs = vi.fn();
  const subscription = liveQuery(() => repository.view(book.id)).subscribe(runs);
  try {
    await vi.waitFor(() => expect(runs).toHaveBeenCalledTimes(1));
    await new LocalReadingService(db).commitUserProgress({
      bookId: book.id,
      locator: {
        cfi: 'epubcfi(/6/2!/4/2)',
        chapterHref: 'chapter.xhtml',
        sectionIndex: 0,
        progress: 0.4,
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(runs).toHaveBeenCalledTimes(1);
    await new LocalAnnotationService(db).patch(values[0]!.id, { note: '应即时更新' });
    await vi.waitFor(() => expect(runs).toHaveBeenCalledTimes(2));
    expect(runs.mock.calls.at(-1)?.[0].entries[0]?.value.note).toBe('应即时更新');
    await db.anchorResolutions.update(values[0]!.id, { checkedAt: 2, chapterLabel: '新章名' });
    await vi.waitFor(() => expect(runs).toHaveBeenCalledTimes(3));
    expect(runs.mock.calls.at(-1)?.[0].entries[0]?.anchor?.chapterLabel).toBe('新章名');
  } finally {
    subscription.unsubscribe();
  }
});
