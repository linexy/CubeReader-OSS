import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { ReaderDatabase } from '../../apps/web/src/db/database';
import {
  LocalLibraryRepository,
  StaleResponseError,
} from '../../apps/web/src/db/repositories/LibraryRepository';
import { LocalReadingService } from '../../apps/web/src/local/LocalReadingService';
import type { Book, BootstrapResponse, ReadingState } from '../../packages/shared/src';

let db: ReaderDatabase;
let repository: LocalLibraryRepository;
let reading: LocalReadingService;
let book: Book;
let state: ReadingState;
let snapshot: BootstrapResponse;
beforeEach(async () => {
  db = new ReaderDatabase(`cubereader-test-${randomUUID()}`);
  await db.initialize();
  repository = new LocalLibraryRepository(db);
  reading = new LocalReadingService(db);
  book = {
    id: randomUUID(),
    sha256: 'a'.repeat(64),
    title: '本地事务测试',
    author: null,
    language: 'zh-CN',
    identifier: null,
    publisher: null,
    fileSize: 4,
    hasCover: false,
    coverMediaType: null,
    revision: 1,
    createdAt: 10,
    updatedAt: 10,
    deletedAt: null,
  };
  state = {
    bookId: book.id,
    cfi: 'epubcfi(/6/2!/4/2)',
    chapterHref: 'chapter.xhtml',
    sectionIndex: 0,
    progress: 0.5,
    revision: 2,
    originDeviceId: randomUUID(),
    clientUpdatedAt: 100,
    serverUpdatedAt: 100,
  };
  snapshot = {
    protocolVersion: 1,
    syncEpoch: randomUUID(),
    serverHeadSeq: 10,
    books: [book],
    readingStates: [state],
    annotations: [],
    recoveryItems: [],
  };
  await repository.installBootstrap(snapshot, await repository.context());
});
afterEach(async () => {
  db.close();
  await db.delete();
});
const locator = (progress: number) => ({
  cfi: `epubcfi(/6/2!/4/2:${Math.round(progress * 100)})`,
  chapterHref: 'chapter.xhtml',
  sectionIndex: 0,
  progress,
});

describe('local transaction foundation', () => {
  it('sorts recent reading by the newer local or remote reading time without changing effective progress', async () => {
    await db.readingStates.update(book.id, { lastLocalActionAt: 90 });
    expect((await repository.libraryView()).books[0]).toMatchObject({
      lastReadAt: 100,
      progress: 0.5,
    });
    await db.readingStates.update(book.id, { lastLocalActionAt: 200 });
    expect((await repository.libraryView()).books[0]?.lastReadAt).toBe(200);
    await repository.installBootstrap(
      {
        ...snapshot,
        serverHeadSeq: 11,
        readingStates: [{ ...state, revision: 3, clientUpdatedAt: 300, progress: 0.2 }],
      },
      await repository.context(),
    );
    expect((await repository.libraryView()).books[0]).toMatchObject({
      lastReadAt: 300,
      progress: 0.2,
    });
    await db.readingStates.delete(book.id);
    expect((await repository.libraryView()).books[0]?.lastReadAt).toBeNull();
  });
  it('retains a stable device ID and distinguishes DB creation from bootstrap', async () => {
    const device = await db.device.toCollection().first();
    const name = db.name;
    db.close();
    db = new ReaderDatabase(name);
    await db.initialize();
    expect((await db.device.toCollection().first())?.id).toBe(device?.id);
    expect(await db.syncMeta.get('main')).toMatchObject({
      bootstrapComplete: true,
      syncEpoch: snapshot.syncEpoch,
      lastServerSeq: 10,
    });
    const empty = new ReaderDatabase(`empty-${randomUUID()}`);
    await empty.initialize();
    expect((await empty.syncMeta.get('main'))?.bootstrapComplete).toBe(false);
    empty.close();
    await empty.delete();
  });
  it('commits effective progress and one coalesced queued intent atomically, including active rereading', async () => {
    await reading.commitUserProgress({ bookId: book.id, locator: locator(0.75) });
    await reading.commitUserProgress({ bookId: book.id, locator: locator(0.2) });
    expect(await db.mutations.count()).toBe(1);
    expect((await db.readingStates.get(book.id))?.effective?.progress).toBe(0.2);
    expect((await db.readingStates.get(book.id))?.canonical?.progress).toBe(0.5);
    expect((await db.mutations.toArray())[0]).toMatchObject({
      status: 'queued',
      baseRevision: 2,
      expectedBefore: { progress: 0.5 },
      desired: { value: { progress: 0.2 } },
      frozen: null,
    });
  });
  it('rolls back the outbox as well when the entity write fails', async () => {
    const fail = () => {
      throw new DOMException('Disk full', 'QuotaExceededError');
    };
    db.readingStates.hook('updating', fail);
    await expect(
      reading.commitUserProgress({ bookId: book.id, locator: locator(0.8) }),
    ).rejects.toThrow('Disk full');
    db.readingStates.hook('updating').unsubscribe(fail);
    expect(await db.mutations.count()).toBe(0);
    expect((await db.readingStates.get(book.id))?.effective?.progress).toBe(0.5);
  });
  it('does not rewrite a frozen mutation when the user continues reading', async () => {
    await reading.commitUserProgress({ bookId: book.id, locator: locator(0.7) });
    const queued = (await db.mutations.toArray())[0]!;
    const frozen = {
      mutationId: queued.id,
      entityType: 'reading_state' as const,
      entityId: book.id,
      operation: 'upsert' as const,
      baseRevision: 2,
      clientUpdatedAt: queued.clientUpdatedAt,
      payload: locator(0.7),
    };
    await db.mutations.update(queued.id, {
      status: 'inflight',
      slotKey: `${snapshot.syncEpoch}:reading_state:${book.id}:inflight`,
      frozen,
    });
    await reading.commitUserProgress({ bookId: book.id, locator: locator(0.8) });
    expect((await db.mutations.get(queued.id))?.frozen).toEqual(frozen);
    expect((await db.mutations.toArray()).find((i) => i.status === 'queued')).toMatchObject({
      baseRevision: null,
      dependsOnMutationId: queued.id,
      expectedBefore: { progress: 0.7 },
      desired: { value: { progress: 0.8 } },
    });
    const successor = (await db.mutations.toArray()).find((i) => i.status === 'queued')!;
    await expect(db.mutations.add({ ...successor, id: randomUUID() })).rejects.toThrow();
    expect(await db.mutations.count()).toBe(2);
  });
  it('does not let an older bootstrap or online response overwrite a newer book revision', async () => {
    const context = await repository.context();
    await repository.mergeBook(
      { ...book, title: '新书名', revision: 3, updatedAt: 30 },
      snapshot.syncEpoch,
      context,
    );
    await repository.installBootstrap(
      { ...snapshot, serverHeadSeq: 11, books: [{ ...book, revision: 2, updatedAt: 20 }] },
      context,
    );
    expect((await db.books.get(book.id))?.title).toBe('新书名');
    expect((await db.syncMeta.get('main'))?.lastServerSeq).toBe(11);
    await expect(
      repository.mergeBook(
        { ...book, title: '同版本的另一内容', revision: 3, updatedAt: 30 },
        snapshot.syncEpoch,
        context,
      ),
    ).rejects.toThrow('版本相同');
  });
  it('installs bootstrap atomically and preserves effective pending edits during refresh', async () => {
    await reading.commitUserProgress({ bookId: book.id, locator: locator(0.9) });
    await repository.installBootstrap(
      { ...snapshot, serverHeadSeq: 12, readingStates: [{ ...state, progress: 0.6, revision: 3 }] },
      await repository.context(),
    );
    expect((await db.readingStates.get(book.id))?.effective?.progress).toBe(0.9);
    expect((await db.readingStates.get(book.id))?.canonical?.progress).toBe(0.6);
    await expect(
      repository.installBootstrap(
        { ...snapshot, serverHeadSeq: 50, books: [{ ...book, title: '不一致' }] },
        await repository.context(),
      ),
    ).rejects.toThrow('版本相同');
    expect((await db.syncMeta.get('main'))?.lastServerSeq).toBe(12);
  });
  it('refuses another server history while retaining local records, queue, downloads and device ID', async () => {
    const context = await repository.context();
    const deviceId = (await db.device.toCollection().first())!.id;
    await db.bookFiles.put({
      bookId: book.id,
      blob: new Blob(['EPUB']),
      sha256: book.sha256,
      downloadedAt: 100,
      lastAccessedAt: 100,
    });
    await reading.commitUserProgress({ bookId: book.id, locator: locator(0.9) });
    const before = JSON.parse(await repository.exportRecords()).data;
    await expect(
      repository.installBootstrap(
        {
          ...snapshot,
          syncEpoch: randomUUID(),
          serverHeadSeq: 1,
          readingStates: [{ ...state, progress: 0.1, revision: 1 }],
        },
        context,
      ),
    ).rejects.toThrow('已暂停同步');
    expect(JSON.parse(await repository.exportRecords()).data).toEqual(before);
    expect((await db.device.toCollection().first())?.id).toBe(deviceId);
    expect(await db.bookFiles.count()).toBe(1);
    expect(await db.localRecoveries.count()).toBe(0);
    expect(await db.reconciliationSnapshots.count()).toBe(0);
  });
  it('rejects a bootstrap from an obsolete local generation', async () => {
    const context = await repository.context();
    await reading.commitUserProgress({ bookId: book.id, locator: locator(0.9) });
    await db.syncMeta.update('main', { generation: context.generation + 1 });
    await expect(repository.installBootstrap(snapshot, context)).rejects.toBeInstanceOf(
      StaleResponseError,
    );
    await expect(
      repository.mergeBook({ ...book, revision: 20 }, snapshot.syncEpoch, context),
    ).rejects.toBeInstanceOf(StaleResponseError);
    expect(await db.mutations.count()).toBe(1);
    expect((await db.readingStates.get(book.id))?.effective?.progress).toBe(0.9);
  });
  it('removes a deleted book download while leaving its queued operation for a server receipt', async () => {
    await db.bookFiles.put({
      bookId: book.id,
      blob: new Blob(['EPUB']),
      sha256: book.sha256,
      downloadedAt: 100,
      lastAccessedAt: 100,
    });
    await reading.commitUserProgress({ bookId: book.id, locator: locator(0.7) });
    await repository.installBootstrap(
      {
        ...snapshot,
        serverHeadSeq: 11,
        books: [{ ...book, deletedAt: 200, updatedAt: 200, revision: 2 }],
      },
      await repository.context(),
    );
    expect(await db.bookFiles.count()).toBe(0);
    expect(await db.mutations.count()).toBe(1);
    expect(await db.localRecoveries.count()).toBe(0);
    expect(
      JSON.parse(await repository.exportRecords()).data.mutations[0].desired.value.progress,
    ).toBe(0.7);
  });
});
