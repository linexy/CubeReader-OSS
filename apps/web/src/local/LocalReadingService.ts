import {
  canonicalJson,
  ReadingStateValueSchema,
  type LocalIntent,
  type ReadingStateValue,
} from '@cubereader/shared';
import type { ReaderDatabase } from '../db/database';

/** Only explicit user navigation may call this entry point; no network work runs in its transaction. */
export class LocalReadingService {
  constructor(private readonly db: ReaderDatabase) {}
  async commitUserProgress({
    bookId,
    locator,
  }: {
    bookId: string;
    locator: Omit<ReadingStateValue, 'bookId'>;
  }): Promise<void> {
    const input = ReadingStateValueSchema.parse({ bookId, ...locator });
    await this.db.transaction(
      'rw',
      [this.db.books, this.db.readingStates, this.db.mutations, this.db.syncMeta],
      async () => {
        const meta = await this.db.syncMeta.get('main');
        const book = await this.db.books.get(bookId);
        if (!meta?.syncEpoch || !meta.bootstrapComplete || !book || book.deletedAt !== null)
          throw new Error('此书尚不能保存阅读位置');
        if (meta.mode === 'upgrade_required') throw new Error('请更新应用后继续保存');
        if (meta.mode === 'reconciling') throw new Error('书库连接正在变化，请稍后重试保存');
        const record = await this.db.readingStates.get(bookId);
        const finishedAt = record?.effective?.finishedAt ?? input.finishedAt;
        const value = { ...input, ...(finishedAt !== undefined ? { finishedAt } : {}) };
        if (record?.effective && canonicalJson(record.effective) === canonicalJson(value)) return;
        const existing = await this.db.mutations
          .where('[entityType+entityId]')
          .equals(['reading_state', bookId])
          .toArray();
        const queued = existing.find((i) => i.status === 'queued');
        const inflight = existing.find((i) => i.status === 'inflight');
        const now = Date.now();
        const intent: LocalIntent = {
          id: queued?.id ?? crypto.randomUUID(),
          entityType: 'reading_state',
          entityId: bookId,
          bookId,
          bookSha256: book.sha256,
          syncEpoch: meta.syncEpoch,
          status: 'queued',
          slotKey: `${meta.syncEpoch}:reading_state:${bookId}:queued`,
          baseRevision: queued
            ? queued.baseRevision
            : inflight
              ? null
              : (record?.canonical?.revision ?? 0),
          dependsOnMutationId: queued ? queued.dependsOnMutationId : (inflight?.id ?? null),
          expectedBefore: queued ? queued.expectedBefore : (record?.effective ?? null),
          desired: { entityType: 'reading_state', operation: 'upsert', value },
          clientUpdatedAt: now,
          queuedAt: queued?.queuedAt ?? now,
          frozen: null,
        };
        await this.db.mutations.put(intent);
        await this.db.readingStates.put({
          bookId,
          canonical: record?.canonical ?? null,
          effective: value,
          lastLocalActionAt: now,
        });
      },
    );
  }
  async markFinished(bookId: string, locator: Omit<ReadingStateValue, 'bookId'>): Promise<void> {
    await this.commitUserProgress({
      bookId,
      locator: { ...locator, progress: 1, finishedAt: Date.now() },
    });
  }
}
