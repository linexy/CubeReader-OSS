import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { DEFAULT_READER_PREFERENCES, type Book } from '../../packages/shared/src';
import { ReaderDatabase } from '../../apps/web/src/db/database';
import { LocalLibraryRepository } from '../../apps/web/src/db/repositories/LibraryRepository';
import { BookSourceRepository } from '../../apps/web/src/reader/BookSourceRepository';
import { FoliateReaderEngine } from '../../apps/web/src/reader/engine/FoliateReaderEngine';
import type { ReaderBookSource } from '../../apps/web/src/reader/engine/types';
import { makeBook } from '../../vendor/foliate-js/view.js';

// Stop at the parser boundary: this measures the real resolve -> engine integrity path
// without counting the ZIP parser's independent reads or needing a rendered iframe.
vi.mock('../../vendor/foliate-js/view.js', () => ({ makeBook: vi.fn() }));

let db: ReaderDatabase, book: Book, repository: BookSourceRepository;
const parserReached = new Error('parser reached');
const content = new Uint8Array(16 * 1024 * 1024);
content.set([80, 75, 3, 4]);

beforeEach(async () => {
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('document', { createElement: () => new EventTarget() });
  vi.stubGlobal('location', {
    href: 'https://reader.example.test/',
    origin: 'https://reader.example.test',
  });
  vi.mocked(makeBook).mockReset().mockRejectedValue(parserReached);
  db = new ReaderDatabase(`reader-integrity-${randomUUID()}`);
  await db.initialize();
  repository = new BookSourceRepository(db);
  book = {
    id: randomUUID(),
    sha256: createHash('sha256').update(content).digest('hex'),
    title: 'Integrity fixture',
    author: null,
    language: null,
    identifier: null,
    publisher: null,
    fileSize: content.byteLength,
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
      syncEpoch: randomUUID(),
      serverHeadSeq: 1,
      books: [book],
      readingStates: [],
      annotations: [],
      recoveryItems: [],
    },
    await library.context(),
  );
  await db.bookFiles.put({
    bookId: book.id,
    blob: new Blob([content]),
    sha256: book.sha256,
    downloadId: randomUUID(),
    downloadedAt: 1,
    lastAccessedAt: 1,
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  db.close();
  await db.delete();
});

const open = (source: ReaderBookSource, signal = new AbortController().signal) =>
  new FoliateReaderEngine().open(source, {
    session: { sessionId: randomUUID(), bookId: book.id },
    initialLocator: null,
    preferences: DEFAULT_READER_PREFERENCES,
    signal,
  });

describe('EPUB integrity at the engine boundary', () => {
  it('reads and hashes a 16 MiB local EPUB once from resolution through the parser boundary', async () => {
    const reads = vi.spyOn(Blob.prototype, 'arrayBuffer');
    const digests = vi.spyOn(crypto.subtle, 'digest');
    const source = await repository.resolve(book.id);
    await expect(open(source)).rejects.toBe(parserReached);
    expect(makeBook).toHaveBeenCalled();
    expect(reads.mock.contexts.map((blob) => (blob instanceof Blob ? blob.size : null))).toEqual([
      content.byteLength,
    ]);
    expect(digests.mock.calls.map(([, bytes]) => bytes.byteLength)).toEqual([content.byteLength]);
  });

  it('checks again on a later open instead of trusting persisted download metadata', async () => {
    const digests = vi.spyOn(crypto.subtle, 'digest');
    await expect(open(await repository.resolve(book.id))).rejects.toBe(parserReached);
    await expect(open(await repository.resolve(book.id))).rejects.toBe(parserReached);
    expect(digests).toHaveBeenCalledTimes(2);
  });

  it.each(['external', 'replaced', 'cloned'] as const)(
    'fully verifies a %s Blob even if the source claims to be verified',
    async (kind) => {
      const resolved = await repository.resolve(book.id);
      if (resolved.kind !== 'local') throw new Error('Expected the downloaded source');
      const blob =
        kind === 'cloned'
          ? structuredClone(resolved.blob)
          : new Blob([kind === 'external' ? content : new Uint8Array(content.byteLength)]);
      const digests = vi.spyOn(crypto.subtle, 'digest');
      const supplied = { ...resolved, blob, verified: true };
      if (kind === 'replaced') {
        await expect(open(supplied)).rejects.toThrow('EPUB 校验失败');
        expect(makeBook).not.toHaveBeenCalled();
      } else {
        await expect(open(supplied)).rejects.toBe(parserReached);
        expect(makeBook).toHaveBeenCalledOnce();
      }
      expect(digests).toHaveBeenCalledOnce();
    },
  );

  it('binds the cached digest to the expected SHA instead of a truthy verification flag', async () => {
    const source = await repository.resolve(book.id);
    await expect(open({ ...source, sha256: '0'.repeat(64) })).rejects.toThrow('EPUB 校验失败');
    expect(makeBook).not.toHaveBeenCalled();
  });

  it.each(['valid', 'corrupt'] as const)(
    'fully verifies a %s remote response before the parser boundary',
    async (kind) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(
          async () => new Response(kind === 'valid' ? content : new Uint8Array(content.byteLength)),
        ),
      );
      const digests = vi.spyOn(crypto.subtle, 'digest');
      const opened = open({
        bookId: book.id,
        sha256: book.sha256,
        kind: 'remote',
        url: `/api/v1/books/${book.id}/file`,
      });
      if (kind === 'valid') {
        await expect(opened).rejects.toBe(parserReached);
        expect(makeBook).toHaveBeenCalledOnce();
      } else {
        await expect(opened).rejects.toThrow('EPUB 校验失败');
        expect(makeBook).not.toHaveBeenCalled();
      }
      expect(digests).toHaveBeenCalledOnce();
    },
  );

  it('honors cancellation even when the local Blob was already verified', async () => {
    const source = await repository.resolve(book.id);
    const abort = new AbortController();
    abort.abort();
    await expect(open(source, abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(makeBook).not.toHaveBeenCalled();
  });
});
