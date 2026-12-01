import type { ReaderDatabase } from '../db/database';
import type { Book, OfflineBookFile, OfflineFileProblem, SyncMeta } from '../db/schema';
import { ApiError, ConnectionError } from '../api/client';
import {
  fileProblem,
  hashBookBlob,
  inspectBookBlob,
  sameDownload,
  snapshotBookBlob,
} from '../offline/files';
import { DownloadSpaceError, isQuotaError } from '../offline/DeviceStorage';
import type { ReaderBookSource } from './engine/types';

export type DownloadPhase = 'downloading' | 'verifying' | 'saving';

interface VerificationOptions {
  onlyChanged?: boolean;
  beforeCheck?: () => Promise<void>;
}
type VerificationCache = Map<string, { key: string; problem: OfflineFileProblem | null }>;
// Reader sessions have separate repositories but use the same database instance.
// Remember only identities, so a completed opening/download also avoids a later background hash.
const verificationCaches = new WeakMap<ReaderDatabase, VerificationCache>();

const bookIdentity = (book: Book | undefined) =>
  JSON.stringify([book?.id, book?.sha256, book?.fileSize, book?.deletedAt]);
const libraryIdentity = (meta: SyncMeta | undefined) =>
  JSON.stringify([
    meta?.generation,
    meta?.syncEpoch,
    meta?.bootstrapComplete,
    meta?.mode,
    meta?.pendingLogout,
  ]);
const verificationKey = (
  book: Book | undefined,
  file: OfflineBookFile,
  meta: SyncMeta | undefined,
  problem = file.invalidReason ?? null,
) =>
  file.downloadId
    ? JSON.stringify([
        libraryIdentity(meta),
        bookIdentity(book),
        file.downloadId,
        file.sha256,
        file.downloadedAt,
        file.blob instanceof Blob ? file.blob.size : null,
        problem,
      ])
    : null;

export class BookSourceRepository {
  private readonly checkedDownloads: VerificationCache;
  constructor(private readonly db: ReaderDatabase) {
    const cache = verificationCaches.get(db) ?? new Map();
    verificationCaches.set(db, cache);
    this.checkedDownloads = cache;
  }
  private rememberCheck(
    book: Book | undefined,
    file: OfflineBookFile,
    meta: SyncMeta | undefined,
    problem: OfflineFileProblem | null,
  ) {
    const key = verificationKey(book, file, meta, problem);
    if (key) this.checkedDownloads.set(file.bookId, { key, problem });
    else this.checkedDownloads.delete(file.bookId);
  }
  private downloadSnapshot(bookId: string) {
    return this.db.transaction(
      'r',
      [this.db.books, this.db.bookFiles, this.db.syncMeta],
      async () => ({
        book: await this.db.books.get(bookId),
        file: await this.db.bookFiles.get(bookId),
        meta: await this.db.syncMeta.get('main'),
      }),
    );
  }
  async resolve(bookId: string, signal?: AbortSignal): Promise<ReaderBookSource> {
    const { book, file: local, meta } = await this.downloadSnapshot(bookId);
    if (!meta?.bootstrapComplete) throw new Error('此设备尚未准备好书架，请先连接服务器');
    if (!book || book.deletedAt !== null) throw new Error('书籍不在当前书架中');
    signal?.throwIfAborted();
    const verified = local ? await this.checkFile(book, local, meta, signal, true) : null;
    if (verified && !verified.current) throw new Error('书籍状态已改变，请返回书架重新打开');
    if (verified?.blob) return { bookId, sha256: book.sha256, kind: 'local', blob: verified.blob };
    if (!navigator.onLine) throw new Error('此书尚未下载到设备，请联网后打开或下载');
    return { bookId, sha256: book.sha256, kind: 'remote', url: `/api/v1/books/${bookId}/file` };
  }
  private async checkFile(
    book: Book | undefined,
    file: OfflineBookFile,
    meta: SyncMeta | undefined,
    signal?: AbortSignal,
    copyForReading = false,
  ) {
    let problem = fileProblem(book, file, false);
    let blob: Blob | null = null;
    if (!problem) {
      try {
        const inspected = copyForReading
          ? await snapshotBookBlob(file.blob, signal)
          : { ...(await inspectBookBlob(file.blob, signal)), blob: null };
        if (inspected.sha256 !== book!.sha256) problem = 'checksum';
        else blob = inspected.blob;
      } catch (error) {
        signal?.throwIfAborted();
        if (isQuotaError(error)) throw error;
        problem = 'unreadable';
      }
    }
    signal?.throwIfAborted();
    let checkedCurrent = false;
    const current = await this.db
      .transaction('rw', [this.db.books, this.db.bookFiles, this.db.syncMeta], async () => {
        signal?.throwIfAborted();
        const current = await this.db.bookFiles.get(file.bookId);
        const currentBook = await this.db.books.get(file.bookId);
        const currentMeta = await this.db.syncMeta.get('main');
        if (
          !current ||
          !sameDownload(current, file) ||
          bookIdentity(currentBook) !== bookIdentity(book) ||
          libraryIdentity(currentMeta) !== libraryIdentity(meta)
        )
          return false;
        checkedCurrent = true;
        if (blob || problem !== (current.invalidReason ?? null)) {
          const next = { ...current };
          if (problem) next.invalidReason = problem;
          else delete next.invalidReason;
          if (blob) next.lastAccessedAt = Date.now();
          await this.db.bookFiles.put(next);
        }
        signal?.throwIfAborted();
        return true;
      })
      .catch((error: unknown) => {
        // A quota failure in bookkeeping must not block an already verified reading snapshot.
        if (blob && checkedCurrent && isQuotaError(error)) return true;
        throw error;
      });
    signal?.throwIfAborted();
    if (current) this.rememberCheck(book, file, meta, problem);
    else this.checkedDownloads.delete(file.bookId);
    return { problem, blob, current };
  }
  async verifyDownloads(signal?: AbortSignal, options: VerificationOptions = {}): Promise<number> {
    signal?.throwIfAborted();
    let invalid = 0;
    const ids = await this.db.bookFiles.toCollection().primaryKeys();
    const currentIds = new Set(ids);
    for (const id of this.checkedDownloads.keys())
      if (!currentIds.has(id)) this.checkedDownloads.delete(id);
    for (const id of ids) {
      signal?.throwIfAborted();
      let snapshot = await this.downloadSnapshot(id);
      if (!snapshot.file) continue;
      const key = verificationKey(snapshot.book, snapshot.file, snapshot.meta);
      const previous = this.checkedDownloads.get(id);
      if (options.onlyChanged && key && previous?.key === key) {
        if (previous.problem) invalid++;
        continue;
      }
      await options.beforeCheck?.();
      signal?.throwIfAborted();
      // An idle delay can outlive an IDB Blob handle when another action rewrites its record.
      if (options.beforeCheck) snapshot = await this.downloadSnapshot(id);
      const { book, file, meta } = snapshot;
      if (!file) continue;
      // Opening or downloading this file may have completed its check during the idle delay.
      const completed = options.onlyChanged ? this.checkedDownloads.get(id) : undefined;
      if (completed && completed.key === verificationKey(book, file, meta)) {
        if (completed.problem) invalid++;
        continue;
      }
      const result = await this.checkFile(book, file, meta, signal);
      if (!result.current) continue;
      if (result.problem) invalid++;
    }
    signal?.throwIfAborted();
    return invalid;
  }
  async downloads() {
    return this.db.transaction(
      'r',
      [this.db.books, this.db.bookFiles, this.db.syncMeta],
      async () => {
        const books = new Map((await this.db.books.toArray()).map((book) => [book.id, book]));
        const files = (await this.db.bookFiles.toArray()).map((file) => {
          const book = books.get(file.bookId);
          return {
            bookId: file.bookId,
            book: book ?? null,
            title: book?.title ?? '不在当前书架中的 EPUB',
            size: file.blob instanceof Blob ? file.blob.size : 0,
            downloadedAt: file.downloadedAt,
            lastAccessedAt: file.lastAccessedAt,
            problem: fileProblem(book, file) as OfflineFileProblem | null,
          };
        });
        return { files, meta: await this.db.syncMeta.get('main') };
      },
    );
  }
  async download(
    bookId: string,
    signal: AbortSignal,
    onProgress: (percent: number) => void,
    onPhase: (phase: DownloadPhase) => void = () => {},
  ) {
    signal.throwIfAborted();
    const book = await this.db.books.get(bookId);
    if (!book || book.deletedAt !== null) throw new Error('书籍不存在');
    const context = await this.db.syncMeta.get('main');
    if (!context?.bootstrapComplete || context.mode !== 'ready' || context.pendingLogout)
      throw new Error('书架尚未准备好，请连接服务器后重试');
    onPhase('downloading');
    let response: Response;
    try {
      response = await fetch(`/api/v1/books/${bookId}/file`, {
        credentials: 'same-origin',
        cache: 'no-store',
        signal,
      });
    } catch (error) {
      signal.throwIfAborted();
      if (isQuotaError(error)) throw error;
      throw new ConnectionError();
    }
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 401)
        throw new ApiError('请登录后下载，此设备的内容会保留', 'AUTH_REQUIRED', 401, null, null);
      throw new Error('下载失败，请检查连接后重试');
    }
    const responseEpoch = response.headers.get('x-sync-epoch');
    if (responseEpoch && responseEpoch !== context.syncEpoch) {
      await response.body.cancel().catch(() => {});
      throw new Error('服务器书库已恢复或更换，请刷新书架后重新下载');
    }
    const reader = response.body.getReader();
    const chunks: BlobPart[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read().catch(() => {
          signal.throwIfAborted();
          throw new ConnectionError();
        });
        signal.throwIfAborted();
        if (done) break;
        size += value.byteLength;
        if (size > book.fileSize) throw new Error('下载大小与书籍信息不符');
        chunks.push(new Uint8Array(value));
        onProgress(Math.floor((size / book.fileSize) * 100));
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    if (size !== book.fileSize) throw new Error('下载校验失败，原有副本已保留');
    onPhase('verifying');
    const blob = new Blob(chunks, { type: 'application/epub+zip' });
    chunks.length = 0;
    const sha256 = await hashBookBlob(blob, signal);
    signal.throwIfAborted();
    if (size !== book.fileSize || sha256 !== book.sha256)
      throw new Error('下载校验失败，原有副本已保留');
    onPhase('saving');
    const file: OfflineBookFile = {
      bookId,
      blob,
      sha256,
      downloadId: crypto.randomUUID(),
      downloadedAt: Date.now(),
      lastAccessedAt: Date.now(),
    };
    try {
      await this.db.transaction(
        'rw',
        [this.db.books, this.db.bookFiles, this.db.syncMeta],
        async () => {
          signal.throwIfAborted();
          const current = await this.db.books.get(bookId);
          const meta = await this.db.syncMeta.get('main');
          if (
            !current ||
            current.deletedAt !== null ||
            current.sha256 !== sha256 ||
            current.fileSize !== size ||
            !meta?.bootstrapComplete ||
            meta.mode !== 'ready' ||
            meta.syncEpoch !== context.syncEpoch ||
            meta.generation !== context.generation ||
            meta.pendingLogout
          )
            throw new Error('书籍或连接状态已改变，请重新下载');
          await this.db.bookFiles.put(file);
          signal.throwIfAborted();
        },
      );
      this.rememberCheck(book, file, context, null);
    } catch (error) {
      if (isQuotaError(error)) throw new DownloadSpaceError(2 * size + 20 * 1024 * 1024, null);
      if (String(error).includes('Error preparing Blob'))
        throw new Error(
          '当前浏览器无法保存 EPUB 文件，请使用普通窗口重试。原有下载和阅读记录会保留。',
          { cause: error },
        );
      throw error;
    }
  }
  async removeDownload(bookId: string) {
    await this.db.bookFiles.delete(bookId);
    this.checkedDownloads.delete(bookId);
  }
}
