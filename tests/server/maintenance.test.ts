import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cp, mkdtemp, mkdir, readFile, rm, symlink, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApplication } from '../../apps/server/src/app';
import { readConfig } from '../../apps/server/src/config';
import { RestoreService } from '../../apps/server/src/maintenance/RestoreService';
import { exists, restoreMarker, snapshotManifest } from '../../apps/server/src/maintenance/files';
import { ReadingTimeService } from '../../apps/server/src/services/ReadingTimeService';
import { openDatabase } from '../../apps/server/src/db/client';
import {
  createNote,
  newNote,
  patchNote,
  progressMutation,
  syncFixture,
  type SyncFixture,
} from '../helpers/sync';

let fixture: SyncFixture;
let root: string;
let target: string;
let note: ReturnType<typeof newNote>;
let currentFingerprint: string;
const config = (dataDir: string) =>
  readConfig({
    NODE_ENV: 'test',
    APP_ORIGIN: 'http://localhost:5173',
    DATA_DIR: dataDir,
    LOG_LEVEL: 'silent',
  });
const application = (dataDir: string) =>
  createApplication(config(dataDir), { maintenanceTimer: false });

beforeEach(async () => {
  fixture = await syncFixture();
  note = newNote(fixture.book);
  await fixture.send([createNote(note), progressMutation(fixture.book, 0.4)]);
  new ReadingTimeService(fixture.db).sync({
    syncEpoch: fixture.epoch,
    afterSeq: 0,
    segments: [
      {
        id: randomUUID(),
        bookId: fixture.book.id,
        deviceId: fixture.deviceA,
        startedAt: 1_700_000_000_000,
        durationMs: 10_000,
      },
    ],
  });
  await fixture.close();
  root = await mkdtemp(path.join(tmpdir(), 'cubereader-maintenance-'));
  target = path.join(root, 'data');
  await cp(fixture.directory, target, { recursive: true });
  const current = await application(target);
  try {
    current.sync.sync(
      fixture.request([
        patchNote(note, { note: '备份之后的当前想法' }),
        progressMutation(fixture.book, 0.9),
      ]),
    );
  } finally {
    await current.close();
  }
  currentFingerprint = (await snapshotManifest(target)).fingerprint;
});
afterEach(async () => {
  await fixture?.dispose();
  if (root) await rm(root, { recursive: true, force: true });
});

describe('offline snapshot verification and restoration', () => {
  it('verifies without changing the backup and restores files, notes, progress and reading time', async () => {
    const service = new RestoreService(target);
    const source = await snapshotManifest(fixture.directory);
    const verified = await service.verify(fixture.directory);
    expect(verified.validation).toMatchObject({
      activeBooks: 1,
      annotations: 1,
      readingStates: 1,
      readingTimeSegments: 1,
      verifiedFiles: 2,
    });
    expect((await snapshotManifest(fixture.directory)).fingerprint).toBe(source.fingerprint);
    expect((await snapshotManifest(target)).fingerprint).toBe(currentFingerprint);
    const restored = await service.restore(fixture.directory);
    expect(restored.syncEpoch).not.toBe(fixture.epoch);
    expect((await snapshotManifest(restored.previous)).fingerprint).toBe(currentFingerprint);
    expect(await exists(path.join(target, restoreMarker))).toBe(false);
    const app = await application(target);
    try {
      const snapshot = app.repository.bootstrap();
      expect(snapshot.annotations[0]?.note).toBe(note.note);
      expect(snapshot.readingStates[0]?.progress).toBe(0.4);
      expect(
        app.db.sqlite.prepare('SELECT SUM(duration_ms) AS total FROM reading_time_segments').get(),
      ).toEqual({ total: 10_000 });
      expect(app.repository.metadata().epochStartSeq).toBe(sourceHead());
      expect((await app.app.request('/api/v1/books/' + fixture.book.id + '/file')).status).toBe(
        200,
      );
      expect((await app.app.request('/api/v1/books/' + fixture.book.id + '/cover')).status).toBe(
        200,
      );
      expect(await exists(restored.previous)).toBe(true);
    } finally {
      await app.close();
    }
    await service.cleanup(restored.restoreId);
    await service.cleanup(restored.restoreId);
    expect(await exists(restored.previous)).toBe(false);
    expect(await exists(path.join(path.dirname(restored.previous), 'operation.json'))).toBe(true);
  });

  for (const checkpoint of [
    'marker',
    'staged',
    'preserved:reader.db',
    'preserved:books',
    'installed:reader.db',
    'installed:covers',
    'epoch',
    'verified',
  ]) {
    it(
      'resumes interruption at ' +
        checkpoint +
        ' with one new epoch and the original previous data',
      async () => {
        const failing = new RestoreService(target, async (step) => {
          if (step === checkpoint) throw new Error('Injected interruption');
        });
        await expect(failing.restore(fixture.directory)).rejects.toThrow('Injected interruption');
        const marker = JSON.parse(await readFile(path.join(target, restoreMarker), 'utf8'));
        await expect(application(target)).rejects.toThrow('Restore maintenance is incomplete');
        await expect(new RestoreService(target).cleanup(marker.restoreId)).rejects.toThrow(
          'Finish the active restore',
        );
        const restored = await new RestoreService(target).restore(fixture.directory, true);
        expect(restored.syncEpoch).toBe(marker.syncEpoch);
        expect(restored.validation.annotations).toBe(1);
        expect((await snapshotManifest(restored.previous)).fingerprint).toBe(currentFingerprint);
        expect(await exists(path.join(target, restoreMarker))).toBe(false);
      },
    );
  }

  it('refuses a damaged EPUB before replacing live data and allows cancelling only that staging operation', async () => {
    const backup = path.join(root, 'broken');
    await cp(fixture.directory, backup, { recursive: true });
    const manifest = await snapshotManifest(backup);
    const epub = manifest.files.find((file) => file.path.endsWith('.epub'))!;
    const bytes = await readFile(path.join(backup, epub.path));
    bytes[bytes.length - 1] = bytes.at(-1)! ^ 1;
    await writeFile(path.join(backup, epub.path), bytes);
    const service = new RestoreService(target);
    await expect(service.restore(backup)).rejects.toThrow('SHA-256');
    const state = JSON.parse(await readFile(path.join(target, restoreMarker), 'utf8'));
    expect(state.phase).toBe('staging');
    expect((await snapshotManifest(target, true)).fingerprint).toBe(currentFingerprint);
    await service.cancel(state.restoreId);
    expect((await snapshotManifest(target)).fingerprint).toBe(currentFingerprint);
    expect(await exists(path.join(target, restoreMarker))).toBe(false);
    const app = await application(target);
    await app.close();
  });

  it('requires the unchanged source to resume and refuses cancellation after preservation starts', async () => {
    await expect(
      new RestoreService(target, async (step) => {
        if (step === 'staged') throw new Error('Interrupted');
      }).restore(fixture.directory),
    ).rejects.toThrow('Interrupted');
    const state = JSON.parse(await readFile(path.join(target, restoreMarker), 'utf8'));
    await expect(new RestoreService(target).cancel(state.restoreId)).rejects.toThrow(
      'not started replacing',
    );
    const file = path.join(fixture.directory, 'reader.db');
    const bytes = await readFile(file);
    await writeFile(file, Buffer.concat([bytes, Buffer.from('different')]));
    await expect(new RestoreService(target).restore(fixture.directory, true)).rejects.toThrow(
      'same unchanged source',
    );
    await writeFile(file, bytes);
    const result = await new RestoreService(target).restore(fixture.directory, true);
    expect(result.syncEpoch).toBe(state.syncEpoch);
  });

  it('rejects symlinks, overlapping directories, unknown schema and newer migrations without replacing data', async () => {
    const service = new RestoreService(target);
    await expect(service.restore(target)).rejects.toThrow('outside DATA_DIR');
    await expect(service.restore(root)).rejects.toThrow('cannot contain DATA_DIR');
    const backup = path.join(root, 'invalid');
    await cp(fixture.directory, backup, { recursive: true });
    await symlink(path.join(fixture.directory, 'reader.db'), path.join(backup, 'books', 'linked'));
    await expect(service.verify(backup)).rejects.toThrow('non-regular file');
    await rm(path.join(backup, 'books', 'linked'));
    const db = openDatabase(backup);
    db.sqlite
      .prepare('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)')
      .run('future', 9_999_999_999_999);
    db.close();
    await expect(service.verify(backup)).rejects.toThrow('compatible image');
    await rm(backup, { recursive: true });
    await mkdir(backup);
    await mkdir(path.join(backup, 'books'));
    await mkdir(path.join(backup, 'covers'));
    await writeFile(path.join(backup, 'reader.db'), new Uint8Array());
    await expect(service.verify(backup)).rejects.toThrow('Unrecognized');
    expect((await snapshotManifest(target)).fingerprint).toBe(currentFingerprint);
    expect(await exists(path.join(target, restoreMarker))).toBe(false);
  });

  it('reads a snapshot containing committed WAL data without opening or modifying the source files', async () => {
    const live = await application(fixture.directory);
    const backup = path.join(root, 'wal-backup');
    try {
      live.sync.sync(fixture.request([patchNote(note, { note: '仅在 WAL 内的已提交内容' })]));
      // A quiescent fixture copy deliberately retains WAL/SHM to test crash snapshots.
      await cp(fixture.directory, backup, { recursive: true });
      expect(await exists(path.join(backup, 'reader.db-wal'))).toBe(true);
    } finally {
      await live.close();
    }
    const before = await snapshotManifest(backup);
    const service = new RestoreService(target);
    await service.verify(backup);
    expect((await snapshotManifest(backup)).fingerprint).toBe(before.fingerprint);
    await service.restore(backup);
    const restored = await application(target);
    try {
      expect(restored.repository.bootstrap().annotations[0]?.note).toBe('仅在 WAL 内的已提交内容');
    } finally {
      await restored.close();
    }
    expect((await snapshotManifest(backup)).fingerprint).toBe(before.fingerprint);
  });

  it.each([0, 1, 2])(
    'migrates a schema %s snapshot on a copy and keeps the original history unchanged',
    async (version) => {
      const backup = path.join(root, 'old-schema');
      await cp(fixture.directory, backup, { recursive: true });
      const db = openDatabase(backup);
      db.sqlite.exec('DROP TABLE device_tokens');
      db.sqlite.exec('DELETE FROM __drizzle_migrations WHERE created_at >= 1795370000000');
      if (version <= 1) {
        db.sqlite.exec('ALTER TABLE reading_states DROP COLUMN finished_at');
        db.sqlite.exec('DELETE FROM __drizzle_migrations WHERE created_at >= 1789344000000');
      }
      if (version === 0) {
        db.sqlite.exec('DROP TABLE reading_time_segments');
        db.sqlite.exec('DELETE FROM __drizzle_migrations WHERE created_at >= 1788912000000');
      }
      db.close();
      const before = await snapshotManifest(backup);
      const result = await new RestoreService(target).restore(backup);
      expect(result.validation.readingTimeSegments).toBe(version === 0 ? 0 : 1);
      expect((await snapshotManifest(backup)).fingerprint).toBe(before.fingerprint);
      const migrated = openDatabase(target);
      try {
        expect(
          migrated.sqlite.prepare('SELECT count(*) AS count FROM __drizzle_migrations').get(),
        ).toEqual({ count: 4 });
        expect(migrated.sqlite.prepare('SELECT finished_at FROM reading_states').get()).toEqual({
          finished_at: null,
        });
      } finally {
        migrated.close();
      }
    },
  );

  it('rolls back through a completed previous snapshot as a distinct restore with another epoch', async () => {
    const service = new RestoreService(target);
    const first = await service.restore(fixture.directory);
    const second = await service.restore(first.previous);
    expect(second.syncEpoch).not.toBe(first.syncEpoch);
    expect(second.syncEpoch).not.toBe(fixture.epoch);
    const app = await application(target);
    try {
      expect(app.repository.bootstrap().annotations[0]?.note).toBe('备份之后的当前想法');
      expect(app.repository.bootstrap().readingStates[0]?.progress).toBe(0.9);
    } finally {
      await app.close();
    }
  });
});

function sourceHead() {
  // One book import, one annotation and one progress mutation.
  return 3;
}

it('keeps backup head 100 distinct from device cursor 500 even after new history grows past 500', async () => {
  const backup = path.join(root, 'head-100');
  const app = await application(fixture.directory);
  try {
    for (let seq = 4; seq <= 100; seq++)
      app.sync.sync(fixture.request([progressMutation(fixture.book, seq / 1000)]));
  } finally {
    await app.close();
  }
  await cp(fixture.directory, backup, { recursive: true });
  const service = new RestoreService(target);
  const result = await service.restore(backup);
  expect(result.validation.serverHeadSeq).toBe(100);
  const restored = await application(target);
  try {
    const rejected = () =>
      restored.sync.sync(
        fixture.request([progressMutation(fixture.book, 0.99)], { lastServerSeq: 500 }),
      );
    expect(rejected).toThrow();
    expect(restored.repository.metadata().serverHeadSeq).toBe(100);
    for (let seq = 101; seq <= 501; seq++)
      restored.sync.sync(
        fixture.request([progressMutation(fixture.book, seq / 1000)], {
          syncEpoch: result.syncEpoch,
          lastServerSeq: 100,
        }),
      );
    const snapshot = restored.repository.bootstrap();
    const receipts = restored.db.sqlite
      .prepare('SELECT count(*) AS count FROM sync_mutations')
      .get();
    expect(rejected).toThrow();
    expect(restored.repository.bootstrap()).toEqual(snapshot);
    expect(
      restored.db.sqlite.prepare('SELECT count(*) AS count FROM sync_mutations').get(),
    ).toEqual(receipts);
    expect(() =>
      new ReadingTimeService(restored.db).sync({
        syncEpoch: fixture.epoch,
        afterSeq: 0,
        segments: [],
      }),
    ).toThrow();
  } finally {
    await restored.close();
  }
});

it('stops accepting requests before shutdown and maps real SQLite write failures to retryable storage errors', async () => {
  const app = await application(target);
  const send = () =>
    app.app.request('/api/v1/sync', {
      method: 'POST',
      headers: { Origin: config(target).origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(fixture.request([progressMutation(fixture.book, 0.6)])),
    });
  try {
    const before = app.repository.bootstrap();
    app.db.sqlite.pragma('query_only = ON');
    const failed = await send();
    expect(failed.status).toBe(503);
    expect((await failed.json()).error.code).toBe('STORAGE_UNAVAILABLE');
    expect(app.repository.bootstrap()).toEqual(before);
    app.db.sqlite.pragma('query_only = OFF');
    expect((await send()).status).toBe(503);
    expect((await app.app.request('/api/v1/health')).status).toBe(200);
    expect((await send()).status).toBe(200);
    await app.beginShutdown();
    const stopped = await send();
    expect(stopped.status).toBe(503);
    expect((await stopped.json()).error.code).toBe('SERVER_SHUTTING_DOWN');
  } finally {
    await app.close();
  }
  expect(
    (await readdir(path.join(target, 'tmp'))).filter((name) => !name.startsWith('restore-')),
  ).toEqual([]);
});
