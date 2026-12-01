import { and, eq, gt, lte } from 'drizzle-orm';
import { SyncChangeSchema, type Annotation, type ReadingState } from '@cubereader/shared';
import * as schema from '../db/schema';
import { LibraryRepository, mapAnnotation, mapReadingState } from './LibraryRepository';

export type Receipt = typeof schema.syncMutations.$inferSelect;

/** All methods participate in the caller's synchronous SQLite transaction. */
export class SyncRepository {
  constructor(readonly library: LibraryRepository) {}
  get db() {
    return this.library.db;
  }
  transaction<T>(work: () => T): T {
    return this.db.sqlite.transaction(work).immediate();
  }
  registerDevice(id: string, now: number): void {
    this.db.orm
      .insert(schema.devices)
      .values({ id, name: null, createdAt: now, lastSeenAt: now })
      .onConflictDoUpdate({ target: schema.devices.id, set: { lastSeenAt: now } })
      .run();
  }
  reading(id: string): ReadingState | null {
    const row = this.db.orm
      .select()
      .from(schema.readingStates)
      .where(eq(schema.readingStates.bookId, id))
      .get();
    return row ? mapReadingState(row) : null;
  }
  annotation(id: string): Annotation | null {
    const row = this.db.orm
      .select()
      .from(schema.annotations)
      .where(eq(schema.annotations.id, id))
      .get();
    return row ? mapAnnotation(row) : null;
  }
  current(type: 'reading_state' | 'annotation', id: string) {
    return type === 'reading_state' ? this.reading(id) : this.annotation(id);
  }
  saveReading(value: ReadingState): number {
    this.db.orm
      .insert(schema.readingStates)
      .values(value)
      .onConflictDoUpdate({ target: schema.readingStates.bookId, set: value })
      .run();
    return this.library.appendChange(
      'reading_state',
      value.bookId,
      value.revision,
      'upsert',
      value,
      value.serverUpdatedAt,
    );
  }
  saveAnnotation(value: Annotation): number {
    const { fieldRevisions, ...rest } = value;
    const row = {
      ...rest,
      kindRevision: fieldRevisions.kind,
      colorRevision: fieldRevisions.color,
      noteRevision: fieldRevisions.note,
      deletedAtRevision: fieldRevisions.deletedAt,
    };
    this.db.orm
      .insert(schema.annotations)
      .values(row)
      .onConflictDoUpdate({ target: schema.annotations.id, set: row })
      .run();
    return this.library.appendChange(
      'annotation',
      value.id,
      value.revision,
      value.deletedAt === null ? 'upsert' : 'delete',
      value,
      value.serverUpdatedAt,
    );
  }
  receipt(epoch: string, id: string): Receipt | undefined {
    return this.db.orm
      .select()
      .from(schema.syncMutations)
      .where(
        and(eq(schema.syncMutations.syncEpoch, epoch), eq(schema.syncMutations.mutationId, id)),
      )
      .get();
  }
  saveReceipt(value: Receipt): void {
    this.db.orm.insert(schema.syncMutations).values(value).run();
  }
  changes(epoch: string, cursor: number, head: number, limit: number) {
    return this.db.orm
      .select()
      .from(schema.syncChanges)
      .where(
        and(
          eq(schema.syncChanges.syncEpoch, epoch),
          gt(schema.syncChanges.seq, cursor),
          lte(schema.syncChanges.seq, head),
        ),
      )
      .orderBy(schema.syncChanges.seq)
      .limit(limit)
      .all()
      .map((row) =>
        SyncChangeSchema.parse({
          seq: row.seq,
          entityType: row.entityType,
          entityId: row.entityId,
          operation: row.operation,
          payload: JSON.parse(row.payloadJson),
          serverUpdatedAt: row.serverUpdatedAt,
        }),
      );
  }
}
