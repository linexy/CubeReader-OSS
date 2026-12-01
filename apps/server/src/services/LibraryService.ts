import { randomUUID } from 'node:crypto';
import type { Book, UpdateBookRequest } from '@cubereader/shared';
import type { Config } from '../config';
import type { LibraryRepository } from '../repositories/LibraryRepository';
import { AppError, isStorageFailure, storageError } from '../utils/errors';
import type { Logger } from '../utils/logger';
import type { StorageService } from './StorageService';
import type { EpubService } from './EpubService';
import { receiveUpload } from './receiveUpload';

export class LibraryService {
  private uploads = new Set<AbortController>();
  private stopping = false;
  constructor(
    readonly repository: LibraryRepository,
    readonly storage: StorageService,
    private readonly epub: EpubService,
    private readonly config: Config,
    private readonly log: Logger,
  ) {}
  async upload(
    request: Request,
    epoch: string | undefined,
  ): Promise<{ book: Book; restored: boolean }> {
    if (this.stopping) throw new AppError('SERVER_SHUTTING_DOWN', 503, '服务正在重启，请稍后重试');
    this.repository.assertEpoch(epoch);
    if (this.uploads.size >= 2)
      throw new AppError('UPLOAD_BUSY', 429, '正在导入其他书籍，请稍后再试', null, 3);
    const controller = new AbortController();
    this.uploads.add(controller);
    const signal = AbortSignal.any([request.signal, controller.signal]);
    const timer = setTimeout(
      () => controller.abort(new AppError('UPLOAD_TIMEOUT', 408, '上传超时，请重试')),
      this.config.uploadTimeoutMs,
    );
    let upload: Awaited<ReturnType<typeof receiveUpload>> | undefined;
    let releaseParser: (() => void) | undefined;
    try {
      const started = performance.now();
      releaseParser = this.epub.prepare();
      upload = await receiveUpload(request, this.storage, this.config, signal);
      const received = performance.now();
      const staged = upload;
      const duplicate = this.repository.bySha(staged.sha256);
      if (duplicate?.deletedAt === null)
        throw new AppError('BOOK_EXISTS', 409, '这本书已经在书架上', { bookId: duplicate.id });
      let metadata: Awaited<ReturnType<EpubService['inspect']>>;
      try {
        metadata = await this.epub.inspect(staged.file, staged.directory, signal);
      } catch (error) {
        if (error instanceof AppError && error.code === 'STORAGE_UNAVAILABLE')
          this.storage.markUnavailable();
        throw error;
      }
      const inspected = performance.now();
      return await this.storage.commitMutex.run(async () => {
        signal.throwIfAborted();
        this.repository.assertEpoch(epoch);
        await this.storage.assertWritable();
        const existing = this.repository.bySha(staged.sha256);
        if (existing?.deletedAt === null)
          throw new AppError('BOOK_EXISTS', 409, '这本书已经在书架上', { bookId: existing.id });
        const id = existing?.id ?? randomUUID();
        const ownedPaths: string[] = [];
        try {
          let paths: { filePath: string; coverPath: string | null };
          try {
            paths = await this.storage.install(staged.directory, id, metadata.hasCover, ownedPaths);
          } catch (error) {
            if (isStorageFailure(error)) this.storage.markUnavailable();
            throw storageError(error);
          }
          signal.throwIfAborted();
          const book = this.repository.db.sqlite
            .transaction(() => {
              this.repository.assertEpoch(epoch);
              const now = Date.now();
              const row = {
                id,
                sha256: staged.sha256,
                title: existing?.title ?? metadata.title,
                author: existing ? existing.author : metadata.author,
                language: metadata.language,
                identifier: metadata.identifier,
                publisher: metadata.publisher,
                ...paths,
                fileSize: staged.fileSize,
                coverMediaType: metadata.hasCover ? 'image/webp' : null,
                revision: (existing?.revision ?? 0) + 1,
                createdAt: existing?.createdAt ?? now,
                updatedAt: now,
                deletedAt: null,
              };
              this.repository.save(row);
              const value = this.repository.toBook(row);
              this.repository.appendBookChange(value);
              if (existing) this.repository.republishChildren(id);
              return value;
            })
            .immediate();
          this.log('info', existing ? 'book.restored' : 'book.imported', {
            bookId: id,
            bytes: staged.fileSize,
            receiveMs: Math.round(received - started),
            inspectMs: Math.round(inspected - received),
            commitMs: Math.round(performance.now() - inspected),
          });
          return { book, restored: Boolean(existing) };
        } catch (error) {
          await this.storage.cleanupPaths(ownedPaths, this.repository);
          throw error;
        }
      });
    } finally {
      clearTimeout(timer);
      try {
        if (upload) await this.storage.removeUpload(upload);
      } finally {
        releaseParser?.();
        this.uploads.delete(controller);
      }
    }
  }
  async update(id: string, request: UpdateBookRequest, epoch: string | undefined): Promise<Book> {
    return this.storage.commitMutex.run(async () => {
      await this.storage.assertWritable();
      return this.repository.db.sqlite
        .transaction(() => {
          this.repository.assertEpoch(epoch);
          const current = this.repository.active(id);
          if (current.revision !== request.baseRevision) this.conflict(current);
          const title = request.title ?? current.title;
          const author = request.author === undefined ? current.author : request.author;
          if (title === current.title && author === current.author)
            return this.repository.toBook(current);
          const row = {
            ...current,
            title,
            author,
            revision: current.revision + 1,
            updatedAt: Date.now(),
          };
          this.repository.save(row);
          const book = this.repository.toBook(row);
          this.repository.appendBookChange(book);
          return book;
        })
        .immediate();
    });
  }
  async delete(id: string, baseRevision: number, epoch: string | undefined): Promise<void> {
    await this.storage.commitMutex.run(async () => {
      await this.storage.assertWritable();
      const paths = this.repository.db.sqlite
        .transaction(() => {
          this.repository.assertEpoch(epoch);
          const current = this.repository.byId(id);
          if (!current) throw new AppError('BOOK_NOT_FOUND', 404, '找不到这本书');
          if (current.deletedAt !== null) return [];
          if (current.revision !== baseRevision) this.conflict(current);
          const now = Date.now();
          const row = {
            ...current,
            filePath: null,
            coverPath: null,
            coverMediaType: null,
            revision: current.revision + 1,
            deletedAt: now,
            updatedAt: now,
          };
          this.repository.save(row);
          this.repository.appendBookChange(this.repository.toBook(row));
          return [current.filePath, current.coverPath].filter((p): p is string => p !== null);
        })
        .immediate();
      await this.storage.cleanupPaths(paths, this.repository);
    });
  }
  private conflict(row: Parameters<LibraryRepository['toBook']>[0]): never {
    throw new AppError(
      'BOOK_REVISION_CONFLICT',
      409,
      '书籍信息已在其他页面更新，请查看新版本后重新提交',
      { current: this.repository.toBook(row) },
    );
  }
  async stop(): Promise<void> {
    this.stopping = true;
    for (const controller of this.uploads)
      controller.abort(new AppError('SERVER_SHUTTING_DOWN', 503, '服务正在重启，请稍后重试'));
    while (this.uploads.size) await new Promise((resolve) => setTimeout(resolve, 20));
    await this.epub.close();
  }
}
