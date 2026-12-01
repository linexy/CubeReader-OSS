import type { Book } from '@cubereader/shared';
import type { BookSourceRepository, DownloadPhase } from '../reader/BookSourceRepository';
import { DeviceStorage, DownloadSpaceError, isQuotaError } from './DeviceStorage';

export interface DownloadTask {
  book: Book;
  status: 'queued' | 'preparing' | DownloadPhase | 'cancelling' | 'cancelled' | 'failed';
  progress: number;
  error: string | null;
}
interface DownloadSnapshot {
  tasks: ReadonlyMap<string, DownloadTask>;
  removing: ReadonlySet<string>;
  checking: boolean;
  checkError: string | null;
}
interface Job {
  book: Book;
  abort: AbortController;
  started: boolean;
  done: Promise<void>;
  finish: () => void;
}
interface VerificationJob {
  abort: AbortController;
  done: Promise<void>;
}
interface Hooks {
  canStart: () => boolean;
  pending: (key: string, value: boolean) => void;
  reportError: (error: unknown) => void;
}

/** Only temporary task state lives here. A committed bookFiles record owns download truth. */
export class DownloadManager {
  private snapshot: DownloadSnapshot = {
    tasks: new Map(),
    removing: new Set(),
    checking: false,
    checkError: null,
  };
  private listeners = new Set<() => void>();
  private jobs = new Map<string, Job>();
  private active: Job | null = null;
  private checking: Promise<void> | null = null;
  private scheduledVerification: VerificationJob | null = null;
  constructor(
    private readonly source: BookSourceRepository,
    readonly storage: DeviceStorage,
    private readonly hooks: Hooks,
  ) {}
  getSnapshot = (): DownloadSnapshot => this.snapshot;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private publish(patch: Partial<DownloadSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    this.listeners.forEach((listener) => listener());
  }
  private task(bookId: string, patch: Partial<DownloadTask> | null) {
    const tasks = new Map(this.snapshot.tasks);
    if (patch === null) tasks.delete(bookId);
    else {
      const previous = tasks.get(bookId);
      if (previous) tasks.set(bookId, { ...previous, ...patch });
    }
    this.publish({ tasks });
  }
  start(book: Book): void {
    if (this.jobs.has(book.id) || this.snapshot.removing.has(book.id) || !this.hooks.canStart())
      return;
    let finish!: () => void;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    this.jobs.set(book.id, { book, abort: new AbortController(), started: false, done, finish });
    this.hooks.pending(`download:${book.id}`, true);
    const tasks = new Map(this.snapshot.tasks);
    tasks.set(book.id, { book, status: 'queued', progress: 0, error: null });
    this.publish({ tasks });
    void this.runNext();
  }
  private async runNext(): Promise<void> {
    if (this.active) return;
    const job = [...this.jobs.values()].find((candidate) => !candidate.started);
    if (!job) return;
    job.started = true;
    this.active = job;
    const id = job.book.id;
    const signal = job.abort.signal;
    this.task(id, { status: 'preparing' });
    try {
      await this.storage.prepareDownload(job.book.fileSize, signal);
      signal.throwIfAborted();
      if (!this.hooks.canStart()) throw new Error('连接服务器后可以重新下载');
      await this.source.download(
        id,
        signal,
        (progress) => this.task(id, { progress }),
        (status) => this.task(id, { status }),
      );
      this.task(id, null);
    } catch (error) {
      if (signal.aborted) this.task(id, { status: 'cancelled', error: null });
      else {
        const failure = isQuotaError(error) ? new DownloadSpaceError(0, null) : error;
        this.task(id, {
          status: 'failed',
          error: failure instanceof Error ? failure.message : '下载未完成，请重新尝试',
        });
        this.hooks.reportError(failure);
      }
    } finally {
      this.hooks.pending(`download:${id}`, false);
      this.jobs.delete(id);
      this.active = null;
      job.finish();
      void this.storage.refresh();
      if (this.hooks.canStart()) void this.runNext();
    }
  }
  cancel(bookId: string): void {
    const job = this.jobs.get(bookId);
    if (!job) return;
    job.abort.abort();
    if (job.started) this.task(bookId, { status: 'cancelling' });
    else {
      this.jobs.delete(bookId);
      this.hooks.pending(`download:${bookId}`, false);
      this.task(bookId, { status: 'cancelled' });
      job.finish();
    }
  }
  cancelAll(): void {
    for (const id of this.jobs.keys()) this.cancel(id);
  }
  dismiss(bookId: string): void {
    if (!this.jobs.has(bookId)) this.task(bookId, null);
  }
  async removeDownload(bookId: string): Promise<void> {
    if (this.snapshot.removing.has(bookId)) return;
    this.publish({ removing: new Set([...this.snapshot.removing, bookId]) });
    this.hooks.pending(`remove-download:${bookId}`, true);
    try {
      const job = this.jobs.get(bookId);
      this.cancel(bookId);
      await job?.done;
      await this.source.removeDownload(bookId);
      this.task(bookId, null);
    } finally {
      const removing = new Set(this.snapshot.removing);
      removing.delete(bookId);
      this.publish({ removing });
      this.hooks.pending(`remove-download:${bookId}`, false);
      void this.storage.refresh();
    }
  }
  /** Automatic maintenance waits for paint and yields between changed files. */
  scheduleVerification(): void {
    if (
      this.checking ||
      (this.scheduledVerification && !this.scheduledVerification.abort.signal.aborted)
    )
      return;
    const previous = this.scheduledVerification?.done;
    const job: VerificationJob = { abort: new AbortController(), done: Promise.resolve() };
    this.scheduledVerification = job;
    job.done = this.runScheduledVerification(job, previous);
  }
  cancelScheduledVerification(): void {
    this.scheduledVerification?.abort.abort();
  }
  private async runScheduledVerification(job: VerificationJob, previous?: Promise<void>) {
    const signal = job.abort.signal;
    let started = false;
    try {
      // A cancelled Blob read cannot be interrupted by the browser. Drain it before a new scan.
      await previous;
      await backgroundTurn(signal, true);
      await this.source.verifyDownloads(signal, {
        onlyChanged: true,
        beforeCheck: async () => {
          await backgroundTurn(signal);
          if (!started) {
            started = true;
            this.publish({ checking: true, checkError: null });
          }
        },
      });
    } catch (error) {
      if (!signal.aborted)
        this.publish({ checkError: error instanceof Error ? error.message : '本地文件检查未完成' });
    } finally {
      if (this.scheduledVerification === job) this.scheduledVerification = null;
      if (started && !this.checking) this.publish({ checking: false });
    }
  }
  /** Explicit checks always inspect every file, even when automatic checks already ran. */
  verifyDownloads(): Promise<void> {
    if (this.checking) return this.checking;
    const scheduled = this.scheduledVerification?.done;
    this.cancelScheduledVerification();
    this.publish({ checking: true, checkError: null });
    this.checking = (async () => {
      await scheduled;
      await this.source.verifyDownloads();
    })()
      .then(
        () => {},
        (error: unknown) => {
          this.publish({
            checkError: error instanceof Error ? error.message : '本地文件检查未完成',
          });
        },
      )
      .finally(() => {
        this.checking = null;
        this.publish({ checking: false });
      });
    return this.checking;
  }
}

/** Two frames guarantee a paint opportunity; Safari without idle callbacks gets a timer yield. */
function backgroundTurn(signal: AbortSignal, afterPaint = false): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    let cancel = () => {};
    const aborted = () => {
      cancel();
      reject(signal.reason);
    };
    const ready = () => {
      signal.removeEventListener('abort', aborted);
      if (signal.aborted) reject(signal.reason);
      else resolve();
    };
    signal.addEventListener('abort', aborted, { once: true });
    if (afterPaint && typeof requestAnimationFrame === 'function') {
      let frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(ready);
      });
      cancel = () => cancelAnimationFrame(frame);
    } else if (!afterPaint && typeof requestIdleCallback === 'function') {
      const idle = requestIdleCallback(ready, { timeout: 1000 });
      cancel = () => cancelIdleCallback(idle);
    } else {
      const timer = setTimeout(ready, 32);
      cancel = () => clearTimeout(timer);
    }
  });
}

export const isDownloadRunning = (task: DownloadTask | undefined): boolean =>
  !!task && task.status !== 'failed' && task.status !== 'cancelled';

export function downloadStatus(task: DownloadTask): string {
  switch (task.status) {
    case 'queued':
      return '等待下载';
    case 'preparing':
      return '正在检查存储空间';
    case 'downloading':
      return `正在下载 ${task.progress}%`;
    case 'verifying':
      return '正在校验文件';
    case 'saving':
      return '正在保存到设备';
    case 'cancelling':
      return '正在取消下载';
    case 'cancelled':
      return '下载已取消';
    case 'failed':
      return '下载未完成';
  }
}
