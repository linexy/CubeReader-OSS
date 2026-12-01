import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readdir, rm, readFile, writeFile, mkdir, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApplication } from '../../apps/server/src/app';
import { readConfig, type Config } from '../../apps/server/src/config';
import * as schema from '../../apps/server/src/db/schema';
import { makeEpub, makePng, corruptCentralEntry } from '../helpers/epub';

let directory: string;
let config: Config;
let application: Awaited<ReturnType<typeof createApplication>>;
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'cubereader-server-'));
  config = readConfig({
    NODE_ENV: 'test',
    APP_ORIGIN: 'http://localhost:5173',
    DATA_DIR: directory,
    LOG_LEVEL: 'silent',
  });
  application = await createApplication(config, { maintenanceTimer: false });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await application?.close();
  await rm(directory, { recursive: true, force: true });
});
function headers(extra: Record<string, string> = {}) {
  return {
    Origin: config.origin,
    'X-Sync-Epoch': application.repository.metadata().syncEpoch,
    ...extra,
  };
}
async function upload(bytes = makeEpub(), extra: Record<string, string> = {}) {
  const form = new FormData();
  form.set(
    'file',
    new File([Uint8Array.from(bytes).buffer], 'fixture.epub', { type: 'application/epub+zip' }),
  );
  return application.app.request('/api/v1/books', {
    method: 'POST',
    body: form,
    headers: headers(extra),
  });
}
async function imported(bytes = makeEpub()) {
  const response = await upload(bytes);
  const value = await response.json();
  expect(response.status, JSON.stringify(value)).toBe(201);
  return value.data;
}
async function patch(id: string, data: object) {
  return application.app.request(`/api/v1/books/${id}`, {
    method: 'PATCH',
    headers: headers({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(data),
  });
}
async function remove(id: string, revision: number) {
  return application.app.request(`/api/v1/books/${id}`, {
    method: 'DELETE',
    headers: headers({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ baseRevision: revision }),
  });
}
async function generationFiles() {
  const results: string[] = [];
  for (const root of ['books', 'covers'])
    for (const book of await readdir(path.join(directory, root))) {
      const folder = path.join(directory, root, book);
      for (const file of await readdir(folder)) results.push(`${root}/${book}/${file}`);
    }
  return results;
}

describe('EPUB library with real SQLite and filesystem', () => {
  it.each(['<pre><![CDATA[<!DOCTYPE html>]]></pre>', '<p>XML example</p><!-- <!DOCTYPE html> -->'])(
    'imports a book containing a literal declaration example: %s',
    async (body) => {
      const response = await upload(makeEpub({ title: 'XML examples', body }));
      expect(response.status).toBe(201);
      expect((await response.json()).data.title).toBe('XML examples');
      expect(application.repository.list()).toHaveLength(1);
    },
  );

  it.skipIf(process.getuid?.() === 0)(
    'refuses an unwritable data directory before opening the library',
    async () => {
      await application.close();
      await chmod(directory, 0o500);
      try {
        await expect(createApplication(config, { maintenanceTimer: false })).rejects.toThrow();
      } finally {
        await chmod(directory, 0o750);
      }
      application = await createApplication(config, { maintenanceTimer: false });
      expect((await application.app.request('/api/v1/health')).status).toBe(200);
    },
  );
  it('imports metadata and a bounded WebP cover without exposing storage paths', async () => {
    const book = await imported();
    expect(book).toMatchObject({
      title: '山间来信 · 测试书样',
      author: 'CubeReader 测试',
      language: 'zh-CN',
      revision: 1,
      hasCover: true,
      coverMediaType: 'image/webp',
    });
    expect(book).not.toHaveProperty('filePath');
    expect(book).not.toHaveProperty('coverPath');
    const cover = await application.app.request(`/api/v1/books/${book.id}/cover`);
    expect(cover.status).toBe(200);
    expect(cover.headers.get('content-type')).toBe('image/webp');
    expect(
      Buffer.from(await cover.arrayBuffer())
        .subarray(8, 12)
        .toString(),
    ).toBe('WEBP');
    expect(await readdir(path.join(directory, 'tmp'))).toEqual([]);
    expect(application.db.sqlite.pragma('synchronous', { simple: true })).toBe(2);
    expect(application.db.sqlite.pragma('quick_check', { simple: true })).toBe('ok');
    const bootstrap = (await (await application.app.request('/api/v1/bootstrap')).json()).data;
    expect(bootstrap.books).toHaveLength(1);
    expect(bootstrap.serverHeadSeq).toBe(1);
    expect(bootstrap.recoveryItems).toEqual([]);
  });
  it('deduplicates simultaneous uploads at the storage commit boundary', async () => {
    const results = await Promise.all([upload(), upload()]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const duplicate = results.find((r) => r.status === 409)!;
    expect((await duplicate.json()).error.code).toBe('BOOK_EXISTS');
    expect(application.repository.list()).toHaveLength(1);
    expect(application.repository.metadata().serverHeadSeq).toBe(1);
    expect(await generationFiles()).toHaveLength(2);
    expect(await readdir(path.join(directory, 'tmp'))).toEqual([]);
  });
  it('edits with revision checks, leaves noops unchanged, and rejects stale epochs', async () => {
    const book = await imported();
    expect((await patch(book.id, { baseRevision: 1, title: book.title })).status).toBe(200);
    expect(application.repository.metadata().serverHeadSeq).toBe(1);
    const edited = await (
      await patch(book.id, { baseRevision: 1, title: '  修订后的书名  ', author: null })
    ).json();
    expect(edited.data).toMatchObject({ revision: 2, title: '修订后的书名', author: null });
    const stale = await patch(book.id, { baseRevision: 1, title: '旧编辑' });
    expect(stale.status).toBe(409);
    expect((await stale.json()).error.details.current.title).toBe('修订后的书名');
    const oldEpoch = await upload(makeEpub({ title: '另一册' }), { 'X-Sync-Epoch': randomUUID() });
    expect(oldEpoch.status).toBe(409);
    expect(application.repository.list()).toHaveLength(1);
    expect((await patch(book.id, { baseRevision: 2, revision: 100, title: '注入' })).status).toBe(
      400,
    );
  });
  it('restores the same ID with a new generation and republishes preserved child tombstones', async () => {
    const bytes = makeEpub();
    const book = await imported(bytes);
    const originalPath = application.repository.byId(book.id)!.filePath!;
    const deviceId = randomUUID();
    const annotationId = randomUUID();
    application.db.orm
      .insert(schema.readingStates)
      .values({
        bookId: book.id,
        cfi: 'epubcfi(/6/2!/4/2)',
        chapterHref: 'chapter.xhtml',
        sectionIndex: 0,
        progress: 0.7,
        revision: 4,
        originDeviceId: deviceId,
        clientUpdatedAt: 100,
        serverUpdatedAt: 200,
      })
      .run();
    application.db.orm
      .insert(schema.annotations)
      .values({
        id: annotationId,
        bookId: book.id,
        kind: 'highlight',
        cfi: 'epubcfi(/6/2!/4/2)',
        chapterHref: null,
        quoteExact: '测试文字',
        quotePrefix: null,
        quoteSuffix: null,
        color: '#abcdef',
        note: '保留想法',
        createdAt: 100,
        revision: 2,
        kindRevision: 1,
        colorRevision: 1,
        noteRevision: 1,
        deletedAtRevision: 2,
        originDeviceId: deviceId,
        clientUpdatedAt: 100,
        serverUpdatedAt: 200,
        deletedAt: 200,
      })
      .run();
    expect((await remove(book.id, 1)).status).toBe(204);
    expect((await remove(book.id, 1)).status).toBe(204);
    expect(application.repository.metadata().serverHeadSeq).toBe(2);
    const deleted = await application.app.request(`/api/v1/books/${book.id}/file`, {
      headers: { 'If-None-Match': `"${book.sha256}"` },
    });
    expect(deleted.status).toBe(410);
    const response = await upload(bytes);
    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({
      id: book.id,
      revision: 3,
      deletedAt: null,
    });
    const restoredPath = application.repository.byId(book.id)!.filePath!;
    expect(restoredPath).not.toBe(originalPath);
    expect((await remove(book.id, 1)).status).toBe(409);
    const changes = application.db.orm.select().from(schema.syncChanges).all();
    expect(changes.map((c) => c.entityType)).toEqual([
      'book',
      'book',
      'book',
      'reading_state',
      'annotation',
    ]);
    expect(JSON.parse(changes[4]!.payloadJson)).toMatchObject({
      id: annotationId,
      revision: 2,
      deletedAt: 200,
      note: '保留想法',
    });
    await application.storage.commitMutex.run(() =>
      application.storage.cleanupPaths([originalPath], application.repository),
    );
    expect(await readFile(application.storage.absolute(restoredPath))).toEqual(Buffer.from(bytes));
  });
  it('rolls back the database and compensates installed files when change logging fails', async () => {
    vi.spyOn(application.repository, 'appendBookChange').mockImplementation(() => {
      throw new Error('Injected SQLite write failure');
    });
    const response = await upload();
    expect(response.status).toBe(500);
    expect(application.repository.list()).toEqual([]);
    expect(application.repository.metadata().serverHeadSeq).toBe(0);
    expect(await generationFiles()).toEqual([]);
    expect(await readdir(path.join(directory, 'tmp'))).toEqual([]);
  });
  it('keeps a committed tombstone on cleanup failure and later sweeps only old generations', async () => {
    const book = await imported();
    const original = application.repository.byId(book.id)!.filePath!;
    const cleanup = vi.spyOn(application.storage, 'cleanupPaths').mockResolvedValue();
    expect((await remove(book.id, 1)).status).toBe(204);
    expect(application.repository.byId(book.id)?.deletedAt).not.toBeNull();
    cleanup.mockRestore();
    const restored = await upload();
    expect(restored.status).toBe(200);
    const current = application.repository.byId(book.id)!.filePath!;
    await application.storage.sweep(application.repository);
    expect(await generationFiles()).not.toContain(original);
    expect(await generationFiles()).toContain(current);
  });
  it('streams byte ranges and checks book state before conditional requests', async () => {
    const bytes = makeEpub();
    const book = await imported(bytes);
    const response = await application.app.request(`/api/v1/books/${book.id}/file`, {
      headers: { Range: 'bytes=13-67' },
    });
    expect(response.status).toBe(206);
    expect(response.headers.get('Content-Range')).toBe(`bytes 13-67/${bytes.length}`);
    expect(response.headers.get('Content-Length')).toBe('55');
    expect(Buffer.from(await response.arrayBuffer())).toEqual(Buffer.from(bytes.slice(13, 68)));
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(
      (
        await application.app.request(`/api/v1/books/${book.id}/file`, {
          headers: { 'If-None-Match': `W/"${book.sha256}"` },
        })
      ).status,
    ).toBe(304);
    expect(
      (
        await application.app.request(`/api/v1/books/${book.id}/file`, {
          headers: { Range: 'bytes=0-3', 'If-Range': '"other"' },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await application.app.request(`/api/v1/books/${book.id}/file`, {
          headers: { Range: 'bytes=0-3,7-9' },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await application.app.request(`/api/v1/books/${book.id}/file`, {
          headers: { Range: 'bytes=999999-' },
        })
      ).status,
    ).toBe(416);
    await rm(application.storage.absolute(application.repository.byId(book.id)!.filePath!));
    expect((await application.app.request(`/api/v1/books/${book.id}/file`)).status).toBe(503);
    expect((await application.app.request('/api/v1/health')).status).toBe(503);
  });
  it('restarts with the same epoch and safely removes orphan generations and abandoned uploads', async () => {
    const book = await imported();
    const epoch = application.repository.metadata().syncEpoch;
    const orphan = `books/${book.id}/${randomUUID()}.epub`;
    await writeFile(application.storage.absolute(orphan), 'orphan');
    const abandoned = path.join(directory, 'tmp', randomUUID());
    await mkdir(abandoned);
    await writeFile(path.join(abandoned, 'book.epub'), 'partial');
    const maintenance = path.join(directory, 'tmp', 'restore-keep');
    await mkdir(maintenance);
    await writeFile(path.join(maintenance, 'keep'), 'maintenance');
    await application.close();
    application = await createApplication(config, { maintenanceTimer: false });
    expect(application.repository.metadata().syncEpoch).toBe(epoch);
    expect(application.repository.list()).toHaveLength(1);
    expect(await generationFiles()).not.toContain(orphan);
    expect(await readdir(path.join(directory, 'tmp'))).toEqual(['restore-keep']);
    expect(application.repository.byId(book.id)?.revision).toBe(1);
  });
  it('refuses startup when a restore marker or an active file is missing', async () => {
    const book = await imported();
    const file = application.repository.byId(book.id)!.filePath!;
    await application.close();
    await writeFile(path.join(directory, '.restore-in-progress.json'), '{}');
    await expect(createApplication(config)).rejects.toThrow('Restore maintenance');
    await rm(path.join(directory, '.restore-in-progress.json'));
    await rm(application.storage.absolute(file));
    await expect(createApplication(config)).rejects.toThrow('文件缺失');
  });
});

describe('upload trust and resource boundaries', () => {
  it.each([
    ['missing container', () => makeEpub({ omit: ['META-INF/container.xml'] })],
    ['unsafe path', () => makeEpub({ additions: { '../outside.txt': 'bad' } })],
    [
      'normalized duplicate',
      () => makeEpub({ additions: { 'OPS/a.txt': 'one', 'OPS/./a.txt': 'two' } }),
    ],
    [
      'XML entity',
      () =>
        makeEpub({
          container:
            '<!DOCTYPE container [<!ENTITY x SYSTEM "file:///etc/passwd">]><container>&x;</container>',
        }),
    ],
    ['CRC failure', () => corruptCentralEntry(makeEpub(), 'OPS/chapter.xhtml', 'crc')],
    ['symlink', () => corruptCentralEntry(makeEpub(), 'OPS/chapter.xhtml', 'symlink')],
    ['encrypted entry', () => corruptCentralEntry(makeEpub(), 'OPS/chapter.xhtml', 'encrypted')],
  ])('rejects %s without leaving temporary files', async (_label, fixture) => {
    const response = await upload(fixture());
    expect(response.status).toBe(422);
    expect((await response.json()).error.code).toBe('INVALID_EPUB');
    expect(application.repository.list()).toEqual([]);
    expect(await readdir(path.join(directory, 'tmp'))).toEqual([]);
  });
  it('enforces ZIP count, XML size, total size, entry size, and cover pixel budgets', async () => {
    const cases = [
      { override: { zipMaxEntries: 2 }, bytes: makeEpub() },
      { override: { zipMaxXmlBytes: 100 }, bytes: makeEpub() },
      { override: { zipMaxTotalBytes: 100 }, bytes: makeEpub() },
      { override: { zipMaxEntryBytes: 256 }, bytes: makeEpub() },
      { override: { coverMaxInputPixels: 100 }, bytes: makeEpub({ coverBytes: makePng(30, 40) }) },
    ];
    for (const item of cases) {
      await application.close();
      application = await createApplication(
        { ...config, ...item.override },
        { maintenanceTimer: false },
      );
      const response = await upload(item.bytes);
      expect(response.status).toBe(413);
      expect((await response.json()).error.code).toBe('EPUB_RESOURCE_LIMIT');
      expect(await readdir(path.join(directory, 'tmp'))).toEqual([]);
    }
  });
  it('does not render SVG or fetch external covers', async () => {
    for (const cover of ['svg', 'external', 'none'] as const) {
      const book = await imported(makeEpub({ title: `Cover ${cover}`, cover }));
      expect(book.hasCover).toBe(false);
      expect((await application.app.request(`/api/v1/books/${book.id}/cover`)).status).toBe(404);
    }
  });
  it('rejects missing/untrusted Origin even when password authentication is disabled', async () => {
    for (const origin of ['', 'null', 'https://other.test']) {
      const response = await upload(makeEpub(), { Origin: origin });
      expect(response.status).toBe(403);
    }
    expect(application.repository.list()).toEqual([]);
  });
  it('enforces file bytes and single-file form constraints before committing anything', async () => {
    await application.close();
    application = await createApplication(
      { ...config, maxUploadBytes: 100 },
      { maintenanceTimer: false },
    );
    expect((await upload()).status).toBe(413);
    expect(await readdir(path.join(directory, 'tmp'))).toEqual([]);
    await application.close();
    application = await createApplication(config, { maintenanceTimer: false });
    const form = new FormData();
    for (let i = 0; i < 2; i++)
      form.append('file', new File([Uint8Array.from(makeEpub()).buffer], `${i}.epub`));
    expect(
      (
        await application.app.request('/api/v1/books', {
          method: 'POST',
          headers: headers(),
          body: form,
        })
      ).status,
    ).toBe(413);
    expect(application.repository.list()).toEqual([]);
    expect(await readdir(path.join(directory, 'tmp'))).toEqual([]);
  });
  it('times out validation and stalled uploads with no orphaned staging files', async () => {
    await application.close();
    application = await createApplication(
      { ...config, validationTimeoutMs: 1 },
      { maintenanceTimer: false },
    );
    const response = await upload();
    expect(response.status).toBe(422);
    expect((await response.json()).error.code).toBe('EPUB_VALIDATION_TIMEOUT');
    expect(await readdir(path.join(directory, 'tmp'))).toEqual([]);
    await application.close();
    application = await createApplication(
      { ...config, uploadIdleTimeoutMs: 30 },
      { maintenanceTimer: false },
    );
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            '--test\r\nContent-Disposition: form-data; name="file"; filename="a.epub"\r\nContent-Type: application/epub+zip\r\n\r\npartial',
          ),
        );
      },
    });
    const request = new Request('http://localhost/api/v1/books', {
      method: 'POST',
      headers: headers({ 'Content-Type': 'multipart/form-data; boundary=test' }),
      body: stream,
      duplex: 'half',
    } as RequestInit & { duplex: string });
    const stalled = await application.app.request(request);
    expect(stalled.status).toBe(408);
    expect(await readdir(path.join(directory, 'tmp'))).toEqual([]);
    expect(application.repository.list()).toEqual([]);
  });
  it('rejects unsupported MIME types cleanly without crashing and accepts application/x-epub+zip', async () => {
    const rejectedForm = new FormData();
    rejectedForm.set(
      'file',
      new File([Uint8Array.from(makeEpub()).buffer], 'book.epub', { type: 'text/plain' }),
    );
    const rejected = await application.app.request('/api/v1/books', {
      method: 'POST',
      headers: headers(),
      body: rejectedForm,
    });
    expect(rejected.status).toBe(422);
    expect((await rejected.json()).error.code).toBe('INVALID_EPUB');
    expect(await readdir(path.join(directory, 'tmp'))).toEqual([]);

    const altMimeForm = new FormData();
    altMimeForm.set(
      'file',
      new File([Uint8Array.from(makeEpub()).buffer], 'book.epub', {
        type: 'application/x-epub+zip',
      }),
    );
    const accepted = await application.app.request('/api/v1/books', {
      method: 'POST',
      headers: headers(),
      body: altMimeForm,
    });
    expect(accepted.status).toBe(201);
  });
});
