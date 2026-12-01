import {
  BookSchema,
  BootstrapResponseSchema,
  canonicalJson,
  type Annotation,
  type AnnotationValue,
  type Book,
  type BootstrapResponse,
  type LocalIntent,
  type ReadingState,
  type ReadingStateValue,
} from '@cubereader/shared';
import type { ReaderDatabase } from '../database';
import type { LocalAnnotationRecord, LocalReadingStateRecord, SyncMeta } from '../schema';
import { hasCompleteDownload } from '../../offline/files';

export interface RequestContext {
  syncEpoch: string | null;
  generation: number;
}
export class StaleResponseError extends Error {
  constructor() {
    super('请求属于旧的本地状态，请刷新后重试');
  }
}
export class SyncHistoryError extends Error {
  constructor() {
    super('书库历史已变化，已暂停同步。请检查服务器后重试；此设备记录已保留。');
  }
}
export const readingValue = (s: ReadingState | ReadingStateValue): ReadingStateValue => ({
  bookId: s.bookId,
  cfi: s.cfi,
  chapterHref: s.chapterHref,
  sectionIndex: s.sectionIndex,
  progress: s.progress,
  ...(s.finishedAt !== undefined ? { finishedAt: s.finishedAt } : {}),
});
/** A pending page turn must not hide a completion received from another device. */
export function projectReadingValue(
  current: ReadingStateValue | null,
  desired: ReadingStateValue,
): ReadingStateValue {
  const finishedAt = current?.finishedAt ?? desired.finishedAt;
  return { ...desired, ...(finishedAt !== undefined ? { finishedAt } : {}) };
}
export const annotationValue = (s: Annotation | AnnotationValue): AnnotationValue => ({
  id: s.id,
  bookId: s.bookId,
  kind: s.kind,
  cfi: s.cfi,
  chapterHref: s.chapterHref,
  quoteExact: s.quoteExact,
  quotePrefix: s.quotePrefix,
  quoteSuffix: s.quoteSuffix,
  color: s.color,
  note: s.note,
  createdAt: s.createdAt,
  deletedAt: s.deletedAt,
});

export function newest<T extends { revision: number }>(
  current: T | null | undefined,
  incoming: T,
): T {
  if (!current || incoming.revision > current.revision) return incoming;
  if (incoming.revision === current.revision && canonicalJson(current) !== canonicalJson(incoming))
    throw new Error('服务器返回了版本相同但内容不同的快照，已保留本地数据');
  return current;
}
export class LocalLibraryRepository {
  constructor(readonly db: ReaderDatabase) {}
  async libraryView() {
    return this.db.transaction(
      'r',
      [this.db.books, this.db.readingStates, this.db.bookFiles, this.db.syncMeta],
      async () => {
        const states = new Map(
          (await this.db.readingStates.toArray()).map((row) => [row.bookId, row]),
        );
        const files = new Map((await this.db.bookFiles.toArray()).map((row) => [row.bookId, row]));
        const books = (await this.db.books.toArray())
          .filter((book) => book.deletedAt === null)
          .map((book) => {
            const state = states.get(book.id);
            const file = files.get(book.id);
            return {
              book,
              progress: state?.effective?.progress ?? null,
              finishedAt: state?.effective?.finishedAt ?? null,
              lastReadAt:
                state?.lastLocalActionAt == null && state?.canonical?.clientUpdatedAt == null
                  ? null
                  : Math.max(state?.lastLocalActionAt ?? 0, state?.canonical?.clientUpdatedAt ?? 0),
              downloaded: hasCompleteDownload(book, file),
            };
          });
        return { books, meta: await this.db.syncMeta.get('main') };
      },
    );
  }
  getBook(id: string) {
    return this.db.books.get(id);
  }
  async deviceSummary() {
    return this.db.transaction(
      'r',
      [
        this.db.books,
        this.db.bookFiles,
        this.db.mutations,
        this.db.localRecoveries,
        this.db.syncMeta,
      ],
      async () => {
        const books = (await this.db.books.toArray()).filter((book) => book.deletedAt === null);
        const files = new Map(
          (await this.db.bookFiles.toArray()).map((file) => [file.bookId, file]),
        );
        const local = await this.db.localRecoveries.toArray();
        return {
          books: books.length,
          downloads: books.filter((book) => hasCompleteDownload(book, files.get(book.id))).length,
          pending: await this.db.mutations.count(),
          drafts: local.filter((item) => item.reason === 'EDITOR_DRAFT').length,
          meta: await this.db.syncMeta.get('main'),
        };
      },
    );
  }
  async exportRecords(): Promise<string> {
    const tables = this.db.tables.filter(
      (table) => !['bookFiles', 'bookCovers', 'syncLease'].includes(table.name),
    );
    return this.db.transaction('r', tables, async () => {
      const data: Record<string, unknown> = {};
      for (const table of tables) data[table.name] = await table.toArray();
      return JSON.stringify(
        { format: 'cubereader-local-records', version: 1, exportedAt: Date.now(), data },
        null,
        2,
      );
    });
  }
  async context(): Promise<RequestContext> {
    const meta = await this.db.syncMeta.get('main');
    if (!meta) throw new Error('本地数据库尚未就绪');
    return { syncEpoch: meta.syncEpoch, generation: meta.generation };
  }
  private assertContext(meta: SyncMeta, context: RequestContext): void {
    if (meta.syncEpoch !== context.syncEpoch || meta.generation !== context.generation)
      throw new StaleResponseError();
  }
  async mergeBook(input: Book, epoch: string | null, context: RequestContext): Promise<void> {
    const book = BookSchema.parse(input);
    await this.db.transaction('rw', [this.db.books, this.db.syncMeta], async () => {
      const meta = await this.db.syncMeta.get('main');
      if (!meta) throw new StaleResponseError();
      this.assertContext(meta, context);
      if (!epoch || epoch !== meta.syncEpoch) throw new StaleResponseError();
      await this.db.books.put(newest(await this.db.books.get(book.id), book));
    });
  }
  async installBootstrap(
    input: BootstrapResponse,
    context: RequestContext,
    guard?: () => Promise<void>,
  ): Promise<void> {
    const snapshot = BootstrapResponseSchema.parse(input);
    await this.db.transaction('rw', this.db.tables, async () => {
      await guard?.();
      const meta = await this.db.syncMeta.get('main');
      if (!meta) throw new StaleResponseError();
      this.assertContext(meta, context);
      const changedEpoch = meta.syncEpoch !== null && meta.syncEpoch !== snapshot.syncEpoch;
      if (changedEpoch || meta.mode === 'reconciling') throw new SyncHistoryError();
      if (meta.bootstrapComplete && snapshot.serverHeadSeq < meta.lastServerSeq) return;
      const oldBooks = await this.db.books.toArray();
      const oldStates = await this.db.readingStates.toArray();
      const oldAnnotations = await this.db.annotations.toArray();
      const books = new Map(oldBooks.map((book) => [book.id, book]));
      for (const incoming of snapshot.books)
        books.set(incoming.id, newest(books.get(incoming.id), incoming));
      await this.db.books.bulkPut([...books.values()]);
      const intents = await this.db.mutations.toArray();
      const states = new Map(oldStates.map((row) => [row.bookId, row]));
      for (const incoming of snapshot.readingStates) {
        const old = states.get(incoming.bookId);
        const canonical = newest(old?.canonical, incoming);
        states.set(incoming.bookId, {
          bookId: incoming.bookId,
          canonical,
          effective: readingValue(canonical),
          lastLocalActionAt: old?.lastLocalActionAt ?? null,
        });
      }
      for (const row of states.values()) {
        row.effective = row.canonical ? readingValue(row.canonical) : null;
        for (const intent of entityIntents(intents, 'reading_state', row.bookId))
          if (intent.desired.entityType === 'reading_state')
            row.effective = projectReadingValue(row.effective, intent.desired.value);
      }
      await this.db.readingStates.bulkPut([...states.values()]);
      const annotations = new Map(oldAnnotations.map((row) => [row.id, row]));
      for (const incoming of snapshot.annotations) {
        const previous = annotations.get(incoming.id);
        const canonical = newest(previous?.canonical, incoming);
        annotations.set(incoming.id, {
          id: incoming.id,
          bookId: incoming.bookId,
          canonical,
          effective: annotationValue(canonical),
          deletedAt: canonical.deletedAt,
          ...(previous?.localDeletedAt != null ? { localDeletedAt: previous.localDeletedAt } : {}),
        });
      }
      for (const row of annotations.values()) {
        row.effective = row.canonical ? annotationValue(row.canonical) : null;
        for (const intent of entityIntents(intents, 'annotation', row.id)) {
          if (intent.desired.entityType !== 'annotation') continue;
          if (intent.syncIssue && intent.status === 'queued') row.effective = intent.desired.value;
          else if (intent.desired.operation === 'create' && !row.canonical)
            row.effective = intent.desired.value;
          else if (row.effective && row.effective.deletedAt === null) {
            if (intent.desired.operation === 'patch')
              row.effective = { ...row.effective, ...intent.desired.patch };
            else if (intent.desired.operation === 'delete')
              row.effective = { ...row.effective, deletedAt: intent.clientUpdatedAt };
          }
        }
        if (row.localDeletedAt != null && row.effective)
          row.effective = { ...row.effective, deletedAt: row.localDeletedAt };
        row.deletedAt = row.effective?.deletedAt ?? null;
      }
      await this.db.annotations.bulkPut([...annotations.values()]);
      for (const recovery of snapshot.recoveryItems)
        await this.db.recoveryItems.put(
          newest(await this.db.recoveryItems.get(recovery.id), recovery),
        );
      for (const book of books.values())
        if (book.deletedAt !== null) await this.db.bookFiles.delete(book.id);
      await this.db.syncMeta.put({
        ...meta,
        syncEpoch: snapshot.syncEpoch,
        lastServerSeq: snapshot.serverHeadSeq,
        bootstrapComplete: true,
        mode: 'ready',
        generation: meta.generation,
      });
    });
  }
}
function entityIntents(intents: LocalIntent[], type: string, id: string): LocalIntent[] {
  return intents
    .filter((i) => i.entityType === type && i.entityId === id)
    .sort((a, b) => (a.status === 'inflight' ? 0 : 1) - (b.status === 'inflight' ? 0 : 1));
}
export type { LocalReadingStateRecord, LocalAnnotationRecord };
