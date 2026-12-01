import { liveQuery, type Subscription } from 'dexie';
import { canonicalJson, type AnnotationValue } from '@cubereader/shared';
import type { ReaderDatabase } from '../db/database';
import type { AnchorResolution } from '../db/schema';
import type { ReaderEngine } from './engine/ReaderEngine';
import type { ReaderAnchorResult, ReaderAnnotation, ReaderSession } from './engine/types';
import { anchorIdentity, anchorInput } from './anchors';
import type { ReaderTocItem } from './engine/types';

const RESTORE_BATCH_SIZE = 16;
const chapterPath = (href: string | null | undefined) => href?.split('#')[0] ?? '';

/** Observes committed effective values. A late resolver can never recreate a deleted annotation. */
export class AnnotationController {
  private subscription: Subscription | null = null;
  private resolving: AbortController | null = null;
  private stopped = new AbortController();
  private values: AnnotationValue[] = [];
  private entries = new Map<string, { value: AnnotationValue; identity: string }>();
  private results = new Map<string, { identity: string; result: ReaderAnchorResult }>();
  private painted = new Map<string, ReaderAnnotation>();
  private painting: Promise<void> = Promise.resolve();
  private activeBook = false;
  private generation = 0;
  constructor(
    private readonly db: ReaderDatabase,
    private readonly engine: ReaderEngine,
    private readonly session: ReaderSession,
    private readonly sha256: string,
    private readonly signal: AbortSignal,
    private readonly failed: (error: unknown) => void,
  ) {}

  start() {
    if (this.signal.aborted || this.stopped.signal.aborted) return;
    this.subscription = liveQuery(async () => ({
      book: await this.db.books.get(this.session.bookId),
      rows: await this.db.annotations.where('bookId').equals(this.session.bookId).toArray(),
    })).subscribe({
      next: ({ book, rows }) => {
        if (this.signal.aborted || this.stopped.signal.aborted) return;
        const activeBook = book?.sha256 === this.sha256 && book.deletedAt === null;
        const values = activeBook
          ? rows.flatMap((row) =>
              row.effective && row.effective.deletedAt === null ? [row.effective] : [],
            )
          : [];
        if (activeBook === this.activeBook && canonicalJson(values) === canonicalJson(this.values))
          return;
        this.activeBook = activeBook;
        this.values = values;
        this.entries = new Map(
          values.map((value) => [
            value.id,
            { value, identity: anchorIdentity(anchorInput(value)) },
          ]),
        );
        void this.refresh().catch((error) => {
          if (!this.signal.aborted && !this.stopped.signal.aborted) this.failed(error);
        });
      },
      error: this.failed,
    });
    this.signal.addEventListener('abort', () => this.close(), { once: true });
  }
  private paint(ids?: readonly string[]) {
    // Read the latest effective values inside the queue. A deletion or edit arriving while an
    // engine mutation is pending is reconciled after it, without replaying an obsolete snapshot.
    const painting = this.painting.then(async () => {
      for (const id of ids ?? new Set([...this.painted.keys(), ...this.results.keys()])) {
        if (this.signal.aborted || this.stopped.signal.aborted) return;
        const entry = this.entries.get(id);
        const cached = this.results.get(id);
        const result = entry && cached?.identity === entry.identity ? cached.result : null;
        const model: ReaderAnnotation | null =
          entry && result && (result.status === 'resolved' || result.status === 'reanchored')
            ? {
                id,
                cfi: result.resolvedCfi,
                kind: entry.value.kind,
                color: entry.value.color,
                hasNote: Boolean(entry.value.note?.trim()),
              }
            : null;
        const previous = this.painted.get(id);
        if (!model) {
          if (previous) {
            await this.engine.removeAnnotation(id);
            this.painted.delete(id);
          }
        } else if (
          !previous ||
          previous.cfi !== model.cfi ||
          previous.kind !== model.kind ||
          previous.color !== model.color ||
          previous.hasNote !== model.hasNote
        ) {
          if (previous) await this.engine.updateAnnotation(model);
          else await this.engine.addAnnotation(model);
          if (!this.signal.aborted && !this.stopped.signal.aborted) this.painted.set(id, model);
        }
      }
    });
    this.painting = painting.catch(() => {});
    return painting;
  }
  private async storeResult(
    value: AnnotationValue,
    result: ReaderAnchorResult,
    signal: AbortSignal,
  ) {
    if (
      signal.aborted ||
      this.signal.aborted ||
      result.session.sessionId !== this.session.sessionId ||
      result.session.bookId !== this.session.bookId ||
      result.annotationId !== value.id
    )
      return false;
    return this.db.transaction(
      'rw',
      [this.db.books, this.db.annotations, this.db.anchorResolutions],
      async () => {
        const [book, row] = await Promise.all([
          this.db.books.get(value.bookId),
          this.db.annotations.get(value.id),
        ]);
        if (
          signal.aborted ||
          this.signal.aborted ||
          !book ||
          book.deletedAt !== null ||
          book.sha256 !== this.sha256 ||
          !row?.effective ||
          row.effective.deletedAt !== null ||
          anchorIdentity(anchorInput(row.effective)) !== anchorIdentity(anchorInput(value))
        )
          return false;
        const {
          session: _session,
          annotationId,
          anchorFingerprint,
          engineVersion,
          transformVersion,
          ...outcome
        } = result;
        const cached: AnchorResolution = {
          key: [annotationId, this.sha256, anchorFingerprint, engineVersion, transformVersion].join(
            ':',
          ),
          annotationId,
          bookId: value.bookId,
          bookSha256: this.sha256,
          anchorFingerprint,
          engineVersion,
          transformVersion,
          result: outcome,
          checkedAt: Date.now(),
        };
        const findLabel = (items: ReaderTocItem[]): string | undefined => {
          for (const item of items) {
            if (item.href.split('#')[0] === value.chapterHref?.split('#')[0]) return item.label;
            const child = findLabel(item.children);
            if (child) return child;
          }
        };
        const chapterLabel = findLabel(this.engine.getToc());
        if (chapterLabel) cached.chapterLabel = chapterLabel;
        await this.db.anchorResolutions.put(cached);
        return true;
      },
    );
  }
  private async refresh() {
    const generation = ++this.generation;
    this.resolving?.abort();
    const abort = new AbortController();
    this.resolving = abort;
    const signal = AbortSignal.any([this.signal, this.stopped.signal, abort.signal]);
    for (const [id, cached] of this.results)
      if (this.entries.get(id)?.identity !== cached.identity) this.results.delete(id);
    await this.paint();
    if (signal.aborted) return;
    const pending = this.values.filter((value) => !this.results.has(value.id));
    if (!pending.length) return;
    // Keep one resolver iterator so its chapter DOM cache survives batch boundaries. Grouping
    // by chapter avoids repeatedly loading the same documents when IDs interleave chapters.
    const chapters = new Map<string, AnnotationValue[]>();
    for (const value of pending) {
      const chapter = chapterPath(value.chapterHref);
      if (!chapters.has(chapter)) chapters.set(chapter, []);
      chapters.get(chapter)!.push(value);
    }
    const currentChapter = chapterPath(this.engine.getCurrentLocator()?.chapterHref);
    const ordered = chapters.get(currentChapter) ?? [];
    chapters.delete(currentChapter);
    const inputs = [...ordered, ...Array.from(chapters.values()).flat()];
    const source = new Map(inputs.map((value) => [value.id, value]));
    let restored = 0;
    try {
      for await (const result of this.engine.resolveAnchors(inputs.map(anchorInput), { signal })) {
        if (signal.aborted || generation !== this.generation) return;
        const value = source.get(result.annotationId);
        if (!value || !(await this.storeResult(value, result, signal))) continue;
        if (signal.aborted || generation !== this.generation) return;
        this.results.set(value.id, { identity: anchorIdentity(anchorInput(value)), result });
        await this.paint([value.id]);
        // A fast resolver/cache must still leave time for page turns and other reader input.
        if (++restored % RESTORE_BATCH_SIZE === 0)
          await new Promise<void>((done) => setTimeout(done, 0));
      }
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }
  async resolve(id: string): Promise<ReaderAnchorResult> {
    const signal = AbortSignal.any([this.signal, this.stopped.signal]);
    signal.throwIfAborted();
    const row = await this.db.annotations.get(id);
    signal.throwIfAborted();
    if (!row?.effective || row.effective.deletedAt !== null || row.bookId !== this.session.bookId)
      throw new Error('这条笔记已删除');
    for await (const result of this.engine.resolveAnchors([anchorInput(row.effective)], {
      signal,
    })) {
      if (await this.storeResult(row.effective, result, signal)) {
        signal.throwIfAborted();
        this.results.set(id, { identity: anchorIdentity(anchorInput(row.effective)), result });
        await this.paint([id]);
        return result;
      }
    }
    signal.throwIfAborted();
    throw new Error('笔记已变化，请重试定位');
  }
  close() {
    this.subscription?.unsubscribe();
    this.subscription = null;
    this.stopped.abort();
    this.resolving?.abort();
    this.results.clear();
    this.entries.clear();
    this.values = [];
    this.painted.clear();
  }
}
