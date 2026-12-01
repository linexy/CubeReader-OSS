import 'fake-indexeddb/auto';
import Dexie from '../../apps/web/node_modules/dexie';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { ReadingTimeResponseSchema, type ReadingTimeRequest } from '../../packages/shared/src';
import { ReaderDatabase } from '../../apps/web/src/db/database';
import { LocalLibraryRepository } from '../../apps/web/src/db/repositories/LibraryRepository';
import { SyncLeaseManager } from '../../apps/web/src/sync/SyncLease';
import { syncReadingTime } from '../../apps/web/src/sync/ReadingTimeSync';
import { syncFixture, type SyncFixture } from '../helpers/sync';
import { recordReadingTime, totalReadingTime } from '../../apps/web/src/local/ReadingTime';

let fixture: SyncFixture;
const databases: ReaderDatabase[] = [];
beforeEach(async () => {
  fixture = await syncFixture();
});
afterEach(async () => {
  for (const db of databases.splice(0)) await db.delete();
  await fixture.dispose();
});
async function device(onCursorRow?: () => void) {
  const db = new ReaderDatabase('time-' + randomUUID());
  if (onCursorRow)
    db.use({
      stack: 'dbcore',
      create: (core) => ({
        ...core,
        table: (name) => {
          const table = core.table(name);
          if (name !== 'readingTime') return table;
          return {
            ...table,
            openCursor: async (request) => {
              const cursor = await table.openCursor(request);
              if (cursor) {
                const start = cursor.start.bind(cursor);
                cursor.start = (onNext) =>
                  start(() => {
                    onCursorRow();
                    onNext();
                  });
              }
              return cursor;
            },
          };
        },
      }),
    });
  databases.push(db);
  await db.initialize();
  const library = new LocalLibraryRepository(db);
  await library.installBootstrap(fixture.repository.bootstrap(), await library.context());
  return db;
}
function segment(durationMs = 10_000) {
  return { id: randomUUID(), bookId: fixture.book.id, startedAt: Date.now(), durationMs };
}
async function send(request: ReadingTimeRequest) {
  const response = await fixture.json('/reading-time/sync', request);
  const result = await response.json();
  if (!response.ok) throw new Error(JSON.stringify(result));
  return ReadingTimeResponseSchema.parse(result.data);
}
async function sync(db: ReaderDatabase, network = send) {
  return new SyncLeaseManager(db).run(async (guard) => {
    await syncReadingTime(db, network, guard, () => {});
    return true;
  });
}
async function total(db: ReaderDatabase) {
  return (await db.readingTime.toArray()).reduce((sum, row) => sum + row.durationMs, 0);
}

it('serializes concurrent offline tab writes and keeps only uncovered time', async () => {
  const a = await device();
  const tab = new ReaderDatabase(a.name);
  await tab.open();
  try {
    const { bookId, startedAt } = segment();
    await Promise.all([
      recordReadingTime(a, bookId, { startedAt, durationMs: 10_000 }),
      recordReadingTime(tab, bookId, { startedAt: startedAt + 5000, durationMs: 10_000 }),
    ]);
    expect(await total(a)).toBe(15_000);
    const original = await a.readingTime.toArray();
    await recordReadingTime(tab, bookId, { startedAt, durationMs: 15_000 });
    expect(await a.readingTime.toArray()).toEqual(original);
    await sync(a);
    expect(totalReadingTime(await a.readingTime.toArray())).toBe(15_000);
  } finally {
    tab.close();
  }
});

it('does not deduplicate intervals belonging to different books', async () => {
  const db = await device();
  const first = segment(10_000);
  await recordReadingTime(db, 'book-a', first);
  await recordReadingTime(db, 'book-b', first);
  expect(await db.readingTime.count()).toBe(2);
  expect((await db.readingTime.toArray()).map((row) => row.bookId).sort()).toEqual([
    'book-a',
    'book-b',
  ]);
});

it('unions overlapping offline device records after real HTTP sync and retries', async () => {
  const a = await device(),
    b = await device();
  const first = segment(10_000);
  const second = { ...segment(20_000), startedAt: first.startedAt + 5000 };
  await a.readingTime.add(first);
  await b.readingTime.add(second);
  await sync(a);
  await sync(b);
  await sync(a);
  await sync(b);
  for (const db of [a, b]) {
    const rows = await db.readingTime.toArray();
    expect(rows).toHaveLength(2);
    expect(totalReadingTime(rows)).toBe(25_000);
    expect(rows.reduce((sum, row) => sum + row.durationMs, 0)).toBe(30_000);
  }
});

it('adds two devices and migrates pre-sync local segments without double counting any retry', async () => {
  const a = await device(),
    b = await device();
  await a.readingTime.add(segment(10_000));
  await b.readingTime.add(segment(20_000));
  await sync(a);
  await sync(b);
  await sync(a);
  await sync(b);
  await sync(a);
  expect(await total(a)).toBe(30_000);
  expect(await total(b)).toBe(30_000);
  expect(await a.readingTime.count()).toBe(2);
  expect(new Set((await a.readingTime.toArray()).map((r) => r.deviceId)).size).toBe(2);
  expect(
    fixture.db.sqlite.prepare('SELECT SUM(duration_ms) AS total FROM reading_time_segments').get(),
  ).toEqual({ total: 30_000 });
});
it('does not scan synchronized history when no reading segments are pending', async () => {
  let rows = 0;
  const db = await device(() => rows++);
  await db.readingTime.bulkAdd(
    Array.from({ length: 36_000 }, () => ({
      ...segment(1000),
      syncedEpoch: fixture.epoch,
    })),
  );
  rows = 0;
  await sync(db);
  expect(rows).toBe(0);
  rows = 0;
  await db.readingTime.add(segment(1000));
  await sync(db);
  expect(rows).toBe(1);
  expect(
    fixture.db.sqlite.prepare('SELECT COUNT(*) AS count FROM reading_time_segments').get(),
  ).toEqual({ count: 1 });
});
it('migrates the previous schema without losing unsynced segments or resending current-epoch rows', async () => {
  const name = 'time-v5-' + randomUUID();
  const legacy = new Dexie(name);
  legacy.version(5).stores({
    books: '&id, sha256, title, deletedAt',
    bookFiles: '&bookId, sha256, downloadedAt, lastAccessedAt',
    bookCovers: '&[bookId+sha256], bookId',
    readingStates: '&bookId, lastLocalActionAt',
    annotations: '&id, bookId, deletedAt',
    preferences: '&key',
    mutations: '&id, &slotKey, [entityType+entityId], status, queuedAt',
    recoveryItems: '&id, bookId, resolvedAt, createdAt',
    localRecoveries: '&id, &dedupeKey, bookId, uploadStatus, createdAt',
    reconciliationSnapshots: '&key, sourceEpoch, entityType, entityId',
    anchorResolutions: '&key, annotationId, bookId',
    syncMeta: '&key',
    syncLease: '&key',
    device: '&id',
    recoveryActions: '&id, recoveryId, mutationId, status',
    readingTime: '&id, bookId, startedAt',
    readingTimeCursor: '&key',
  });
  const oldEpoch = randomUUID();
  const unsynced = segment(),
    old = { ...segment(), syncedEpoch: oldEpoch },
    settled = { ...segment(), syncedEpoch: fixture.epoch };
  await legacy.table('readingTime').bulkAdd([unsynced, old, settled]);
  legacy.close();
  const db = new ReaderDatabase(name);
  databases.push(db);
  await db.initialize();
  const library = new LocalLibraryRepository(db);
  await library.installBootstrap(fixture.repository.bootstrap(), await library.context());
  const sent: string[] = [];
  await sync(db, async (request) => {
    sent.push(...request.segments.map((row) => row.id));
    return send(request);
  });
  expect(sent.sort()).toEqual([unsynced.id, old.id].sort());
  expect(await db.readingTime.count()).toBe(3);
  expect((await db.readingTime.get(unsynced.id))?.syncedEpoch).toBe(fixture.epoch);
  // Every new local insertion, including put/bulkAdd paths, must enter the same index.
  const later = segment();
  await db.readingTime.put(later);
  await sync(db);
  expect((await db.readingTime.get(later.id))?.syncedEpoch).toBe(fixture.epoch);
});
it('keeps offline rows and tolerates an accepted upload whose response was lost', async () => {
  const a = await device(),
    b = await device();
  await a.readingTime.add(segment());
  await expect(
    sync(a, async () => {
      throw new Error('offline');
    }),
  ).rejects.toThrow('offline');
  expect((await a.readingTime.toArray())[0]?.syncedEpoch).toBeUndefined();
  await expect(
    sync(a, async (request) => {
      await send(request);
      throw new Error('response lost');
    }),
  ).rejects.toThrow('response lost');
  await sync(a);
  await sync(b);
  expect(await total(a)).toBe(10_000);
  expect(await total(b)).toBe(10_000);
});
it('pages uploads and pulls across batches and restores a fresh device', async () => {
  const a = await device(),
    b = await device();
  await a.readingTime.bulkAdd(Array.from({ length: 605 }, () => segment(1000)));
  await sync(a);
  await sync(b);
  expect(await a.readingTime.count()).toBe(605);
  expect(await b.readingTime.count()).toBe(605);
  expect(await total(b)).toBe(605_000);
  await sync(b);
  expect(await total(b)).toBe(605_000);
});
it('rejects ID reuse atomically instead of overwriting an accepted reading segment', async () => {
  const row = { ...segment(), deviceId: fixture.deviceA };
  await send({ syncEpoch: fixture.epoch, afterSeq: 0, segments: [row] });
  await expect(
    send({
      syncEpoch: fixture.epoch,
      afterSeq: 0,
      segments: [
        { ...segment(), deviceId: fixture.deviceB },
        { ...row, durationMs: 20_000 },
      ],
    }),
  ).rejects.toThrow('SYNC_INVALID_MUTATION');
  const response = await send({ syncEpoch: fixture.epoch, afterSeq: 0, segments: [] });
  expect(response.segments).toEqual([row]);
});
it('rejects wrong epochs and invalid durations while preserving history for removed books', async () => {
  const row = { ...segment(), deviceId: fixture.deviceA };
  await expect(send({ syncEpoch: randomUUID(), afterSeq: 0, segments: [row] })).rejects.toThrow(
    'SYNC_EPOCH_MISMATCH',
  );
  const invalid = await fixture.json('/reading-time/sync', {
    syncEpoch: fixture.epoch,
    afterSeq: 0,
    segments: [{ ...row, durationMs: -1 }],
  });
  expect(invalid.status).toBe(400);
  await send({ syncEpoch: fixture.epoch, afterSeq: 0, segments: [row] });
  await fixture.json(
    '/books/' + fixture.book.id,
    { baseRevision: fixture.book.revision },
    'DELETE',
  );
  expect((await send({ syncEpoch: fixture.epoch, afterSeq: 0, segments: [] })).segments).toEqual([
    row,
  ]);
  expect(fixture.db.sqlite.pragma('quick_check', { simple: true })).toBe('ok');
});
it('does not apply a delayed response after logout changes the client context', async () => {
  const db = await device();
  await db.readingTime.add(segment());
  await expect(
    sync(db, async (request) => {
      const response = await send(request);
      await db.syncMeta.update('main', { pendingLogout: true });
      return response;
    }),
  ).rejects.toThrow();
  expect((await db.readingTime.toArray())[0]?.syncedEpoch).toBeUndefined();
  expect(await db.readingTimeCursor.count()).toBe(0);
});
