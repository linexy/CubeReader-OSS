import type { AnnotationValue, Book } from '@cubereader/shared';
import Dexie from 'dexie';
import type { ReaderDatabase } from '../database';
import type { AnchorResolution, LocalAnnotationRecord, LocalReadingStateRecord } from '../schema';
import { anchorFingerprint, anchorIdentity, anchorInput } from '../../reader/anchors';
import { ENGINE_VERSION, TRANSFORM_VERSION } from '../../reader/engine/versions';
import { isolatedAnnotationMessage } from '../../sync/payload';
import { totalReadingTime, type TimeSpan } from '../../local/ReadingTime';

export interface NotebookEntry {
  value: AnnotationValue;
  book: Book | null;
  anchor: AnchorResolution | null;
  pending: boolean;
  syncIssue?: string | null;
}

/** Pure summary shared by the notebook overview; the page keeps its existing live subscriptions. */
export function summarizeNotebook(data: {
  books: readonly Book[];
  notes: readonly LocalAnnotationRecord[];
  states: readonly LocalReadingStateRecord[];
  time: readonly (TimeSpan & { bookId: string })[];
}) {
  const books = new Map(data.books.map((book) => [book.id, book]));
  const progress = new Map(data.states.map((row) => [row.bookId, row.effective?.progress ?? 0]));
  const finished = new Set(
    data.states.filter((row) => row.effective?.finishedAt !== undefined).map((row) => row.bookId),
  );
  const grouped = new Map<
    string,
    {
      id: string;
      book: Book | undefined;
      count: number;
      time: number;
      progress: number;
      finished: boolean;
    }
  >();
  let noteCount = 0;
  for (const row of data.notes) {
    if (!row.effective || row.effective.deletedAt !== null) continue;
    const id = row.bookId;
    let group = grouped.get(id);
    if (!group) {
      group = {
        id,
        book: books.get(id),
        count: 0,
        time: 0,
        progress: progress.get(id) ?? 0,
        finished: finished.has(id),
      };
      grouped.set(id, group);
    }
    group.count++;
    noteCount++;
  }
  const times = new Map<string, TimeSpan[]>();
  for (const row of data.time) {
    const bookId = row.bookId;
    if (!grouped.has(bookId)) continue;
    const spans = times.get(bookId) ?? [];
    spans.push(row);
    times.set(bookId, spans);
  }
  for (const [bookId, spans] of times) grouped.get(bookId)!.time = totalReadingTime(spans);
  return {
    books,
    progress,
    grouped: [...grouped.values()],
    noteCount,
  };
}

export class NotebookRepository {
  private readonly fingerprints = new Map<
    string,
    { bookId: string; identity: string; promise: Promise<string> }
  >();
  constructor(private readonly db: ReaderDatabase) {}
  private fingerprint(value: AnnotationValue): Promise<string> {
    const input = anchorInput(value);
    const identity = anchorIdentity(input);
    const cached = this.fingerprints.get(value.id);
    if (cached?.bookId === value.bookId && cached.identity === identity) return cached.promise;
    const promise = anchorFingerprint(input);
    const entry = { bookId: value.bookId, identity, promise };
    this.fingerprints.set(value.id, entry);
    // A repository can outlive many open books; retain a bounded working set.
    if (this.fingerprints.size > 4096)
      this.fingerprints.delete(this.fingerprints.keys().next().value!);
    void promise.catch(() => {
      if (this.fingerprints.get(value.id) === entry) this.fingerprints.delete(value.id);
    });
    return promise;
  }
  async view(bookId?: string) {
    const snapshot = await this.db.transaction(
      'r',
      [
        this.db.books,
        this.db.annotations,
        this.db.anchorResolutions,
        this.db.mutations,
        this.db.localRecoveries,
        this.db.syncMeta,
      ],
      async () => {
        const records = bookId
          ? await this.db.annotations.where('bookId').equals(bookId).toArray()
          : await this.db.annotations.toArray();
        const singleBook = bookId ? await this.db.books.get(bookId) : undefined;
        return {
          books: bookId ? (singleBook ? [singleBook] : []) : await this.db.books.toArray(),
          records,
          anchors: bookId
            ? await this.db.anchorResolutions.where('bookId').equals(bookId).toArray()
            : await this.db.anchorResolutions.toArray(),
          pending: bookId
            ? await this.db.mutations
                .where('[entityType+entityId]')
                .anyOf(records.map((row) => ['annotation', row.id]))
                .toArray()
            : await this.db.mutations
                .where('[entityType+entityId]')
                .between(['annotation', Dexie.minKey], ['annotation', Dexie.maxKey], true, true)
                .toArray(),
          local: bookId
            ? await this.db.localRecoveries.where('bookId').equals(bookId).toArray()
            : await this.db.localRecoveries.toArray(),
          meta: await this.db.syncMeta.get('main'),
        };
      },
    );
    const books = new Map(snapshot.books.map((book) => [book.id, book]));
    const currentIds = new Set(snapshot.records.map((row) => row.id));
    for (const [id, cached] of this.fingerprints)
      if ((!bookId || cached.bookId === bookId) && !currentIds.has(id))
        this.fingerprints.delete(id);
    const anchors = new Map<string, AnchorResolution>();
    for (const anchor of snapshot.anchors) {
      if (
        anchor.bookSha256 !== books.get(anchor.bookId)?.sha256 ||
        anchor.engineVersion !== ENGINE_VERSION ||
        anchor.transformVersion !== TRANSFORM_VERSION
      )
        continue;
      const key = JSON.stringify([anchor.annotationId, anchor.bookId, anchor.anchorFingerprint]);
      if ((anchors.get(key)?.checkedAt ?? -1) < anchor.checkedAt) anchors.set(key, anchor);
    }
    const pending = new Set(snapshot.pending.map((intent) => intent.entityId));
    const isolated = new Map(
      snapshot.pending
        .filter((intent) => intent.syncIssue)
        .map((intent) => [intent.entityId, intent]),
    );
    // Hashing runs outside the IDB transaction. No font, EPUB or network reads are involved.
    const entries: NotebookEntry[] = await Promise.all(
      snapshot.records.flatMap((row) => {
        const value = row.effective;
        if (!value) return [];
        return [
          (async () => {
            const book = books.get(value.bookId) ?? null;
            const fingerprint = await this.fingerprint(value);
            const anchor =
              anchors.get(JSON.stringify([value.id, value.bookId, fingerprint])) ?? null;
            const issue = isolated.get(value.id);
            return {
              value,
              book,
              anchor,
              pending: pending.has(value.id),
              syncIssue: issue ? isolatedAnnotationMessage(issue, book, row.canonical) : null,
            };
          })(),
        ];
      }),
    );
    entries.sort(
      (a, b) => a.value.createdAt - b.value.createdAt || a.value.id.localeCompare(b.value.id),
    );
    const drafts = snapshot.local
      .filter((value) => value.reason === 'EDITOR_DRAFT')
      .sort((a, b) => b.createdAt - a.createdAt);
    return { books: snapshot.books, entries, drafts, meta: snapshot.meta };
  }
}
export type NotebookView = Awaited<ReturnType<NotebookRepository['view']>>;
