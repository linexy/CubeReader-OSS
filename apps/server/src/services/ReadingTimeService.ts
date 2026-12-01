import { asc, eq, gt, sql } from 'drizzle-orm';
import {
  ReadingTimeRequestSchema,
  type ReadingTimeRequest,
  type ReadingTimeResponse,
} from '@cubereader/shared';
import type { DatabaseContext } from '../db/client';
import { readingTimeSegments, syncMetadata } from '../db/schema';
import { AppError } from '../utils/errors';

export class ReadingTimeService {
  constructor(private readonly db: DatabaseContext) {}
  sync(input: ReadingTimeRequest): ReadingTimeResponse {
    const request = ReadingTimeRequestSchema.parse(input);
    return this.db.sqlite
      .transaction(() => {
        const meta = this.db.orm.select().from(syncMetadata).get()!;
        const epoch = meta.syncEpoch;
        if (request.syncEpoch !== epoch)
          throw new AppError('SYNC_EPOCH_MISMATCH', 409, '书库已变化，请重新连接后同步阅读时长', {
            syncEpoch: epoch,
            epochStartSeq: meta.epochStartSeq,
          });
        const head = this.db.orm
          .select({ value: sql<number>`coalesce(max(seq), 0)` })
          .from(readingTimeSegments)
          .get()!.value;
        if (request.afterSeq > head)
          throw new AppError('SYNC_CURSOR_INVALID', 409, '阅读时长游标需要重新获取');
        for (const segment of request.segments) {
          const existing = this.db.orm
            .select()
            .from(readingTimeSegments)
            .where(eq(readingTimeSegments.id, segment.id))
            .get();
          if (existing) {
            if (
              existing.bookId !== segment.bookId ||
              existing.deviceId !== segment.deviceId ||
              existing.startedAt !== segment.startedAt ||
              existing.durationMs !== segment.durationMs
            )
              throw new AppError('SYNC_INVALID_MUTATION', 409, '阅读记录编号冲突，原始记录已保留');
          } else this.db.orm.insert(readingTimeSegments).values(segment).run();
        }
        const rows = this.db.orm
          .select()
          .from(readingTimeSegments)
          .where(gt(readingTimeSegments.seq, request.afterSeq))
          .orderBy(asc(readingTimeSegments.seq))
          .limit(501)
          .all();
        const page = rows.slice(0, 500);
        return {
          syncEpoch: epoch,
          acceptedIds: request.segments.map((segment) => segment.id),
          segments: page.map(({ seq: _seq, ...segment }) => segment),
          nextSeq: page.at(-1)?.seq ?? request.afterSeq,
          hasMore: rows.length > 500,
        };
      })
      .immediate();
  }
}
