import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Book } from '../../packages/shared/src';
import { ReaderDatabase } from '../../apps/web/src/db/database';
import { CoverRepository } from '../../apps/web/src/db/repositories/CoverRepository';
import { LocalLibraryRepository } from '../../apps/web/src/db/repositories/LibraryRepository';
import type { CachedBookCover } from '../../apps/web/src/db/schema';

let db: ReaderDatabase;
let book: Book;
const image = new Blob(['a cover image'], { type: 'image/webp' });
const online = { allowNetwork: true };
const offline = { allowNetwork: false };

function record(input = book, blob = image): CachedBookCover {
  return {
    bookId: input.id,
    sha256: input.sha256,
    blob,
    cacheId: randomUUID(),
    cachedAt: 1,
  };
}

function deferredResponse() {
  let respond!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => {
    respond = resolve;
  });
  const fetch = vi.fn(() => response);
  vi.stubGlobal('fetch', fetch);
  return { respond, fetch };
}

beforeEach(async () => {
  db = new ReaderDatabase(`cover-cache-${randomUUID()}`);
  await db.initialize();
  book = {
    id: randomUUID(),
    sha256: 'a'.repeat(64),
    title: '重新打开的书架',
    author: 'CubeReader',
    language: 'zh-CN',
    identifier: null,
    publisher: null,
    fileSize: 4,
    hasCover: true,
    coverMediaType: 'image/webp',
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
  };
  await db.books.put(book);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(image)),
  );
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  db.close();
  await db.delete();
});

describe('persistent book covers', () => {
  it('reopens the database and shows a saved cover offline without authenticating or fetching', async () => {
    const first = await new CoverRepository(db).load(book, online);
    expect(await first?.record.blob.text()).toBe(await image.text());
    const name = db.name;
    db.close();
    db = new ReaderDatabase(name);
    await db.open();
    const fetch = vi.fn(async () => {
      throw new Error('offline');
    });
    vi.stubGlobal('fetch', fetch);

    const reopened = await new CoverRepository(db).load(book, offline);

    expect(await reopened?.record.blob.text()).toBe(await image.text());
    expect(reopened?.fromCache).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('uses the saved cover in a new repository instance before any network request', async () => {
    const first = await new CoverRepository(db).load(book, online);
    const second = await new CoverRepository(db).load(book, online);

    expect(await first?.record.blob.text()).toBe(await image.text());
    expect(await second?.record.blob.text()).toBe(await image.text());
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('shares one missing-cover request between concurrent consumers', async () => {
    const repository = new CoverRepository(db);
    const [first, second] = await Promise.all([
      repository.load(book, online),
      repository.load(book, online),
    ]);

    expect(await first?.record.blob.text()).toBe(await image.text());
    expect(await second?.record.blob.text()).toBe(await image.text());
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('does not start a request for an uncached cover while offline or logged out', async () => {
    expect(await new CoverRepository(db).load(book, offline)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps displaying a fetched image when IndexedDB cannot save it', async () => {
    vi.spyOn(db.bookCovers, 'put').mockRejectedValueOnce(
      new DOMException('Storage full', 'QuotaExceededError'),
    );

    const loaded = await new CoverRepository(db).load(book, online);

    expect(await loaded?.record.blob.text()).toBe(await image.text());
    expect(loaded?.fromCache).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await db.bookCovers.count()).toBe(0);
  });

  it('falls back to the network when reading the optional image cache fails', async () => {
    vi.spyOn(db.bookCovers, 'get').mockRejectedValueOnce(new Error('Unreadable cache store'));

    const loaded = await new CoverRepository(db).load(book, online);

    expect(await loaded?.record.blob.text()).toBe(await image.text());
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['missing Blob', { not: 'an image Blob' } as unknown as Blob],
    ['empty Blob', new Blob([], { type: 'image/webp' })],
    ['wrong content type', new Blob(['not an image'], { type: 'text/html' })],
  ])('replaces a damaged record with %s without breaking online display', async (_label, blob) => {
    const damaged = record(book, blob);
    await db.bookCovers.put(damaged);

    const loaded = await new CoverRepository(db).load(book, online);

    expect(await loaded?.record.blob.text()).toBe(await image.text());
    expect(loaded?.record.cacheId).not.toBe(damaged.cacheId);
    expect((await db.bookCovers.get([book.id, book.sha256]))?.cacheId).toBe(loaded?.record.cacheId);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('discards a saved Blob that can no longer be read and fetches a usable replacement', async () => {
    const damaged = record();
    await db.bookCovers.put(damaged);
    vi.spyOn(damaged.blob, 'arrayBuffer').mockRejectedValueOnce(new Error('Blob unavailable'));
    vi.spyOn(db.bookCovers, 'get').mockResolvedValueOnce(damaged);

    const loaded = await new CoverRepository(db).load(book, online);

    expect(await loaded?.record.blob.text()).toBe(await image.text());
    expect(loaded?.record.cacheId).not.toBe(damaged.cacheId);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('never reuses the previous file hash and removes it after saving the replacement', async () => {
    const repository = new CoverRepository(db);
    const first = await repository.load(book, online);
    const replacement = { ...book, sha256: 'b'.repeat(64), revision: 2 };
    await db.books.put(replacement);

    expect(await repository.load(book, online)).toBeNull();
    expect(await repository.load(replacement, offline)).toBeNull();
    const second = await repository.load(replacement, online);

    expect(second?.record.sha256).toBe(replacement.sha256);
    expect(second?.record.cacheId).not.toBe(first?.record.cacheId);
    expect(await db.bookCovers.get([book.id, book.sha256])).toBeUndefined();
    expect(await db.bookCovers.count()).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each(['deleted', 'replaced', 'cover removed'] as const)(
    'does not let a late response repopulate a book that was %s',
    async (change) => {
      const pending = deferredResponse();
      const opening = new CoverRepository(db).load(book, online);
      await vi.waitFor(() => expect(pending.fetch).toHaveBeenCalledTimes(1));
      const current = {
        ...book,
        deletedAt: change === 'deleted' ? 10 : null,
        sha256: change === 'replaced' ? 'b'.repeat(64) : book.sha256,
        hasCover: change !== 'cover removed',
      };
      await db.books.put(current);
      const replacement = change === 'replaced' ? record(current) : null;
      if (replacement) await db.bookCovers.put(replacement);
      pending.respond(new Response(image));

      expect(await opening).toBeNull();
      expect(await db.bookCovers.toArray()).toEqual(replacement ? [replacement] : []);
    },
  );

  it('ignores a late decode failure for an image already replaced in the cache', async () => {
    const repository = new CoverRepository(db);
    const loaded = await repository.load(book, online);
    const replacement = record();
    await db.bookCovers.put(replacement);

    await repository.invalidate(book, loaded!.record.cacheId);
    expect((await db.bookCovers.get([book.id, book.sha256]))?.cacheId).toBe(replacement.cacheId);
    await repository.invalidate(book, replacement.cacheId);
    expect(await db.bookCovers.get([book.id, book.sha256])).toBeUndefined();
  });

  it('allows one consumer to cancel while another still needs the same cover', async () => {
    const pending = deferredResponse();
    const repository = new CoverRepository(db);
    const controller = new AbortController();
    const first = repository.load(book, { ...online, signal: controller.signal });
    const second = repository.load(book, online);
    const cancelled = expect(first).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(pending.fetch).toHaveBeenCalledTimes(1));
    controller.abort();
    await cancelled;
    pending.respond(new Response(image));

    expect(await (await second)?.record.blob.text()).toBe(await image.text());
    expect(await db.bookCovers.count()).toBe(1);
    expect(pending.fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    new Response(image, { status: 401 }),
    new Response(image, { status: 206 }),
    new Response('', { headers: { 'content-type': 'image/webp' } }),
    new Response('<html>login</html>', { headers: { 'content-type': 'text/html' } }),
    new Response(image, { headers: { etag: '"wrong-book-cover"' } }),
  ])(
    'does not persist an unsuccessful, partial, empty, or mismatched response %#',
    async (response) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => response),
      );

      await expect(new CoverRepository(db).load(book, online)).rejects.toThrow('封面暂不可用');
      expect(await db.bookCovers.count()).toBe(0);
    },
  );

  it('prunes deleted, replaced and missing covers while retaining current images', async () => {
    const removed = { ...book, id: randomUUID(), hasCover: false };
    const deleted = { ...book, id: randomUUID(), deletedAt: 10 };
    const missing = { ...book, id: randomUUID() };
    await db.books.bulkPut([removed, deleted]);
    const good = record();
    await db.bookCovers.bulkPut([
      good,
      record({ ...book, sha256: 'b'.repeat(64) }),
      record(removed),
      record(deleted),
      record(missing),
    ]);
    const repository = new CoverRepository(db);

    await repository.prune();

    expect(await db.bookCovers.toArray()).toEqual([good]);
    expect(await repository.load({ ...deleted, deletedAt: null }, online)).toBeNull();
    expect(await repository.load({ ...removed, hasCover: true }, online)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('excludes image binary records from the device record export', async () => {
    await new CoverRepository(db).load(book, online);
    expect(await db.bookCovers.count()).toBe(1);

    const exported = JSON.parse(await new LocalLibraryRepository(db).exportRecords());

    expect(exported.data.books).toEqual([book]);
    expect(exported.data).not.toHaveProperty('bookCovers');
    expect(exported.data).not.toHaveProperty('bookFiles');
  });
});
