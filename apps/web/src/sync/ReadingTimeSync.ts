import {
  ReadingTimeResponseSchema,
  type ReadingTimeRequest,
  type ReadingTimeResponse,
  type ReadingTimeSegment,
} from '@cubereader/shared';
import type { ReaderDatabase } from '../db/database';
import { StaleResponseError } from '../db/repositories/LibraryRepository';
import type { LeaseGuard } from './SyncLease';

/** Immutable IDs make retries, overlapping uploads and bootstrap pulls idempotent. */
export async function syncReadingTime(
  db: ReaderDatabase,
  send: (request: ReadingTimeRequest, signal: AbortSignal) => Promise<ReadingTimeResponse>,
  guard: LeaseGuard,
  assertActive: () => void,
) {
  for (let page = 0; page < 1000; page++) {
    assertActive();
    await guard.assert();
    const meta = await db.syncMeta.get('main');
    if (!meta?.syncEpoch || meta.mode !== 'ready' || meta.pendingLogout)
      throw new StaleResponseError();
    const epoch = meta.syncEpoch;
    const cursor = await db.readingTimeCursor.get('main');
    const device = await db.device.toCollection().first();
    if (!device) throw new StaleResponseError();
    // Two native open ranges avoid Dexie's notEqual algorithm visiting every duplicate epoch key.
    const pending = await db.readingTime
      .where('syncKey')
      .below(epoch)
      .filter((row) => row.durationMs > 0)
      .limit(200)
      .toArray();
    if (pending.length < 200)
      pending.push(
        ...(await db.readingTime
          .where('syncKey')
          .above(epoch)
          .filter((row) => row.durationMs > 0)
          .limit(200 - pending.length)
          .toArray()),
      );
    const segments: ReadingTimeSegment[] = pending.map((row) => ({
      id: row.id,
      bookId: row.bookId,
      startedAt: row.startedAt,
      durationMs: row.durationMs,
      deviceId: row.deviceId ?? device.id,
    }));
    const response = ReadingTimeResponseSchema.parse(
      await send(
        { syncEpoch: epoch, afterSeq: cursor?.syncEpoch === epoch ? cursor.seq : 0, segments },
        guard.signal,
      ),
    );
    assertActive();
    if (response.syncEpoch !== epoch) throw new StaleResponseError();
    await db.transaction(
      'rw',
      [db.readingTime, db.readingTimeCursor, db.syncMeta, db.syncLease],
      async () => {
        await guard.assert();
        const current = await db.syncMeta.get('main');
        if (
          current?.syncEpoch !== epoch ||
          current.generation !== meta.generation ||
          current.pendingLogout
        )
          throw new StaleResponseError();
        const accepted = new Set(response.acceptedIds);
        for (const segment of segments) {
          if (!accepted.has(segment.id)) throw new Error('阅读时长未确认接收，稍后重试');
        }
        const rows = [...segments, ...response.segments].map((segment) => ({
          ...segment,
          syncedEpoch: epoch,
        }));
        if (rows.length) await db.readingTime.bulkPut(rows);
        await db.readingTimeCursor.put({ key: 'main', syncEpoch: epoch, seq: response.nextSeq });
      },
    );
    if (!response.hasMore && pending.length < 200) return;
  }
  throw new Error('阅读记录较多，请稍后继续同步');
}
