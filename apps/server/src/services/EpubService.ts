import { Worker } from 'node:worker_threads';
import type { Config } from '../config';
import type { EpubMetadata, WorkerResult } from '../epub/types';
import { AppError } from '../utils/errors';
import { Mutex } from '../utils/Mutex';

export class EpubService {
  private mutex = new Mutex();
  private pending = 0;
  private receiving = 0;
  private worker: Worker | null = null;
  private idle: NodeJS.Timeout | undefined;
  constructor(private readonly config: Config) {}

  /** Load the parser while the request body is arriving, then reuse it for nearby imports. */
  prepare(): () => void {
    this.getWorker();
    this.receiving++;
    clearTimeout(this.idle);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.receiving--;
      this.scheduleIdleClose();
    };
  }
  private getWorker(): Worker {
    if (this.worker) return this.worker;
    const url = import.meta.url.endsWith('.ts')
      ? new URL('../../dist/epub/worker.js', import.meta.url)
      : new URL('./epub/worker.js', import.meta.url);
    const worker = new Worker(url, { resourceLimits: { maxOldGenerationSizeMb: 256 } });
    const forget = () => {
      if (this.worker === worker) this.worker = null;
    };
    // Idle failures must not become unhandled errors. Active jobs also have their own listeners.
    worker.once('error', forget);
    worker.once('exit', forget);
    worker.unref();
    this.worker = worker;
    return worker;
  }
  private scheduleIdleClose() {
    clearTimeout(this.idle);
    if (this.pending || this.receiving || !this.worker) return;
    this.worker.unref();
    this.idle = setTimeout(() => {
      void this.close();
    }, 60_000);
    this.idle.unref();
  }
  async inspect(file: string, directory: string, signal: AbortSignal): Promise<EpubMetadata> {
    if (this.pending >= 2)
      throw new AppError('UPLOAD_BUSY', 429, '正在处理其他书籍，请稍后再试', null, 3);
    this.pending++;
    clearTimeout(this.idle);
    try {
      return await this.mutex.run(async () => {
        signal.throwIfAborted();
        const worker = this.getWorker();
        worker.ref();
        const {
          zipMaxEntries,
          zipMaxTotalBytes,
          zipMaxEntryBytes,
          zipMaxXmlBytes,
          coverMaxInputPixels,
        } = this.config;
        let timer: NodeJS.Timeout | undefined;
        let received = false;
        let onAbort: (() => void) | undefined;
        let onMessage: ((message: WorkerResult) => void) | undefined;
        let onError: (() => void) | undefined;
        let onExit: (() => void) | undefined;
        try {
          return await new Promise<EpubMetadata>((resolve, reject) => {
            timer = setTimeout(
              () => reject(new AppError('EPUB_VALIDATION_TIMEOUT', 422, 'EPUB 校验超时')),
              this.config.validationTimeoutMs,
            );
            onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
            onMessage = (message) => {
              received = true;
              if (message.ok) resolve(message.metadata);
              else
                reject(
                  new AppError(message.code, message.status, message.message, message.details),
                );
            };
            onError = () => reject(new AppError('INVALID_EPUB', 422, 'EPUB 校验进程无法完成解析'));
            onExit = () => reject(new AppError('INVALID_EPUB', 422, 'EPUB 校验进程已退出'));
            signal.addEventListener('abort', onAbort, { once: true });
            worker.once('message', onMessage);
            worker.once('error', onError);
            worker.once('exit', onExit);
            worker.postMessage({
              file,
              directory,
              limits: {
                zipMaxEntries,
                zipMaxTotalBytes,
                zipMaxEntryBytes,
                zipMaxXmlBytes,
                coverMaxInputPixels,
              },
            });
          });
        } finally {
          if (timer) clearTimeout(timer);
          if (onAbort) signal.removeEventListener('abort', onAbort);
          if (onMessage) worker.removeListener('message', onMessage);
          if (onError) worker.removeListener('error', onError);
          if (onExit) worker.removeListener('exit', onExit);
          // An interrupted parser must finish no work against a removed upload directory.
          if (!received || signal.aborted) {
            if (this.worker === worker) this.worker = null;
            await worker.terminate();
          }
        }
      });
    } finally {
      this.pending--;
      this.scheduleIdleClose();
    }
  }
  async close(): Promise<void> {
    clearTimeout(this.idle);
    const worker = this.worker;
    this.worker = null;
    await worker?.terminate();
  }
}
