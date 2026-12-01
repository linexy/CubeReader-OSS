import {
  DEFAULT_READER_PREFERENCES,
  ReaderPreferencesSchema,
  type ReaderPreferences,
  type Book,
} from '@cubereader/shared';
import { liveQuery } from 'dexie';
import type { ReaderDatabase } from '../db/database';
import { LocalReadingService } from '../local/LocalReadingService';
import { isAppUpdatePreparing, setPendingWork } from '../pwa/pendingWork';
import { BookSourceRepository } from './BookSourceRepository';
import { restorePreferences } from './preferences';
import { AnnotationController } from './AnnotationController';
import { TtsController } from './tts/TtsController';
import { HttpTtsClient } from './tts/client';
import { ListeningPositionStore, listeningStorage } from './tts/position';
import type { ReaderEngine } from './engine/ReaderEngine';
import {
  userIntent,
  type ReaderEventMap,
  type ReaderLocator,
  type ReaderSearchHit,
  type ReaderSession,
} from './engine/types';
interface Callbacks {
  ready: (event: ReaderEventMap['ready']) => void;
  relocated: (event: ReaderEventMap['relocated']) => void;
  selection: (event: ReaderEventMap['selection']) => void;
  dismissOverlays?: () => void;
  contentTapped?: (event: ReaderEventMap['contentTapped']) => void;
  image?: (event: ReaderEventMap['imageActivated']) => void;
  endRequested?: () => void;
  footnote?: (event: ReaderEventMap['footnoteActivated']) => void;
  link: (href: string) => void;
  error: (error: unknown) => void;
  saved: (state: 'saving' | 'saved' | 'failed') => void;
  typography?: (event: ReaderEventMap['typographyChanged']) => void;
  annotationActivated?: (
    id: string,
    rect: ReaderEventMap['annotationActivated']['viewportRect'],
  ) => void;
}
interface Run {
  engine: ReaderEngine;
  session: ReaderSession;
  progress: ProgressSaveQueue;
  abort: AbortController;
  unbind: (() => void)[];
  ready?: boolean;
  annotations?: AnnotationController;
  searchOrigin?: ReaderLocator;
  sourceIdentity?: { sha256: string; syncEpoch: string; generation: number };
  tts?: TtsController;
  ttsUnbind?: () => void;
}

type PendingProgress = { bookId: string; locator: ReaderLocator };
type SaveListener = (state: 'saving' | 'saved' | 'failed', error?: unknown) => void;

// A route can be torn down while IndexedDB is still writing. Keep that book's queue and
// retry candidate available to its next controller, rather than an unreachable session.
const progressQueues = new WeakMap<ReaderDatabase, Map<string, ProgressSaveQueue>>();
class ProgressSaveQueue {
  private writes: Promise<void> = Promise.resolve();
  private pending = 0;
  private key = `reading:${crypto.randomUUID()}`;
  private listeners = new Set<SaveListener>();
  private failure: { value: PendingProgress; error: unknown } | null = null;
  constructor(
    private readonly db: ReaderDatabase,
    private readonly bookId: string,
    private readonly release: () => void,
  ) {}
  subscribe(listener: SaveListener) {
    this.listeners.add(listener);
    this.notify(listener);
    return () => {
      this.listeners.delete(listener);
      this.releaseIfIdle();
    };
  }
  private notify(listener: SaveListener) {
    listener(
      this.pending ? 'saving' : this.failure ? 'failed' : 'saved',
      this.pending ? undefined : this.failure?.error,
    );
  }
  private releaseIfIdle() {
    if (!this.pending && !this.failure && !this.listeners.size) this.release();
  }
  private publish() {
    setPendingWork(this.key, this.pending > 0 || this.failure !== null);
    for (const listener of this.listeners) this.notify(listener);
    this.releaseIfIdle();
  }
  save(locator: ReaderLocator) {
    const value = { bookId: this.bookId, locator };
    this.pending++;
    this.publish();
    this.writes = this.writes.then(async () => {
      try {
        await new LocalReadingService(this.db).commitUserProgress(value);
        this.failure = null;
      } catch (error) {
        this.failure = { value, error };
      } finally {
        this.pending--;
        this.publish();
      }
    });
    return this.writes;
  }
  get unsaved() {
    return this.pending ? null : (this.failure?.value ?? null);
  }
  acknowledge(expected: PendingProgress | null) {
    if (this.pending || !expected || this.failure?.value !== expected) return;
    this.failure = null;
    this.publish();
  }
  async flush() {
    // A callback may accept another write while an earlier tail is settling.
    let tail: Promise<void>;
    do {
      tail = this.writes;
      await tail;
    } while (tail !== this.writes);
  }
}
function progressQueueFor(db: ReaderDatabase, bookId: string) {
  let queues = progressQueues.get(db);
  if (!queues) {
    queues = new Map();
    progressQueues.set(db, queues);
  }
  let queue = queues.get(bookId);
  if (!queue) {
    const owner = queues;
    queue = new ProgressSaveQueue(db, bookId, () => {
      if (owner.get(bookId) === queue) owner.delete(bookId);
    });
    queues.set(bookId, queue);
  }
  return queue;
}
export class ReaderController {
  private current: Run | null = null;
  private ticket = 0;
  private searchAbort: AbortController | null = null;
  private saves = new Set<ProgressSaveQueue>();
  private lastProgress: ProgressSaveQueue | null = null;
  private lastFailure: PendingProgress | null = null;
  private preferenceWrites: Promise<void> = Promise.resolve();
  private preferences: ReaderPreferences = { ...DEFAULT_READER_PREFERENCES };
  private preferenceRequest = 0;
  constructor(
    private readonly db: ReaderDatabase,
    private readonly factory: () => ReaderEngine,
    private readonly callbacks: Callbacks,
  ) {}
  private isCurrent(run: Run) {
    return this.current === run && !run.abort.signal.aborted;
  }
  private invalidate(run: Run | null) {
    if (run) {
      // Stop media while its chapter/CFI provider still exists.
      run.tts?.destroy();
      run.ttsUnbind?.();
      run.abort.abort();
      run.annotations?.close();
      run.unbind.forEach((off) => off());
    }
  }
  async openBook(bookId: string, container: HTMLElement) {
    const ticket = ++this.ticket,
      previous = this.current;
    this.current = null;
    this.cancelSearch();
    this.invalidate(previous);
    await previous?.engine.destroy();
    if (ticket !== this.ticket) return;
    const run: Run = {
      engine: this.factory(),
      session: { sessionId: crypto.randomUUID(), bookId },
      progress: progressQueueFor(this.db, bookId),
      abort: new AbortController(),
      unbind: [],
    };
    this.current = run;
    this.lastProgress = run.progress;
    this.saves.add(run.progress);
    run.unbind.push(
      run.progress.subscribe((state, error) => {
        if (!this.isCurrent(run)) return;
        this.lastFailure = state === 'failed' ? run.progress.unsaved : null;
        this.callbacks.saved(state);
        if (state === 'failed') this.callbacks.error(error);
      }),
    );
    try {
      const [source, state, prefs, meta] = await Promise.all([
        new BookSourceRepository(this.db).resolve(bookId, run.abort.signal),
        run.progress.flush().then(() => this.db.readingStates.get(bookId)),
        this.preferenceWrites.then(() => this.db.preferences.get('reader')),
        this.db.syncMeta.get('main'),
      ]);
      if (!this.isCurrent(run)) return;
      if (meta?.syncEpoch && !meta.pendingLogout)
        run.sourceIdentity = {
          sha256: source.sha256,
          syncEpoch: meta.syncEpoch,
          generation: meta.generation,
        };
      this.preferences = restorePreferences(prefs?.value);
      const bind = <K extends keyof ReaderEventMap>(
        name: K,
        handler: (event: ReaderEventMap[K]) => void,
      ) => {
        run.unbind.push(
          run.engine.on(name, (event) => {
            if (
              this.isCurrent(run) &&
              event.session.sessionId === run.session.sessionId &&
              event.session.bookId === bookId
            )
              handler(event);
          }),
        );
      };
      bind('ready', (event) =>
        this.callbacks.ready({
          ...event,
          completionRestored: Boolean(
            event.atEnd &&
            state?.effective?.finishedAt !== undefined &&
            state?.effective?.progress === 1,
          ),
        }),
      );
      bind('endRequested', () => {
        if (!run.searchOrigin) this.callbacks.endRequested?.();
      });
      bind('relocated', (event) => {
        this.callbacks.relocated(event);
        if (event.cause.source === 'user' && !run.searchOrigin)
          this.saveProgress(run, event.locator);
      });
      bind('selection', this.callbacks.selection);
      bind('dismissOverlays', () => this.callbacks.dismissOverlays?.());
      bind('contentTapped', (event) => this.callbacks.contentTapped?.(event));
      bind('imageActivated', (event) => this.callbacks.image?.(event));
      bind('footnoteActivated', (event) => this.callbacks.footnote?.(event));
      bind('annotationActivated', (event) =>
        this.callbacks.annotationActivated?.(event.annotationId, event.viewportRect),
      );
      bind('typographyChanged', (event) => this.callbacks.typography?.(event));
      bind('linkActivated', (event) => {
        if (event.external) this.callbacks.link(event.href);
      });
      bind('error', (event) => this.callbacks.error(event.error));
      await run.engine.mount(container);
      if (!this.isCurrent(run)) return;
      const openedPreferences = this.preferences;
      await run.engine.open(source, {
        session: run.session,
        initialLocator: state?.effective ?? null,
        preferences: openedPreferences,
        signal: run.abort.signal,
      });
      run.ready = true;
      if (this.isCurrent(run) && this.preferences !== openedPreferences)
        await run.engine.setPreferences(this.preferences);
      if (this.isCurrent(run)) {
        run.annotations = new AnnotationController(
          this.db,
          run.engine,
          run.session,
          source.sha256,
          run.abort.signal,
          (error) => {
            if (this.isCurrent(run)) this.callbacks.error(error);
          },
        );
        run.annotations.start();
      }
    } catch (error) {
      if (this.isCurrent(run)) {
        this.current = null;
        this.invalidate(run);
        this.callbacks.error(error);
      }
    } finally {
      if (!this.isCurrent(run)) await run.engine.destroy();
    }
  }
  private saveProgress(run: Run, locator: ReaderLocator) {
    void run.progress.save(locator);
  }
  retrySave() {
    const run = this.current;
    if (run?.progress.unsaved) this.saveProgress(run, run.progress.unsaved.locator);
  }
  acknowledgeUnsavedProgress() {
    this.lastProgress?.acknowledge(this.lastFailure);
  }
  getUnsavedProgress() {
    return this.lastProgress?.unsaved ?? null;
  }
  async flush() {
    await Promise.all([...this.saves].map((queue) => queue.flush()));
  }
  private engine() {
    if (!this.current) throw new Error('阅读器尚未就绪');
    return this.current.engine;
  }
  listening(book: Book): TtsController {
    const run = this.current;
    const source = run?.sourceIdentity;
    if (!run || !source || book.id !== run.session.bookId || book.sha256 !== source.sha256)
      throw new Error('听书尚未就绪，请重新打开这本书。');
    if (run.tts) return run.tts;
    const identity = {
      syncEpoch: source.syncEpoch,
      bookId: book.id,
      bookSha256: source.sha256,
    };
    const tts = new TtsController(
      run.engine,
      new HttpTtsClient(identity),
      new ListeningPositionStore(identity, listeningStorage()),
      { title: book.title, author: book.author },
    );
    run.tts = tts;
    const subscription = liveQuery(() =>
      this.db.transaction('r', [this.db.syncMeta, this.db.books], async () => ({
        meta: await this.db.syncMeta.get('main'),
        book: await this.db.books.get(book.id),
      })),
    ).subscribe({
      next: ({ meta, book: current }) => {
        if (!this.isCurrent(run)) return;
        if (
          !meta ||
          meta.syncEpoch !== source.syncEpoch ||
          meta.generation !== source.generation ||
          meta.pendingLogout ||
          !current ||
          current.deletedAt !== null ||
          current.sha256 !== source.sha256
        )
          tts.invalidate();
      },
      error: () => tts.invalidate('无法核对本机书库状态，请重新打开这本书。'),
    });
    run.ttsUnbind = () => subscription.unsubscribe();
    return tts;
  }
  stopListening() {
    const run = this.current;
    run?.tts?.destroy();
    run?.ttsUnbind?.();
    if (run) {
      delete run.tts;
      delete run.ttsUnbind;
    }
  }
  async goToListeningSentence() {
    if (isAppUpdatePreparing()) return;
    const run = this.current;
    const cfi = run?.tts?.sentenceCfi;
    if (!run || !cfi) return;
    if (run.searchOrigin) await this.endSearchPreview();
    if (!this.isCurrent(run)) return;
    // This is the only listening action that commits visual reading progress.
    await run.engine.goToCfi(cfi, userIntent('tts'));
    if (this.isCurrent(run)) run.engine.setTtsHighlight(cfi);
  }
  next() {
    if (isAppUpdatePreparing()) return Promise.resolve();
    return this.engine().next(userIntent('next'));
  }
  previous() {
    if (isAppUpdatePreparing()) return Promise.resolve();
    return this.engine().previous(userIntent('previous'));
  }
  goToHref(href: string) {
    if (isAppUpdatePreparing()) return Promise.resolve();
    return this.engine().goToHref(href, userIntent('toc'));
  }
  goToProgress(progress: number) {
    if (isAppUpdatePreparing()) return Promise.resolve();
    return this.engine().goToProgress(progress, userIntent('progress'));
  }
  goToSearchHit(hit: ReaderSearchHit) {
    if (isAppUpdatePreparing()) return Promise.resolve();
    const run = this.current;
    if (!run) return Promise.reject(new Error('阅读器尚未就绪'));
    const origin = run.searchOrigin ?? run.engine.getCurrentLocator();
    if (!origin) return Promise.reject(new Error('原阅读位置尚未就绪'));
    // Protect the complete lookup session, including page turns, scrolls and link navigation.
    run.searchOrigin = origin;
    return run.engine.goToCfi(hit.cfi, userIntent('search-result'));
  }
  async endSearchPreview() {
    const run = this.current;
    if (!run?.searchOrigin || isAppUpdatePreparing()) return;
    this.cancelSearch();
    await run.engine.goTo(run.searchOrigin, { source: 'restore' });
    // Keep the guard through the final relocation, and retain it if restoration fails.
    if (this.isCurrent(run)) delete run.searchOrigin;
  }
  async goToAnnotation(id: string) {
    if (isAppUpdatePreparing()) return;
    const run = this.current;
    if (!run?.annotations) throw new Error('阅读器尚未就绪');
    const result = await run.annotations.resolve(id);
    if (!this.isCurrent(run) || isAppUpdatePreparing()) return;
    if (result.status === 'resolved' || result.status === 'reanchored')
      await run.engine.goToCfi(result.resolvedCfi, userIntent('annotation'));
    else
      throw new Error(
        result.status === 'orphaned'
          ? '原文位置已无法定位，摘录和想法仍保留。'
          : '暂时无法定位，请重试。',
      );
  }
  clearSelection() {
    this.current?.engine.clearSelection();
  }
  setPreferences(preferences: ReaderPreferences) {
    if (isAppUpdatePreparing()) return Promise.reject(new Error('应用正在更新，请稍后重试'));
    const value = restorePreferences(ReaderPreferencesSchema.parse(preferences)),
      run = this.current;
    const request = ++this.preferenceRequest;
    this.preferences = value;
    const key = `preferences:${crypto.randomUUID()}`;
    setPendingWork(key, true);
    // Serialize durable writes, but do not make a new choice wait for an older font download.
    const write = this.preferenceWrites.then(async () => {
      await this.db.preferences.put({ key: 'reader', value });
    });
    this.preferenceWrites = write.catch(() => {});
    return write
      .then(async () => {
        if (request === this.preferenceRequest && run && this.isCurrent(run) && run.ready)
          await run.engine.setPreferences(value);
      })
      .catch(async (error) => {
        if (request === this.preferenceRequest)
          this.preferences = restorePreferences((await this.db.preferences.get('reader'))?.value);
        throw error;
      })
      .finally(() => setPendingWork(key, false));
  }
  updatePreferences(patch: Partial<ReaderPreferences>) {
    return this.setPreferences({ ...this.preferences, ...patch });
  }
  async search(
    query: string,
    onHits: (hits: ReaderSearchHit[], done: boolean) => void,
    onError?: (error: unknown) => void,
  ) {
    this.cancelSearch();
    const run = this.current;
    if (!run || !query.trim()) return;
    const abort = new AbortController();
    this.searchAbort = abort;
    try {
      for await (const batch of run.engine.search({
        searchId: crypto.randomUUID(),
        query,
        signal: abort.signal,
      })) {
        if (!this.isCurrent(run) || abort.signal.aborted) return;
        onHits(batch.hits, batch.done);
      }
    } catch (error) {
      if (this.isCurrent(run) && !abort.signal.aborted) {
        onHits([], true);
        (onError ?? this.callbacks.error)(error);
      }
    }
  }
  cancelSearch() {
    this.searchAbort?.abort();
    this.searchAbort = null;
    void this.current?.engine.clearSearch();
  }
  async close() {
    ++this.ticket;
    const run = this.current;
    this.current = null;
    this.cancelSearch();
    this.invalidate(run);
    await Promise.all([run?.engine.destroy(), this.flush()]);
  }
}
