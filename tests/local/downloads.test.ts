import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import type { Book } from '../../packages/shared/src';
import type { OfflineBookFile } from '../../apps/web/src/db/schema';
import { ReaderDatabase } from '../../apps/web/src/db/database';
import { LocalLibraryRepository } from '../../apps/web/src/db/repositories/LibraryRepository';
import { LocalReadingService } from '../../apps/web/src/local/LocalReadingService';
import { LocalAnnotationService } from '../../apps/web/src/local/LocalAnnotationService';
import { BookSourceRepository } from '../../apps/web/src/reader/BookSourceRepository';
import { DeviceStorage, DownloadSpaceError } from '../../apps/web/src/offline/DeviceStorage';
import { DownloadManager } from '../../apps/web/src/offline/DownloadManager';

let db: ReaderDatabase, book: Book, source: BookSourceRepository, library: LocalLibraryRepository;
const good = 'good';
const hash = createHash('sha256').update(good).digest('hex');
beforeEach(async () => {
  vi.stubGlobal('navigator', { onLine: true });
  db = new ReaderDatabase(`downloads-${randomUUID()}`);
  await db.initialize();
  source = new BookSourceRepository(db);
  library = new LocalLibraryRepository(db);
  book = {
    id: randomUUID(),
    sha256: hash,
    title: '离线阅读书样',
    author: 'CubeReader',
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
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  db.close();
  await db.delete();
});
async function local(blob = new Blob([good])) {
  const file: OfflineBookFile = {
    bookId: book.id,
    blob,
    sha256: book.sha256,
    downloadId: randomUUID(),
    downloadedAt: 1,
    lastAccessedAt: 1,
  };
  await db.bookFiles.put(file);
  return file;
}
async function valuableRecords() {
  const value = {
    bookId: book.id,
    cfi: 'epubcfi(/6/2!/4/2)',
    chapterHref: 'chapter.xhtml',
    sectionIndex: 0,
    progress: 0.4,
  };
  await new LocalReadingService(db).commitUserProgress({ bookId: book.id, locator: value });
  const annotations = new LocalAnnotationService(db);
  const { value: note } = await annotations.create({
    bookId: book.id,
    kind: 'highlight',
    color: '#e5b756',
    cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:4)',
    chapterHref: 'chapter.xhtml',
    quoteExact: '保留摘录',
    quotePrefix: null,
    quoteSuffix: null,
    note: '空间不足也不能丢掉的想法',
  });
  await annotations.saveEditorDraft(
    randomUUID(),
    {
      entityType: 'annotation',
      operation: 'patch',
      value: { ...note, note: '未提交的草稿' },
      patch: { note: '未提交的草稿' },
    },
    { syncEpoch: (await db.syncMeta.get('main'))!.syncEpoch!, bookSha256: book.sha256 },
    note,
  );
  return records();
}
const records = async () => JSON.parse(await library.exportRecords()).data;
const download = (signal = new AbortController().signal) =>
  source.download(book.id, signal, () => {});

describe('storage capacity and persistence', () => {
  it('does not block downloading or cancellation while a persistence prompt is unanswered', async () => {
    let resolvePermission!: (granted: boolean) => void;
    let granted = false;
    const permission = new Promise<boolean>((resolve) => {
      resolvePermission = (value) => {
        granted = value;
        resolve(value);
      };
    });
    const persist = vi.fn(() => permission);
    vi.stubGlobal('navigator', {
      onLine: true,
      storage: {
        persist,
        persisted: async () => granted,
        estimate: async () => ({ usage: 0, quota: 100 * 1024 * 1024 }),
      },
    });
    const storage = new DeviceStorage();
    const fetcher = vi.fn<typeof fetch>(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
            once: true,
          });
        }),
    );
    vi.stubGlobal('fetch', fetcher);
    const manager = new DownloadManager(source, storage, {
      canStart: () => true,
      pending: () => {},
      reportError: () => {},
    });
    manager.start(book);
    try {
      await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
      expect(persist).toHaveBeenCalledOnce();
      expect(storage.getSnapshot().persistence).toBe('best-effort');
      manager.cancel(book.id);
      await vi.waitFor(() =>
        expect(manager.getSnapshot().tasks.get(book.id)?.status).toBe('cancelled'),
      );
      expect(await db.bookFiles.count()).toBe(0);
    } finally {
      manager.cancelAll();
      resolvePermission(true);
      await vi.waitFor(() => expect(storage.getSnapshot().persistence).toBe('granted'));
      await vi.waitFor(() =>
        expect(manager.getSnapshot().tasks.get(book.id)?.status).toBe('cancelled'),
      );
    }
  });
  it('rejects a known insufficient quota before requesting any book bytes', async () => {
    const persist = vi.fn(async () => false);
    vi.stubGlobal('navigator', {
      onLine: true,
      storage: {
        persist,
        persisted: async () => false,
        estimate: async () => ({ usage: 7, quota: 2 * book.fileSize + 20 * 1024 * 1024 + 6 }),
      },
    });
    const storage = new DeviceStorage();
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const manager = new DownloadManager(source, storage, {
      canStart: () => true,
      pending: () => {},
      reportError: () => {},
    });
    manager.start(book);
    await vi.waitFor(() => expect(manager.getSnapshot().tasks.get(book.id)?.status).toBe('failed'));
    expect(manager.getSnapshot().tasks.get(book.id)?.error).toContain('空间不足');
    expect(fetcher).not.toHaveBeenCalled();
    expect(persist).toHaveBeenCalledOnce();
    expect(await db.bookFiles.count()).toBe(0);
  });
  it('allows the exact conservative threshold and requests persistence only once per session', async () => {
    const persist = vi.fn(async () => false);
    vi.stubGlobal('navigator', {
      onLine: true,
      storage: {
        persist,
        persisted: async () => false,
        estimate: async () => ({ usage: 7, quota: 2 * book.fileSize + 20 * 1024 * 1024 + 7 }),
      },
    });
    const storage = new DeviceStorage();
    await storage.prepareDownload(book.fileSize, new AbortController().signal);
    await storage.prepareDownload(book.fileSize, new AbortController().signal);
    expect(persist).toHaveBeenCalledOnce();
    expect(storage.getSnapshot().persistence).toBe('best-effort');
  });
  it.each(['missing', 'rejected', 'throws', 'invalid'] as const)(
    'permits real writes when storage estimates are %s without inventing capacity',
    async (mode) => {
      vi.stubGlobal('navigator', {
        onLine: true,
        storage:
          mode === 'missing'
            ? undefined
            : {
                persist: async () => {
                  throw new Error('denied');
                },
                estimate:
                  mode === 'rejected'
                    ? async () => {
                        throw new Error('unavailable');
                      }
                    : mode === 'throws'
                      ? () => {
                          throw new Error('unavailable');
                        }
                      : async () => ({ usage: Number.NaN, quota: -1 }),
              },
      });
      const storage = new DeviceStorage();
      await storage.prepareDownload(book.fileSize, new AbortController().signal);
      expect(storage.getSnapshot().available).toBeNull();
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(good)),
      );
      await download();
      expect((await db.bookFiles.get(book.id))?.sha256).toBe(hash);
    },
  );
});

describe('download publication and original-copy protection', () => {
  it('publishes a complete verified Blob and metadata in one commit without touching reading records', async () => {
    const before = await valuableRecords();
    const fetcher = vi.fn<typeof fetch>(async () => new Response(good));
    vi.stubGlobal('fetch', fetcher);
    await download();
    const file = (await db.bookFiles.get(book.id))!;
    expect(await file.blob.text()).toBe(good);
    expect(file.sha256).toBe(hash);
    expect(file.downloadId).toMatch(/^[0-9a-f-]{36}$/);
    expect(file.invalidReason).toBeUndefined();
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
      credentials: 'same-origin',
      cache: 'no-store',
    });
    expect(await records()).toEqual(before);
  });
  it.each([
    [401, 'expired', '请登录'],
    [206, 'go', '下载失败'],
    [200, 'go', '校验失败'],
    [200, 'good-too-long', '大小'],
    [200, 'evil', '校验失败'],
  ] as const)(
    'rejects HTTP %s / %s and retains an existing usable file',
    async (status, body, message) => {
      const old = await local();
      const before = await valuableRecords();
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(body, { status })),
      );
      await expect(download()).rejects.toThrow(message);
      expect((await db.bookFiles.get(book.id))?.downloadId).toBe(old.downloadId);
      expect(await records()).toEqual(before);
    },
  );
  it('rolls back a real IndexedDB transaction when publication hits quota', async () => {
    const old = await local();
    const before = await valuableRecords();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(good)),
    );
    const fail = () => {
      throw new DOMException('full', 'QuotaExceededError');
    };
    db.bookFiles.hook('updating', fail);
    await expect(download()).rejects.toBeInstanceOf(DownloadSpaceError);
    db.bookFiles.hook('updating').unsubscribe(fail);
    expect((await db.bookFiles.get(book.id))?.downloadId).toBe(old.downloadId);
    expect(await records()).toEqual(before);
  });
  it.each(['verifying', 'transaction'] as const)(
    'cancellation during %s cannot publish a new copy',
    async (phase) => {
      const old = await local();
      const abort = new AbortController();
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(good)),
      );
      const cancel = () => {
        abort.abort();
      };
      if (phase === 'transaction') db.bookFiles.hook('updating', cancel);
      await expect(
        source.download(
          book.id,
          abort.signal,
          () => {},
          (state) => {
            if (phase === 'verifying' && state === 'verifying') abort.abort();
          },
        ),
      ).rejects.toMatchObject({ name: 'AbortError' });
      if (phase === 'transaction') db.bookFiles.hook('updating').unsubscribe(cancel);
      expect((await db.bookFiles.get(book.id))?.downloadId).toBe(old.downloadId);
    },
  );
  it.each(['logout', 'epoch', 'book'] as const)(
    'does not install a response after the %s changes',
    async (change) => {
      const old = await local();
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          if (change === 'logout') await db.syncMeta.update('main', { pendingLogout: true });
          if (change === 'epoch')
            await db.syncMeta.update('main', { syncEpoch: randomUUID(), generation: 2 });
          if (change === 'book') await db.books.update(book.id, { deletedAt: 100 });
          return new Response(good);
        }),
      );
      await expect(download()).rejects.toThrow('状态已改变');
      expect((await db.bookFiles.get(book.id))?.downloadId).toBe(old.downloadId);
    },
  );
});

describe('real local file availability', () => {
  it('uses and hashes a local copy before the network, updating access time without a reading mutation', async () => {
    await local();
    const before = await valuableRecords();
    vi.stubGlobal('navigator', { onLine: false });
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    expect((await source.resolve(book.id)).kind).toBe('local');
    expect((await db.bookFiles.get(book.id))!.lastAccessedAt).toBeGreaterThan(1);
    expect(fetcher).not.toHaveBeenCalled();
    expect(await records()).toEqual(before);
  });
  it('keeps an intact EPUB readable when only access-time bookkeeping runs out of space', async () => {
    await local();
    const fail = () => {
      throw new DOMException('full', 'QuotaExceededError');
    };
    db.bookFiles.hook('updating', fail);
    expect((await source.resolve(book.id)).kind).toBe('local');
    db.bookFiles.hook('updating').unsubscribe(fail);
    expect((await db.bookFiles.get(book.id))?.lastAccessedAt).toBe(1);
  });
  it('returns readable verified bytes even if a metadata write invalidates the original storage Blob', async () => {
    await local();
    const before = await valuableRecords();
    const storageHandles = new WeakSet<Blob>();
    const arrayBuffer = Blob.prototype.arrayBuffer;
    let invalidated = false;
    vi.spyOn(Blob.prototype, 'arrayBuffer').mockImplementation(function (this: Blob) {
      if (invalidated && storageHandles.has(this))
        return Promise.reject(new DOMException('Storage handle expired', 'NotFoundError'));
      if (!invalidated) storageHandles.add(this);
      return arrayBuffer.call(this);
    });
    const invalidateHandle = () => {
      invalidated = true;
    };
    db.bookFiles.hook('updating', invalidateHandle);
    try {
      const result = await source.resolve(book.id);
      expect(invalidated).toBe(true);
      expect(result.kind).toBe('local');
      if (result.kind !== 'local') throw new Error('Expected the downloaded source');
      expect(Buffer.from(await result.blob.arrayBuffer()).toString()).toBe(good);
      expect((await db.bookFiles.get(book.id))!.lastAccessedAt).toBeGreaterThan(1);
      expect(await records()).toEqual(before);
    } finally {
      db.bookFiles.hook('updating').unsubscribe(invalidateHandle);
    }
  });
  it('detects equal-sized corrupt bytes, clears availability, and keeps notes and the original damaged file', async () => {
    const file = await local(new Blob(['evil']));
    const before = await valuableRecords();
    expect((await source.resolve(book.id)).kind).toBe('remote');
    expect(await db.bookFiles.get(book.id)).toMatchObject({
      downloadId: file.downloadId,
      invalidReason: 'checksum',
    });
    expect((await library.libraryView()).books[0]?.downloaded).toBe(false);
    expect((await library.deviceSummary()).downloads).toBe(0);
    vi.stubGlobal('navigator', { onLine: false });
    await expect(source.resolve(book.id)).rejects.toThrow('尚未下载');
    expect(await records()).toEqual(before);
  });
  it('handles missing or unreadable Blobs and removed files without deleting any user records', async () => {
    await local(undefined as unknown as Blob);
    await db.bookFiles.update(book.id, { blob: null as unknown as Blob });
    const before = await valuableRecords();
    expect(await source.verifyDownloads()).toBe(1);
    expect((await source.downloads()).files[0]).toMatchObject({ size: 0, problem: 'unreadable' });
    expect((await library.libraryView()).books[0]?.downloaded).toBe(false);
    await source.removeDownload(book.id);
    expect((await source.downloads()).files).toEqual([]);
    expect(await records()).toEqual(before);
  });
  it('a delayed verification cannot mark a newer committed download invalid', async () => {
    await local(new Blob(['evil']));
    let release!: () => void;
    const original = Blob.prototype.arrayBuffer;
    vi.spyOn(Blob.prototype, 'arrayBuffer').mockImplementationOnce(async function (this: Blob) {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return original.call(this);
    });
    const check = source.verifyDownloads();
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    const replacement = await local();
    release();
    await check;
    expect(await db.bookFiles.get(book.id)).toMatchObject({ downloadId: replacement.downloadId });
    expect((await db.bookFiles.get(book.id))?.invalidReason).toBeUndefined();
    expect((await source.resolve(book.id)).kind).toBe('local');
  });
  it('a failed schema upgrade rolls back and permits reopening the original data', async () => {
    await local();
    const before = await valuableRecords();
    const name = db.name;
    db.close();
    const upgrade = new ReaderDatabase(name);
    upgrade
      .version(db.verno + 1)
      .stores({ books: '&id, sha256, title, deletedAt, author' })
      .upgrade(async (tx) => {
        await tx.table('books').clear();
        throw new DOMException('full', 'QuotaExceededError');
      });
    await expect(upgrade.open()).rejects.toThrow('full');
    upgrade.close();
    await db.open();
    expect(await records()).toEqual(before);
    expect((await source.resolve(book.id)).kind).toBe('local');
  });
});

describe('shared download scheduling', () => {
  it('deduplicates a book, serializes requests, and lets a queued download be cancelled', async () => {
    const storage = new DeviceStorage();
    vi.spyOn(storage, 'prepareDownload').mockResolvedValue();
    const pending = vi.fn();
    const manager = new DownloadManager(source, storage, {
      canStart: () => true,
      pending,
      reportError: () => {},
    });
    const calls: string[] = [];
    const releases: Array<() => void> = [];
    vi.spyOn(source, 'download').mockImplementation(async (id, signal) => {
      calls.push(id);
      await new Promise<void>((resolve, reject) => {
        releases.push(resolve);
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    });
    const next = { ...book, id: randomUUID() },
      cancelled = { ...book, id: randomUUID() };
    manager.start(book);
    manager.start(book);
    manager.start(cancelled);
    manager.start(next);
    await vi.waitFor(() => expect(calls).toEqual([book.id]));
    manager.cancel(cancelled.id);
    releases[0]!();
    await vi.waitFor(() => expect(calls).toEqual([book.id, next.id]));
    releases[1]!();
    await vi.waitFor(() => expect(manager.getSnapshot().tasks.get(next.id)).toBeUndefined());
    expect(manager.getSnapshot().tasks.get(cancelled.id)?.status).toBe('cancelled');
    expect(pending.mock.calls.filter(([, value]) => value === true)).toHaveLength(3);
    expect(pending.mock.calls.filter(([, value]) => value === false)).toHaveLength(3);
    expect(await db.bookFiles.count()).toBe(0);
  });
  it('cancels an in-flight replacement before removal, preserving notes and pending changes', async () => {
    await local();
    const before = await valuableRecords();
    const storage = new DeviceStorage();
    vi.spyOn(storage, 'prepareDownload').mockResolvedValue();
    const downloading = vi.spyOn(source, 'download').mockImplementation(async (_id, signal) => {
      await new Promise<void>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    });
    const manager = new DownloadManager(source, storage, {
      canStart: () => true,
      pending: () => {},
      reportError: () => {},
    });
    manager.start(book);
    await vi.waitFor(() => expect(downloading).toHaveBeenCalledOnce());
    await manager.removeDownload(book.id);
    expect(await db.bookFiles.count()).toBe(0);
    expect(await records()).toEqual(before);
    expect(manager.getSnapshot().tasks.size).toBe(0);
  });
});

describe('background download verification', () => {
  it('reuses an opening check across repositories for the same database, but still checks each new open', async () => {
    await local();
    const digests = vi.spyOn(crypto.subtle, 'digest');
    await source.resolve(book.id);
    await new BookSourceRepository(db).verifyDownloads(undefined, { onlyChanged: true });
    expect(digests).toHaveBeenCalledOnce();
    await source.resolve(book.id);
    expect(digests).toHaveBeenCalledTimes(2);
    await source.verifyDownloads();
    expect(digests).toHaveBeenCalledTimes(3);
  });

  it('records the full verification performed by a newly committed download for automatic scans', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(good)),
    );
    const digests = vi.spyOn(crypto.subtle, 'digest');
    await download();
    await source.verifyDownloads(undefined, { onlyChanged: true });
    expect(digests).toHaveBeenCalledOnce();
    await source.verifyDownloads();
    expect(digests).toHaveBeenCalledTimes(2);
  });

  it.each(['download', 'manual check'] as const)(
    'reuses a %s completed while an automatic check is waiting for idle time',
    async (completed) => {
      await local();
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(good)),
      );
      const digests = vi.spyOn(crypto.subtle, 'digest');
      expect(
        await source.verifyDownloads(undefined, {
          onlyChanged: true,
          beforeCheck: async () => {
            if (completed === 'download') await download();
            else await new BookSourceRepository(db).verifyDownloads();
            expect(digests).toHaveBeenCalledOnce();
          },
        }),
      ).toBe(0);
      expect(digests).toHaveBeenCalledOnce();
    },
  );

  it('fully checks a changed replacement after idle even when its predecessor was just verified', async () => {
    await local();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(good)),
    );
    const digests = vi.spyOn(crypto.subtle, 'digest');
    expect(
      await source.verifyDownloads(undefined, {
        onlyChanged: true,
        beforeCheck: async () => {
          await download();
          await local(new Blob(['evil']));
        },
      }),
    ).toBe(1);
    expect(digests).toHaveBeenCalledTimes(2);
    expect((await db.bookFiles.get(book.id))?.invalidReason).toBe('checksum');
  });

  it('keeps an explicit complete check independent of verification completed during idle', async () => {
    await local();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(good)),
    );
    const digests = vi.spyOn(crypto.subtle, 'digest');
    await source.verifyDownloads(undefined, { beforeCheck: async () => download() });
    expect(digests).toHaveBeenCalledTimes(2);
  });

  it('skips unchanged downloads on later automatic scans while access metadata can change', async () => {
    await local();
    const digests = vi.spyOn(crypto.subtle, 'digest');
    await source.verifyDownloads(undefined, { onlyChanged: true });
    expect(digests).toHaveBeenCalledOnce();
    await db.bookFiles.update(book.id, { lastAccessedAt: 100 });
    await source.verifyDownloads(undefined, { onlyChanged: true });
    expect(digests).toHaveBeenCalledOnce();
  });

  it('always fully checks on request and checks again after download or generation changes', async () => {
    await local();
    const digests = vi.spyOn(crypto.subtle, 'digest');
    await source.verifyDownloads(undefined, { onlyChanged: true });
    await source.verifyDownloads();
    expect(digests).toHaveBeenCalledTimes(2);
    await local();
    await source.verifyDownloads(undefined, { onlyChanged: true });
    expect(digests).toHaveBeenCalledTimes(3);
    await db.syncMeta.update('main', { generation: 100 });
    await source.verifyDownloads(undefined, { onlyChanged: true });
    expect(digests).toHaveBeenCalledTimes(4);
    await source.verifyDownloads(undefined, { onlyChanged: true });
    expect(digests).toHaveBeenCalledTimes(4);
  });

  it('does not reuse a scan for a legacy file without a committed download identity', async () => {
    const file = await local();
    delete file.downloadId;
    await db.bookFiles.put(file);
    const digests = vi.spyOn(crypto.subtle, 'digest');
    await source.verifyDownloads(undefined, { onlyChanged: true });
    await source.verifyDownloads(undefined, { onlyChanged: true });
    expect(digests).toHaveBeenCalledTimes(2);
  });

  it('yields before each changed file and can cancel an idle batch before any EPUB read', async () => {
    await local();
    const abort = new AbortController();
    const reads = vi.spyOn(Blob.prototype, 'arrayBuffer');
    const beforeCheck = vi.fn(async () => abort.abort());
    await expect(
      source.verifyDownloads(abort.signal, { onlyChanged: true, beforeCheck }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(beforeCheck).toHaveBeenCalledOnce();
    expect(reads).not.toHaveBeenCalled();
    await source.verifyDownloads(undefined, { onlyChanged: true });
    expect(reads).toHaveBeenCalledOnce();
  });

  it('refreshes an IDB Blob handle after idle time before inspecting its bytes', async () => {
    await local();
    const expired = new WeakSet<Blob>();
    const remember = (file: OfflineBookFile | undefined) => {
      if (file) expired.add(file.blob);
      return file;
    };
    db.bookFiles.hook('reading', remember);
    const original = Blob.prototype.arrayBuffer;
    vi.spyOn(Blob.prototype, 'arrayBuffer').mockImplementation(function (this: Blob) {
      return expired.has(this)
        ? Promise.reject(new DOMException('Storage handle expired', 'NotFoundError'))
        : original.call(this);
    });
    try {
      const invalid = await source.verifyDownloads(undefined, {
        onlyChanged: true,
        beforeCheck: async () => {
          db.bookFiles.hook('reading').unsubscribe(remember);
          await db.bookFiles.update(book.id, { lastAccessedAt: 100 });
        },
      });
      expect(invalid).toBe(0);
      expect((await db.bookFiles.get(book.id))?.invalidReason).toBeUndefined();
    } finally {
      db.bookFiles.hook('reading').unsubscribe(remember);
    }
  });

  it.each(['generation', 'book'] as const)(
    'does not publish a stale corruption result after the %s identity changes',
    async (change) => {
      await local(new Blob(['evil']));
      let release!: () => void;
      const original = Blob.prototype.arrayBuffer;
      vi.spyOn(Blob.prototype, 'arrayBuffer').mockImplementationOnce(async function (this: Blob) {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return original.call(this);
      });
      const checking = source.verifyDownloads();
      await vi.waitFor(() => expect(release).toBeTypeOf('function'));
      if (change === 'generation') await db.syncMeta.update('main', { generation: 100 });
      else
        await db.books.update(book.id, {
          sha256: createHash('sha256').update('evil').digest('hex'),
        });
      release();
      await checking;
      expect((await db.bookFiles.get(book.id))?.invalidReason).toBeUndefined();
    },
  );
});

function backgroundScheduler() {
  let nextId = 0;
  const frames = new Map<number, FrameRequestCallback>();
  const idle = new Map<number, IdleRequestCallback>();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++nextId, callback);
    return nextId;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) => {
    idle.set(++nextId, callback);
    return nextId;
  });
  vi.stubGlobal('cancelIdleCallback', (id: number) => idle.delete(id));
  const frame = () => {
    const current = [...frames.values()];
    frames.clear();
    current.forEach((callback) => callback(0));
  };
  return {
    frames,
    idle,
    frame,
    painted: async () => {
      await vi.waitFor(() => expect(frames.size).toBe(1));
      frame();
      frame();
    },
    runIdle: () => {
      const current = [...idle.values()];
      idle.clear();
      current.forEach((callback) => callback({ didTimeout: false, timeRemaining: () => 50 }));
    },
  };
}

const verificationManager = (reportError = vi.fn()) =>
  new DownloadManager(source, new DeviceStorage(), {
    canStart: () => true,
    pending: () => {},
    reportError,
  });

describe('automatic verification lifecycle', () => {
  it('lets the shelf paint before enumeration and reads at most one changed EPUB per idle turn', async () => {
    await local();
    const other = { ...book, id: randomUUID() };
    await db.books.put(other);
    await db.bookFiles.put({
      ...(await db.bookFiles.get(book.id))!,
      bookId: other.id,
      downloadId: randomUUID(),
    });
    const scheduler = backgroundScheduler();
    const verify = vi.spyOn(source, 'verifyDownloads');
    const reads = vi.spyOn(Blob.prototype, 'arrayBuffer');
    const manager = verificationManager();
    manager.scheduleVerification();
    expect(verify).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(scheduler.frames.size).toBe(1));
    scheduler.frame();
    expect(verify).not.toHaveBeenCalled();
    scheduler.frame();
    await vi.waitFor(() => expect(scheduler.idle.size).toBe(1));
    expect(reads).not.toHaveBeenCalled();
    scheduler.runIdle();
    await vi.waitFor(() => expect(scheduler.idle.size).toBe(1));
    expect(reads).toHaveBeenCalledOnce();
    scheduler.runIdle();
    await vi.waitFor(() => expect(manager.getSnapshot().checking).toBe(false));
    expect(reads).toHaveBeenCalledTimes(2);

    manager.scheduleVerification();
    await scheduler.painted();
    await vi.waitFor(() => expect(verify).toHaveBeenCalledTimes(2));
    await verify.mock.results[1]!.value;
    expect(reads).toHaveBeenCalledTimes(2);
    expect(scheduler.idle.size).toBe(0);
  });

  it('cancels pending paint and idle callbacks without errors and can later resume', async () => {
    await local();
    const scheduler = backgroundScheduler();
    const reads = vi.spyOn(Blob.prototype, 'arrayBuffer');
    const manager = verificationManager();
    manager.scheduleVerification();
    await vi.waitFor(() => expect(scheduler.frames.size).toBe(1));
    manager.cancelScheduledVerification();
    expect(scheduler.frames.size).toBe(0);
    manager.scheduleVerification();
    await scheduler.painted();
    await vi.waitFor(() => expect(scheduler.idle.size).toBe(1));
    manager.cancelScheduledVerification();
    expect(scheduler.idle.size).toBe(0);
    expect(reads).not.toHaveBeenCalled();
    expect(manager.getSnapshot().checkError).toBeNull();

    manager.scheduleVerification();
    await scheduler.painted();
    await vi.waitFor(() => expect(scheduler.idle.size).toBe(1));
    scheduler.runIdle();
    await vi.waitFor(() => expect(reads).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(manager.getSnapshot().checking).toBe(false));
    expect(manager.getSnapshot().checkError).toBeNull();
  });

  it('lets a manual recheck supersede a cancelled automatic read and still checks every file', async () => {
    await local();
    const scheduler = backgroundScheduler();
    const original = Blob.prototype.arrayBuffer;
    let release!: () => void;
    const reads = vi.spyOn(Blob.prototype, 'arrayBuffer').mockImplementationOnce(async function (
      this: Blob,
    ) {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return original.call(this);
    });
    const digests = vi.spyOn(crypto.subtle, 'digest');
    const verify = vi.spyOn(source, 'verifyDownloads');
    const manager = verificationManager();
    manager.scheduleVerification();
    await scheduler.painted();
    await vi.waitFor(() => expect(scheduler.idle.size).toBe(1));
    scheduler.runIdle();
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    const manual = manager.verifyDownloads();
    expect(manager.verifyDownloads()).toBe(manual);
    expect(verify).toHaveBeenCalledOnce();
    release();
    await manual;
    expect(verify).toHaveBeenCalledTimes(2);
    expect(reads).toHaveBeenCalledTimes(2);
    expect(digests).toHaveBeenCalledOnce();
    expect(manager.getSnapshot()).toMatchObject({ checking: false, checkError: null });
  });

  it('retains real scan errors and clears them after a successful manual retry', async () => {
    const scheduler = backgroundScheduler();
    const verify = vi
      .spyOn(source, 'verifyDownloads')
      .mockRejectedValueOnce(new Error('storage failed'));
    const manager = verificationManager();
    manager.scheduleVerification();
    await scheduler.painted();
    await vi.waitFor(() => expect(manager.getSnapshot().checkError).toBe('storage failed'));
    verify.mockResolvedValueOnce(0);
    await manager.verifyDownloads();
    expect(manager.getSnapshot()).toMatchObject({ checking: false, checkError: null });
  });

  it('yields through cancellable timers when the browser does not provide idle or frame APIs', async () => {
    vi.stubGlobal('requestAnimationFrame', undefined);
    vi.stubGlobal('requestIdleCallback', undefined);
    vi.useFakeTimers();
    const completed = vi.fn();
    const verify = vi
      .spyOn(source, 'verifyDownloads')
      .mockImplementation(async (_signal, options) => {
        await options?.beforeCheck?.();
        completed();
        return 0;
      });
    const manager = verificationManager();
    manager.scheduleVerification();
    await Promise.resolve();
    expect(verify).not.toHaveBeenCalled();
    await vi.advanceTimersToNextTimerAsync();
    expect(verify).toHaveBeenCalledOnce();
    expect(completed).not.toHaveBeenCalled();
    await vi.advanceTimersToNextTimerAsync();
    expect(completed).toHaveBeenCalledOnce();
    manager.scheduleVerification();
    await Promise.resolve();
    manager.cancelScheduledVerification();
    await vi.runAllTimersAsync();
    expect(verify).toHaveBeenCalledOnce();
    expect(manager.getSnapshot().checkError).toBeNull();
  });
});
