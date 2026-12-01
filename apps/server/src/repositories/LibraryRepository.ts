import { eq, isNull, max } from 'drizzle-orm';
import {
  AnnotationSchema,
  BookSchema,
  BootstrapResponseSchema,
  canonicalJson,
  ReadingStateSchema,
  RecoveryItemSchema,
  SyncChangeSchema,
  type Book,
} from '@cubereader/shared';
import type { DatabaseContext } from '../db/client';
import * as schema from '../db/schema';
import { AppError } from '../utils/errors';

export type BookRow = typeof schema.books.$inferSelect;
export class LibraryRepository {
  constructor(readonly db: DatabaseContext) {}
  syncEpoch(): string {
    const meta = this.db.orm
      .select({ syncEpoch: schema.syncMetadata.syncEpoch })
      .from(schema.syncMetadata)
      .get();
    if (!meta) throw new Error('Missing sync metadata');
    return meta.syncEpoch;
  }
  metadata() {
    const meta = this.db.orm.select().from(schema.syncMetadata).get();
    if (!meta) throw new Error('Missing sync metadata');
    const head =
      this.db.orm
        .select({ value: max(schema.syncChanges.seq) })
        .from(schema.syncChanges)
        .get()?.value ?? 0;
    return { ...meta, serverHeadSeq: head };
  }
  assertEpoch(epoch: string | undefined): void {
    const meta = this.metadata();
    if (epoch !== meta.syncEpoch)
      throw new AppError('SYNC_EPOCH_MISMATCH', 409, '服务器历史已变化，请刷新书架后重试', {
        syncEpoch: meta.syncEpoch,
        serverHeadSeq: meta.serverHeadSeq,
        epochStartSeq: meta.epochStartSeq,
      });
  }
  byId(id: string): BookRow | undefined {
    return this.db.orm.select().from(schema.books).where(eq(schema.books.id, id)).get();
  }
  bySha(sha: string): BookRow | undefined {
    return this.db.orm.select().from(schema.books).where(eq(schema.books.sha256, sha)).get();
  }
  active(id: string): BookRow {
    const book = this.byId(id);
    if (!book) throw new AppError('BOOK_NOT_FOUND', 404, '找不到这本书');
    if (book.deletedAt !== null) throw new AppError('BOOK_DELETED', 410, '这本书已从书架删除');
    return book;
  }
  toBook(row: BookRow): Book {
    const { filePath: _filePath, coverPath, ...value } = row;
    return BookSchema.parse({ ...value, hasCover: coverPath !== null });
  }
  list(): Book[] {
    return this.db.orm
      .select()
      .from(schema.books)
      .where(isNull(schema.books.deletedAt))
      .all()
      .map((r) => this.toBook(r));
  }
  allFiles(): string[] {
    return this.db.orm
      .select({ file: schema.books.filePath, cover: schema.books.coverPath })
      .from(schema.books)
      .all()
      .flatMap((r) => [r.file, r.cover].filter((p): p is string => p !== null));
  }
  isReferenced(relativePath: string): boolean {
    // Managed generation paths carry their owning book ID; imports and restore validation
    // enforce this layout. Check the primary key instead of materializing the whole library.
    const bookId = relativePath.split('/')[1];
    if (!bookId) return false;
    const current = this.db.orm
      .select({ file: schema.books.filePath, cover: schema.books.coverPath })
      .from(schema.books)
      .where(eq(schema.books.id, bookId))
      .get();
    return current?.file === relativePath || current?.cover === relativePath;
  }
  save(row: BookRow): void {
    this.db.orm
      .insert(schema.books)
      .values(row)
      .onConflictDoUpdate({ target: schema.books.id, set: row })
      .run();
  }
  appendBookChange(book: Book): void {
    this.appendChange(
      'book',
      book.id,
      book.revision,
      book.deletedAt === null ? 'upsert' : 'delete',
      book,
      book.updatedAt,
    );
  }
  appendChange(
    entityType: 'book' | 'reading_state' | 'annotation' | 'recovery',
    entityId: string,
    revision: number,
    operation: 'upsert' | 'delete',
    payload: unknown,
    time: number,
    syncEpoch = this.syncEpoch(),
  ): number {
    SyncChangeSchema.parse({
      entityType,
      entityId,
      seq: 1,
      operation,
      payload,
      serverUpdatedAt: time,
    });
    const result = this.db.orm
      .insert(schema.syncChanges)
      .values({
        syncEpoch,
        entityType,
        entityId,
        entityRevision: revision,
        operation,
        payloadJson: canonicalJson(payload),
        serverUpdatedAt: time,
      })
      .run();
    return Number(result.lastInsertRowid);
  }
  republishChildren(bookId: string): void {
    const syncEpoch = this.syncEpoch();
    for (const row of this.db.orm
      .select()
      .from(schema.readingStates)
      .where(eq(schema.readingStates.bookId, bookId))
      .all()) {
      const state = mapReadingState(row);
      this.appendChange(
        'reading_state',
        bookId,
        state.revision,
        'upsert',
        state,
        Date.now(),
        syncEpoch,
      );
    }
    for (const row of this.db.orm
      .select()
      .from(schema.annotations)
      .where(eq(schema.annotations.bookId, bookId))
      .all()) {
      const annotation = mapAnnotation(row);
      this.appendChange(
        'annotation',
        annotation.id,
        annotation.revision,
        annotation.deletedAt === null ? 'upsert' : 'delete',
        annotation,
        Date.now(),
        syncEpoch,
      );
    }
  }
  bootstrap() {
    return this.db.sqlite.transaction(() => {
      const meta = this.metadata();
      return BootstrapResponseSchema.parse({
        protocolVersion: 1,
        syncEpoch: meta.syncEpoch,
        serverHeadSeq: meta.serverHeadSeq,
        books: this.db.orm
          .select()
          .from(schema.books)
          .all()
          .map((row) => this.toBook(row)),
        readingStates: this.db.orm.select().from(schema.readingStates).all().map(mapReadingState),
        annotations: this.db.orm.select().from(schema.annotations).all().map(mapAnnotation),
        recoveryItems: this.db.orm
          .select()
          .from(schema.recoveryItems)
          .all()
          .map((row) =>
            RecoveryItemSchema.parse({
              id: row.id,
              sourceEpoch: row.sourceEpoch,
              sourceDeviceId: row.sourceDeviceId,
              sourceMutationId: row.sourceMutationId,
              entityId: row.entityId,
              bookId: row.bookId,
              bookSha256: row.bookSha256,
              reason: row.reasonCode,
              draft: JSON.parse(row.draftJson),
              canonical: row.canonicalJson ? JSON.parse(row.canonicalJson) : null,
              revision: row.revision,
              createdAt: row.createdAt,
              updatedAt: row.updatedAt,
              resolvedAt: row.resolvedAt,
            }),
          ),
      });
    })();
  }
}
export function mapReadingState(row: typeof schema.readingStates.$inferSelect) {
  const { finishedAt, ...rest } = row;
  // Omit an unset completion to preserve snapshots and receipts from earlier builds.
  return ReadingStateSchema.parse({ ...rest, ...(finishedAt !== null ? { finishedAt } : {}) });
}
export function mapAnnotation(row: typeof schema.annotations.$inferSelect) {
  const { kindRevision, colorRevision, noteRevision, deletedAtRevision, ...rest } = row;
  return AnnotationSchema.parse({
    ...rest,
    fieldRevisions: {
      kind: kindRevision,
      color: colorRevision,
      note: noteRevision,
      deletedAt: deletedAtRevision,
    },
  });
}
