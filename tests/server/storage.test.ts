import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir, lstat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createApplication } from '../../apps/server/src/app';
import { readConfig } from '../../apps/server/src/config';
import type { BookRow } from '../../apps/server/src/repositories/LibraryRepository';

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  return { ...fs, readdir: vi.fn(fs.readdir), lstat: vi.fn(fs.lstat) };
});
const filesystem = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');

let directory: string;
let application: Awaited<ReturnType<typeof createApplication>>;
let releases: (() => void)[];
let pending: Promise<unknown>[];
beforeEach(async () => {
  releases = [];
  pending = [];
  vi.mocked(readdir).mockImplementation(filesystem.readdir);
  vi.mocked(lstat).mockImplementation(filesystem.lstat);
  directory = await mkdtemp(path.join(tmpdir(), 'cubereader-storage-test-'));
  application = await createApplication(
    readConfig({
      NODE_ENV: 'test',
      APP_ORIGIN: 'http://localhost:5173',
      DATA_DIR: directory,
      LOG_LEVEL: 'silent',
    }),
    { maintenanceTimer: false },
  );
});
afterEach(async () => {
  releases.forEach((release) => release());
  await Promise.allSettled(pending);
  vi.restoreAllMocks();
  await application?.close();
  await rm(directory, { recursive: true, force: true });
});
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  releases.push(resolve);
  return { promise, resolve };
}
function track<T>(value: T | Promise<T>): Promise<T> {
  const promise = Promise.resolve(value);
  pending.push(promise);
  return promise;
}
async function seed(count: number): Promise<BookRow[]> {
  const rows: BookRow[] = [];
  for (let i = 0; i < count; i++) {
    const id = randomUUID();
    const generation = randomUUID();
    const filePath = `books/${id}/${generation}.epub`;
    const coverPath = `covers/${id}/${generation}.webp`;
    await mkdir(path.dirname(application.storage.absolute(filePath)), { recursive: true });
    await mkdir(path.dirname(application.storage.absolute(coverPath)), { recursive: true });
    await writeFile(application.storage.absolute(filePath), 'epub');
    await writeFile(application.storage.absolute(coverPath), 'webp');
    rows.push({
      id,
      sha256: id.replaceAll('-', '').padStart(64, '0'),
      title: `Storage fixture ${i}`,
      author: null,
      language: null,
      identifier: null,
      publisher: null,
      filePath,
      coverPath,
      fileSize: 4,
      coverMediaType: 'image/webp',
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
      deletedAt: null,
    });
  }
  application.db.sqlite.transaction(() =>
    rows.forEach((row) => application.repository.save(row)),
  )();
  return rows;
}
function headers() {
  return {
    origin: 'http://localhost:5173',
    'content-type': 'application/json',
    'x-sync-epoch': application.repository.metadata().syncEpoch,
  };
}
async function promptly<T>(promise: Promise<T>): Promise<T | 'blocked'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<'blocked'>((resolve) => {
        timer = setTimeout(() => resolve('blocked'), 1000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
function pauseDirectoryScan(target: string) {
  const entered = deferred();
  const resume = deferred();
  let first = true;
  vi.mocked(readdir).mockImplementation((async (...args: Parameters<typeof readdir>) => {
    if (String(args[0]) === target && first) {
      first = false;
      entered.resolve();
      await resume.promise;
    }
    return filesystem.readdir(...args);
  }) as typeof readdir);
  return { entered, resume };
}

describe('background storage maintenance', () => {
  it('uses a bounded number of full-library reads while preserving live generations', async () => {
    const rows = await seed(32);
    const obsolete = `books/${rows[0]!.id}/${randomUUID()}.epub`;
    await writeFile(application.storage.absolute(obsolete), 'orphan');
    const allFiles = vi.spyOn(application.repository, 'allFiles');
    await application.storage.sweep(application.repository);
    expect(allFiles.mock.calls.length).toBeLessThanOrEqual(2);
    await expect(readFile(application.storage.absolute(obsolete))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    for (const row of rows) {
      expect(await readFile(application.storage.absolute(row.filePath!), 'utf8')).toBe('epub');
      expect(await readFile(application.storage.absolute(row.coverPath!), 'utf8')).toBe('webp');
    }
  });

  it('serves a book while an unrelated maintenance directory read is stalled', async () => {
    const [book] = await seed(1);
    const scan = pauseDirectoryScan(path.join(directory, 'books'));
    const maintenance = track(application.storage.sweep(application.repository));
    await scan.entered.promise;
    const resource = track(
      Promise.resolve(application.app.request(`/api/v1/books/${book!.id}/file`)).then(
        async (response) => ({
          status: response.status,
          body: await response.text(),
        }),
      ),
    );
    try {
      expect(await promptly(resource)).toEqual({ status: 200, body: 'epub' });
    } finally {
      scan.resume.resolve();
      await maintenance;
    }
  });

  it('rechecks a newly installed generation after its database commit before cleanup', async () => {
    const [template] = await seed(1);
    const scan = pauseDirectoryScan(path.join(directory, 'books'));
    const maintenance = track(application.storage.sweep(application.repository));
    await scan.entered.promise;
    const upload = await application.storage.createUpload();
    await writeFile(upload.file, 'new EPUB');
    const id = randomUUID();
    const installed = deferred();
    const commit = deferred();
    let paths: { filePath: string; coverPath: string | null } | undefined;
    const importing = track(
      application.storage.commitMutex.run(async () => {
        paths = await application.storage.install(upload.directory, id, false, []);
        installed.resolve();
        await commit.promise;
        application.repository.save({
          ...template!,
          id,
          sha256: id.replaceAll('-', '').padStart(64, '0'),
          ...paths,
          coverMediaType: null,
          fileSize: 8,
        });
      }),
    );
    try {
      expect(await promptly(installed.promise)).not.toBe('blocked');
      scan.resume.resolve();
      // Scan sees an installed path absent from its reference snapshot; cleanup must wait.
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(await readFile(application.storage.absolute(paths!.filePath), 'utf8')).toBe(
        'new EPUB',
      );
    } finally {
      scan.resume.resolve();
      commit.resolve();
      await Promise.all([maintenance, importing]);
      await application.storage.removeUpload(upload);
    }
    expect(await readFile(application.storage.absolute(paths!.filePath), 'utf8')).toBe('new EPUB');
    await application.storage.sweep(application.repository);
    expect(await readFile(application.storage.absolute(paths!.filePath), 'utf8')).toBe('new EPUB');
  });

  it('drains a running scan before closing SQLite and refuses later maintenance', async () => {
    await seed(1);
    const scan = pauseDirectoryScan(path.join(directory, 'books'));
    const maintenance = track(application.storage.sweep(application.repository));
    await scan.entered.promise;
    const close = track(application.close());
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(application.db.sqlite.open).toBe(true);
    scan.resume.resolve();
    await Promise.all([maintenance, close]);
    expect(application.db.sqlite.open).toBe(false);
    const allFiles = vi.spyOn(application.repository, 'allFiles');
    await expect(application.storage.sweep(application.repository)).resolves.toBeUndefined();
    expect(allFiles).not.toHaveBeenCalled();
  });

  it('coalesces overlapping scans and keeps active staging files', async () => {
    await seed(1);
    const upload = await application.storage.createUpload();
    await writeFile(upload.file, 'upload in progress');
    const abandoned = path.join(directory, 'tmp', randomUUID());
    await mkdir(abandoned);
    await writeFile(path.join(abandoned, 'partial.epub'), 'orphan');
    const scan = pauseDirectoryScan(path.join(directory, 'books'));
    const allFiles = vi.spyOn(application.repository, 'allFiles');
    const first = track(application.storage.sweep(application.repository));
    await scan.entered.promise;
    const second = track(application.storage.sweep(application.repository));
    scan.resume.resolve();
    await Promise.all([first, second]);
    expect(allFiles.mock.calls.length).toBeLessThanOrEqual(1);
    expect(await readFile(upload.file, 'utf8')).toBe('upload in progress');
    await expect(readdir(abandoned)).rejects.toMatchObject({ code: 'ENOENT' });
    await application.storage.removeUpload(upload);
  });
});

describe('health integrity checks', () => {
  it('does not fault the library when a snapshot path is legitimately deleted during the check', async () => {
    const [victim, survivor] = await seed(2);
    const entered = deferred();
    const resume = deferred();
    const target = application.storage.absolute(victim!.filePath!);
    let first = true;
    vi.mocked(lstat).mockImplementation((async (...args: Parameters<typeof lstat>) => {
      if (String(args[0]) === target && first) {
        first = false;
        entered.resolve();
        await resume.promise;
      }
      return filesystem.lstat(...args);
    }) as typeof lstat);
    const health = track(application.app.request('/api/v1/health'));
    await entered.promise;
    const deleted = await application.app.request(`/api/v1/books/${victim!.id}`, {
      method: 'DELETE',
      headers: headers(),
      body: JSON.stringify({ baseRevision: 1 }),
    });
    expect(deleted.status).toBe(204);
    resume.resolve();
    expect((await health).status).toBe(200);
    const updated = await application.app.request(`/api/v1/books/${survivor!.id}`, {
      method: 'PATCH',
      headers: headers(),
      body: JSON.stringify({ baseRevision: 1, title: 'Healthy library' }),
    });
    expect(updated.status).toBe(200);
  });

  it('keeps writes closed when the current database still references a genuinely missing file', async () => {
    const [book] = await seed(1);
    await rm(application.storage.absolute(book!.filePath!));
    expect((await application.app.request('/api/v1/health')).status).toBe(503);
    const response = await application.app.request(`/api/v1/books/${book!.id}`, {
      method: 'PATCH',
      headers: headers(),
      body: JSON.stringify({ baseRevision: 1, title: 'Must remain blocked' }),
    });
    expect(response.status).toBe(503);
    expect((await response.json()).error.code).toBe('STORAGE_UNAVAILABLE');
    await writeFile(application.storage.absolute(book!.filePath!), 'epub');
    expect((await application.app.request('/api/v1/health')).status).toBe(200);
  });
});
