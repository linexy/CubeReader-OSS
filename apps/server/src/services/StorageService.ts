import {
  mkdir,
  lstat,
  open,
  rename,
  readdir,
  rm,
  rmdir,
  stat,
  unlink,
  access,
} from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { EntityIdSchema } from '@cubereader/shared';
import type { Config } from '../config';
import type { LibraryRepository } from '../repositories/LibraryRepository';
import { AppError, isFsError, isStorageFailure, storageError } from '../utils/errors';
import type { Logger } from '../utils/logger';
import { Mutex } from '../utils/Mutex';

const managedFile = /^(books|covers)\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.(epub|webp)$/;
const maintenanceBatchSize = 16;
export class StorageService {
  readonly commitMutex = new Mutex();
  readonly activeUploads = new Set<string>();
  private fault = false;
  private sweeping: Promise<void> | null = null;
  private maintenanceStopped = false;
  constructor(
    readonly config: Config,
    private readonly log: Logger,
  ) {}
  absolute(relative: string): string {
    if (!managedFile.test(relative)) throw new Error('Invalid managed storage path');
    return path.join(this.config.dataDir, relative);
  }
  async initialize(): Promise<void> {
    try {
      await mkdir(this.config.dataDir, { recursive: true, mode: 0o750 });
      try {
        await access(path.join(this.config.dataDir, '.restore-in-progress.json'));
        throw new Error('Restore maintenance is incomplete; resume the restore before starting');
      } catch (error) {
        if (!isFsError(error, 'ENOENT')) throw error;
      }
      const root = await stat(this.config.dataDir);
      for (const name of ['books', 'covers', 'tmp']) {
        const target = path.join(this.config.dataDir, name);
        await mkdir(target, { recursive: true, mode: 0o750 });
        const info = await lstat(target);
        if (!info.isDirectory() || info.isSymbolicLink() || info.dev !== root.dev)
          throw new Error(`${name} must be a real directory on the DATA_DIR filesystem`);
      }
      await this.probe();
    } catch (error) {
      this.fault = true;
      this.log('error', 'storage.startup_failed', {
        dataDir: this.config.dataDir,
        uid: process.getuid?.() ?? -1,
        gid: process.getgid?.() ?? -1,
      });
      throw error;
    }
  }
  async probe(clearFault = true): Promise<void> {
    const id = `.probe-${randomUUID()}`;
    const src = path.join(this.config.dataDir, 'tmp', id);
    const dst = path.join(this.config.dataDir, 'books', id);
    try {
      const handle = await open(src, 'wx', 0o600);
      try {
        await handle.writeFile('probe');
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(src, dst);
      await unlink(dst);
      if (clearFault) this.fault = false;
    } catch (error) {
      this.fault = true;
      throw storageError(error);
    } finally {
      await rm(src, { force: true }).catch(() => {});
      await rm(dst, { force: true }).catch(() => {});
    }
  }
  clearFault(): void {
    this.fault = false;
  }
  async assertWritable(): Promise<void> {
    if (this.fault) throw new AppError('STORAGE_UNAVAILABLE', 503, '存储检查未通过，请稍后重试');
    try {
      await access(this.config.dataDir, constants.W_OK | constants.R_OK);
    } catch (error) {
      this.fault = true;
      throw storageError(error);
    }
  }
  async assertIntegrity(repository: LibraryRepository): Promise<void> {
    const inspect = async (relative: string) => {
      const info = await lstat(this.absolute(relative));
      if (!info.isFile() || info.isSymbolicLink()) throw new Error('Not a regular file');
    };
    for (const relative of repository.allFiles()) {
      try {
        await inspect(relative);
      } catch {
        // Deletion may retire this snapshot's generation while lstat is in flight. Only
        // fault on a still-referenced path that is also invalid at the commit boundary.
        await this.commitMutex.run(async () => {
          if (!repository.isReferenced(relative)) return;
          try {
            await inspect(relative);
          } catch {
            this.markFault(relative);
            throw new AppError('STORAGE_FILE_MISSING', 503, '数据库引用的文件缺失，请检查数据目录');
          }
        });
      }
    }
  }
  markFault(relative: string): void {
    this.fault = true;
    this.log('error', 'storage.file_missing', { path: relative });
  }
  markUnavailable(): void {
    this.fault = true;
    this.log('error', 'storage.write_failed');
  }
  async createUpload(): Promise<{ id: string; directory: string; file: string }> {
    await this.assertWritable();
    const id = randomUUID();
    const directory = path.join(this.config.dataDir, 'tmp', id);
    this.activeUploads.add(id);
    try {
      await mkdir(directory, { mode: 0o700 });
    } catch (error) {
      this.activeUploads.delete(id);
      if (isStorageFailure(error)) this.markUnavailable();
      throw storageError(error);
    }
    return { id, directory, file: path.join(directory, 'book.epub') };
  }
  async removeUpload(upload: { id: string; directory: string }): Promise<void> {
    this.activeUploads.delete(upload.id);
    try {
      await rm(upload.directory, { recursive: true, force: true });
    } catch {
      this.log('warn', 'storage.upload_cleanup_pending', { uploadId: upload.id });
    }
  }
  async syncFile(file: string): Promise<void> {
    const handle = await open(file, 'r+');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  }
  async syncDirectory(directory: string): Promise<void> {
    const handle = await open(directory, 'r');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  }
  async install(
    uploadDirectory: string,
    bookId: string,
    hasCover: boolean,
    ownedPaths: string[],
  ): Promise<{ filePath: string; coverPath: string | null }> {
    EntityIdSchema.parse(bookId);
    const generation = randomUUID();
    const filePath = `books/${bookId}/${generation}.epub`;
    const coverPath = hasCover ? `covers/${bookId}/${generation}.webp` : null;
    for (const [source, target] of [
      ['book.epub', filePath],
      ...(coverPath ? [['cover.webp', coverPath]] : []),
    ] as [string, string][]) {
      const absolute = this.absolute(target);
      const directory = path.dirname(absolute);
      await mkdir(directory, { recursive: true, mode: 0o750 });
      await this.syncDirectory(path.dirname(directory));
      await this.syncFile(path.join(uploadDirectory, source));
      await rename(path.join(uploadDirectory, source), absolute);
      ownedPaths.push(target);
      await this.syncDirectory(directory);
      await this.syncDirectory(uploadDirectory);
    }
    return { filePath, coverPath };
  }
  /** Call only while holding commitMutex. Each exact generation is checked again. */
  async cleanupPaths(paths: readonly string[], repository: LibraryRepository): Promise<void> {
    for (const relative of paths) {
      if (repository.isReferenced(relative)) continue;
      try {
        await unlink(this.absolute(relative));
        await this.syncDirectory(path.dirname(this.absolute(relative)));
      } catch (error) {
        if (!isFsError(error, 'ENOENT'))
          this.log('warn', 'storage.orphan_cleanup_pending', { path: relative });
      }
    }
  }
  sweep(repository: LibraryRepository): Promise<void> {
    if (this.maintenanceStopped) return Promise.resolve();
    return (this.sweeping ??= this.runSweep(repository).finally(() => {
      this.sweeping = null;
    }));
  }
  async stopMaintenance(): Promise<void> {
    this.maintenanceStopped = true;
    // Timer callers report maintenance failures; a failed scan must still permit shutdown.
    await this.sweeping?.catch(() => {});
  }
  private async runSweep(repository: LibraryRepository): Promise<void> {
    const referenced = new Set(repository.allFiles());
    for (const entry of await readdir(path.join(this.config.dataDir, 'tmp'), {
      withFileTypes: true,
    })) {
      if (this.maintenanceStopped) return;
      if (
        !entry.isDirectory() ||
        !EntityIdSchema.safeParse(entry.name).success ||
        this.activeUploads.has(entry.name)
      )
        continue;
      // Upload IDs are never reused and are registered before mkdir, so inactive staging
      // directories can be removed without blocking commits or open resource handles.
      await this.removeUpload({
        id: entry.name,
        directory: path.join(this.config.dataDir, 'tmp', entry.name),
      });
    }
    for (const root of ['books', 'covers']) {
      if (this.maintenanceStopped) return;
      const directories = (
        await readdir(path.join(this.config.dataDir, root), {
          withFileTypes: true,
        })
      ).filter((entry) => entry.isDirectory() && EntityIdSchema.safeParse(entry.name).success);
      for (let offset = 0; offset < directories.length; offset += maintenanceBatchSize) {
        if (this.maintenanceStopped) return;
        // Bound directory I/O and keep the entire scan outside the commit lock.
        const scanned = await Promise.all(
          directories.slice(offset, offset + maintenanceBatchSize).map(async (directory) => {
            const relative = `${root}/${directory.name}`;
            const absolute = path.join(this.config.dataDir, relative);
            const entries = await readdir(absolute, { withFileTypes: true });
            const obsolete = entries
              .filter((entry) => entry.isFile())
              .map((entry) => `${relative}/${entry.name}`)
              .filter((file) => managedFile.test(file) && !referenced.has(file));
            return { relative, absolute, obsolete, empty: entries.length === 0 };
          }),
        );
        for (const { relative, absolute, obsolete, empty } of scanned) {
          if (!obsolete.length && !empty) continue;
          for (let start = 0; start < Math.max(1, obsolete.length); start += maintenanceBatchSize) {
            if (this.maintenanceStopped) return;
            await this.commitMutex.run(async () => {
              if (this.maintenanceStopped) return;
              // Installation can finish after the initial snapshot. Recheck every exact
              // generation only after its install-and-database-commit lock has been released.
              await this.cleanupPaths(
                obsolete.slice(start, start + maintenanceBatchSize),
                repository,
              );
              if (start + maintenanceBatchSize < obsolete.length) return;
              await rmdir(absolute).catch((error) => {
                if (!isFsError(error, 'ENOTEMPTY') && !isFsError(error, 'ENOENT'))
                  this.log('warn', 'storage.empty_directory_cleanup_pending', { path: relative });
              });
            });
          }
        }
      }
    }
  }
}
