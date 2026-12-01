import type { Book } from '@cubereader/shared';
import type { ReaderDatabase } from '../database';
import type { CachedBookCover } from '../schema';

interface LoadedCover {
  record: CachedBookCover;
  fromCache: boolean;
}
interface CoverRequest {
  promise: Promise<LoadedCover | null>;
  controller: AbortController;
  consumers: number;
}

function matches(book: Book | undefined, requested: Book): boolean {
  return !!book && book.deletedAt === null && book.hasCover && book.sha256 === requested.sha256;
}

function validRecord(record: CachedBookCover, book: Book): boolean {
  return (
    record.bookId === book.id &&
    record.sha256 === book.sha256 &&
    typeof record.cacheId === 'string' &&
    record.blob instanceof Blob &&
    record.blob.size > 0 &&
    record.blob.type === book.coverMediaType
  );
}

function observe(request: CoverRequest, signal?: AbortSignal): Promise<LoadedCover | null> {
  signal?.throwIfAborted();
  request.consumers++;
  let onAbort: (() => void) | undefined;
  const result = signal
    ? Promise.race([
        request.promise,
        new Promise<never>((_, reject) => {
          onAbort = () => reject(signal.reason);
          signal.addEventListener('abort', onAbort, { once: true });
        }),
      ])
    : request.promise;
  return result.finally(() => {
    if (onAbort) signal?.removeEventListener('abort', onAbort);
    if (--request.consumers === 0) request.controller.abort();
  });
}

export class CoverRepository {
  private requests = new Map<string, CoverRequest>();
  constructor(private readonly db: ReaderDatabase) {}

  async load(
    book: Book,
    { allowNetwork, signal }: { allowNetwork: boolean; signal?: AbortSignal },
  ): Promise<LoadedCover | null> {
    signal?.throwIfAborted();
    if (!book.hasCover || book.deletedAt !== null) return null;
    if (!(await this.isCurrent(book))) return null;
    const cached = await this.read(book, signal);
    signal?.throwIfAborted();
    if (cached) return { record: cached, fromCache: true };
    if (!allowNetwork) return null;
    const key = JSON.stringify([book.id, book.sha256]);
    let request = this.requests.get(key);
    if (!request || request.controller.signal.aborted) {
      const controller = new AbortController();
      request = {
        promise: this.fetchCover(book, controller.signal),
        controller,
        consumers: 0,
      };
      this.requests.set(key, request);
      const current = request;
      const cleanup = () => {
        if (this.requests.get(key) === current) this.requests.delete(key);
      };
      void request.promise.then(cleanup, cleanup);
    }
    return observe(request, signal);
  }

  private async isCurrent(book: Book): Promise<boolean> {
    return matches(await this.db.books.get(book.id), book);
  }

  private async read(book: Book, signal?: AbortSignal): Promise<CachedBookCover | null> {
    let record: CachedBookCover | undefined;
    try {
      record = await this.db.bookCovers.get([book.id, book.sha256]);
      if (!record) return null;
      if (!validRecord(record, book)) throw new Error('无效的本地封面');
      // Materialize the small image before a later cleanup can invalidate WebKit's IDB Blob.
      const bytes = await record.blob.arrayBuffer();
      if (bytes.byteLength !== record.blob.size) throw new Error('本地封面不完整');
      signal?.throwIfAborted();
      return { ...record, blob: new Blob([bytes], { type: record.blob.type }) };
    } catch {
      signal?.throwIfAborted();
      if (record) await this.invalidate(book, record.cacheId);
      return null;
    }
  }

  async invalidate(book: Book, cacheId: string): Promise<void> {
    // The cover is disposable; failed cache maintenance must not hide an online image.
    await this.db
      .transaction('rw', this.db.bookCovers, async () => {
        const key: [string, string] = [book.id, book.sha256];
        if ((await this.db.bookCovers.get(key))?.cacheId === cacheId)
          await this.db.bookCovers.delete(key);
      })
      .catch(() => {});
  }

  async prune(): Promise<void> {
    await this.db.transaction('rw', [this.db.books, this.db.bookCovers], async () => {
      const books = new Map((await this.db.books.toArray()).map((book) => [book.id, book]));
      // Keys suffice: never read every image Blob during background cleanup.
      const keys = await this.db.bookCovers.toCollection().primaryKeys();
      const stale = keys.filter(([id, sha256]) => {
        const book = books.get(id);
        return !book || book.deletedAt !== null || !book.hasCover || book.sha256 !== sha256;
      });
      await this.db.bookCovers.bulkDelete(stale);
    });
  }

  private async fetchCover(book: Book, signal: AbortSignal): Promise<LoadedCover | null> {
    const response = await fetch(`/api/v1/books/${encodeURIComponent(book.id)}/cover`, {
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    });
    const etag = response.headers.get('etag');
    if (response.status !== 200 || (etag && etag.replace(/^W\//, '') !== `"${book.sha256}-cover"`))
      throw new Error('封面暂不可用');
    const blob = await response.blob();
    signal.throwIfAborted();
    if (!blob.size || blob.type !== book.coverMediaType) throw new Error('封面暂不可用');
    const record: CachedBookCover = {
      bookId: book.id,
      sha256: book.sha256,
      blob,
      cacheId: crypto.randomUUID(),
      cachedAt: Date.now(),
    };
    let current: boolean;
    try {
      current = await this.db.transaction('rw', [this.db.books, this.db.bookCovers], async () => {
        signal.throwIfAborted();
        if (!(await this.isCurrent(book))) return false;
        await this.db.bookCovers.put(record);
        const previous = await this.db.bookCovers.where('bookId').equals(book.id).primaryKeys();
        await this.db.bookCovers.bulkDelete(
          previous.filter(([, sha256]) => sha256 !== book.sha256),
        );
        return true;
      });
    } catch {
      signal.throwIfAborted();
      // Quota and cache write failures still allow this session to show the fetched image.
      current = await this.isCurrent(book);
    }
    signal.throwIfAborted();
    return current ? { record, fromCache: false } : null;
  }
}
