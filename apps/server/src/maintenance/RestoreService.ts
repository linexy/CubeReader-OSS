import { mkdir, lstat, realpath, rename, rm, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import { EntityIdSchema } from '@cubereader/shared';
import { openDatabase } from '../db/client';
import {
  assertDirectory,
  assertSpace,
  copySnapshot,
  dataParts,
  exists,
  readJsonFile,
  restoreMarker,
  snapshotManifest,
  syncDirectory,
  syncFile,
  writeJson,
  type DataPart,
} from './files';
import { validateSnapshot } from './Snapshot';

const PartSchema = z.enum(dataParts);
const PartsSchema = z
  .array(PartSchema)
  .max(dataParts.length)
  .refine((v) => new Set(v).size === v.length);
const StateSchema = z.strictObject({
  format: z.literal('cubereader-restore'),
  version: z.literal(1),
  restoreId: EntityIdSchema,
  syncEpoch: EntityIdSchema,
  source: z.string().min(1),
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  startedAt: z.iso.datetime(),
  phase: z.enum(['staging', 'preserving', 'installing', 'rotating', 'verifying']),
  originalParts: PartsSchema,
  installParts: PartsSchema,
  stagedFingerprint: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
});
type RestoreState = z.infer<typeof StateSchema>;
type Checkpoint = (name: string) => Promise<void>;
const reserveBytes = 32 * 1024 * 1024;

/** All public operations run under the same exclusive lock as the server. */
export class RestoreService {
  constructor(
    readonly dataDir: string,
    private readonly checkpoint: Checkpoint = async () => {},
  ) {}
  private get marker() {
    return path.join(this.dataDir, restoreMarker);
  }
  private workspace(id: string): string {
    return path.join(this.dataDir, 'tmp', 'restore-' + EntityIdSchema.parse(id));
  }
  private async prepare(): Promise<void> {
    await assertDirectory(this.dataDir);
    const temporary = path.join(this.dataDir, 'tmp');
    await mkdir(temporary, { recursive: true, mode: 0o750 });
    await assertDirectory(temporary);
    if ((await lstat(temporary)).dev !== (await lstat(this.dataDir)).dev)
      throw new Error('Maintenance staging must be on the DATA_DIR filesystem');
  }
  private async sourcePath(input: string): Promise<string> {
    await assertDirectory(path.resolve(input));
    const source = await realpath(input);
    const target = await realpath(this.dataDir);
    const relative = path.relative(target, source);
    // A completed restore's previous snapshot can be restored as a new operation.
    const previous = /^tmp\/restore-([0-9a-f-]{36})\/previous$/.exec(relative);
    const inside = (child: string, parent: string) => {
      const value = path.relative(parent, child);
      return value !== '..' && !value.startsWith('..' + path.sep) && !path.isAbsolute(value);
    };
    if (inside(source, target)) {
      if (!previous || !EntityIdSchema.safeParse(previous[1]).success)
        throw new Error('Restore source must be outside DATA_DIR or a completed previous snapshot');
      const operation = await readJsonFile(path.join(path.dirname(source), 'operation.json'));
      if (
        typeof operation !== 'object' ||
        operation === null ||
        !('status' in operation) ||
        operation.status !== 'complete'
      )
        throw new Error('The previous snapshot does not belong to a completed restore');
    } else if (inside(target, source)) {
      throw new Error('Restore source cannot contain DATA_DIR');
    }
    return source;
  }
  private async parts(directory: string): Promise<DataPart[]> {
    const found: DataPart[] = [];
    for (const part of dataParts) {
      const file = path.join(directory, part);
      if (!(await exists(file))) continue;
      const info = await lstat(file);
      if (
        info.isSymbolicLink() ||
        (part === 'books' || part === 'covers' ? !info.isDirectory() : !info.isFile())
      )
        throw new Error('Unsafe data path: ' + file);
      found.push(part);
    }
    return found;
  }
  private async save(state: RestoreState): Promise<void> {
    await writeJson(this.marker, state);
  }
  private async moveOnce(source: string, destination: string): Promise<void> {
    const from = await exists(source);
    const to = await exists(destination);
    if (from === to)
      throw new Error('Cannot safely resume data installation: ' + path.basename(source));
    if (from) await rename(source, destination);
    await syncDirectory(path.dirname(source));
    await syncDirectory(path.dirname(destination));
  }
  async verify(input: string) {
    await this.prepare();
    const source = await this.sourcePath(input);
    const manifest = await snapshotManifest(source);
    const databaseBytes = manifest.files
      .filter((file) => file.path.startsWith('reader.db'))
      .reduce((sum, file) => sum + file.size, 0);
    await assertSpace(this.dataDir, databaseBytes * 2 + reserveBytes);
    const scratch = path.join(this.dataDir, 'tmp', randomUUID());
    try {
      await copySnapshot(source, scratch, manifest, true);
      const validation = await validateSnapshot(scratch, source, manifest);
      if ((await snapshotManifest(source)).fingerprint !== manifest.fingerprint)
        throw new Error('Source changed during verification');
      return { status: 'verified', fingerprint: manifest.fingerprint, validation };
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }
  async restore(input: string, resume = false) {
    await this.prepare();
    const source = await this.sourcePath(input);
    const manifest = await snapshotManifest(source);
    let state: RestoreState;
    if (await exists(this.marker)) {
      if (!resume) throw new Error('A restore is incomplete; use the same source with --resume');
      state = StateSchema.parse(await readJsonFile(this.marker));
      if (state.source !== source || state.fingerprint !== manifest.fingerprint)
        throw new Error('Resume requires the same unchanged source snapshot');
    } else {
      if (resume) throw new Error('There is no interrupted restore to resume');
      await assertSpace(this.dataDir, manifest.bytes * 2 + reserveBytes);
      state = {
        format: 'cubereader-restore',
        version: 1,
        restoreId: randomUUID(),
        syncEpoch: randomUUID(),
        source,
        fingerprint: manifest.fingerprint,
        startedAt: new Date().toISOString(),
        phase: 'staging',
        originalParts: await this.parts(this.dataDir),
        installParts: [],
        stagedFingerprint: null,
      };
      await this.save(state);
      await this.checkpoint('marker');
    }
    const workspace = this.workspace(state.restoreId);
    await mkdir(workspace, { recursive: true, mode: 0o750 });
    await assertDirectory(workspace);
    const staging = path.join(workspace, 'staging');
    const previous = path.join(workspace, 'previous');
    let stagedThisRun = false;
    if (state.phase === 'staging') {
      if (await exists(staging)) await assertDirectory(staging);
      await rm(staging, { recursive: true, force: true });
      await assertSpace(this.dataDir, manifest.bytes * 2 + reserveBytes);
      await copySnapshot(source, staging, manifest);
      await validateSnapshot(staging, staging, manifest);
      if ((await snapshotManifest(source)).fingerprint !== manifest.fingerprint)
        throw new Error('Source changed while staging the restore');
      state.stagedFingerprint = (await snapshotManifest(staging)).fingerprint;
      state.installParts = await this.parts(staging);
      state.phase = 'preserving';
      await this.save(state);
      await this.checkpoint('staged');
      stagedThisRun = true;
    }
    if (state.phase === 'preserving') {
      if (
        !stagedThisRun &&
        (await snapshotManifest(staging)).fingerprint !== state.stagedFingerprint
      )
        throw new Error('The verified staging data has changed');
      await mkdir(previous, { recursive: true, mode: 0o750 });
      await assertDirectory(previous);
      await syncDirectory(workspace);
      for (const part of state.originalParts) {
        await this.moveOnce(path.join(this.dataDir, part), path.join(previous, part));
        await this.checkpoint('preserved:' + part);
      }
      state.phase = 'installing';
      await this.save(state);
    }
    if (state.phase === 'installing') {
      for (const part of state.installParts) {
        await this.moveOnce(path.join(staging, part), path.join(this.dataDir, part));
        await this.checkpoint('installed:' + part);
      }
      if ((await snapshotManifest(this.dataDir, true)).fingerprint !== state.stagedFingerprint)
        throw new Error('Installed data differs from the verified staging snapshot');
      state.phase = 'rotating';
      await this.save(state);
    }
    if (state.phase === 'rotating') {
      const db = openDatabase(this.dataDir, { requireExisting: true });
      try {
        db.sqlite
          .transaction(() => {
            const head = db.sqlite
              .prepare('SELECT COALESCE(MAX(seq), 0) AS head FROM sync_changes')
              .get() as { head: number };
            db.sqlite
              .prepare(
                'UPDATE sync_metadata SET sync_epoch = ?, epoch_start_seq = ? WHERE singleton = 1',
              )
              .run(state.syncEpoch, head.head);
          })
          .immediate();
        db.sqlite.pragma('wal_checkpoint(TRUNCATE)');
      } finally {
        db.close();
      }
      await syncFile(path.join(this.dataDir, 'reader.db'));
      await syncDirectory(this.dataDir);
      await this.checkpoint('epoch');
      state.phase = 'verifying';
      await this.save(state);
    }
    const installed = await snapshotManifest(this.dataDir, true);
    const validation = await validateSnapshot(this.dataDir, this.dataDir, installed);
    if (validation.syncEpoch !== state.syncEpoch)
      throw new Error('Restored epoch does not match the maintenance marker');
    await this.checkpoint('verified');
    const result = {
      ...state,
      status: 'complete' as const,
      completedAt: new Date().toISOString(),
      validation,
      previous,
    };
    await writeJson(path.join(workspace, 'operation.json'), result);
    await unlink(this.marker);
    await syncDirectory(this.dataDir);
    return result;
  }
  async cancel(id: string) {
    await this.prepare();
    const state = StateSchema.parse(await readJsonFile(this.marker));
    if (state.restoreId !== EntityIdSchema.parse(id) || state.phase !== 'staging')
      throw new Error('Only a restore that has not started replacing data can be cancelled');
    const workspace = this.workspace(id);
    if (await exists(workspace)) await assertDirectory(workspace);
    await rm(workspace, { recursive: true, force: true });
    await unlink(this.marker);
    await syncDirectory(this.dataDir);
    return { status: 'cancelled', restoreId: id, dataReplaced: false };
  }
  async cleanup(id: string) {
    await this.prepare();
    if (await exists(this.marker)) throw new Error('Finish the active restore before cleanup');
    const workspace = this.workspace(id);
    await assertDirectory(workspace);
    const operation = z
      .looseObject({ restoreId: EntityIdSchema, status: z.literal('complete') })
      .parse(await readJsonFile(path.join(workspace, 'operation.json')));
    if (operation.restoreId !== id) throw new Error('Restore receipt does not match its directory');
    for (const name of ['previous', 'staging']) {
      const directory = path.join(workspace, name);
      if (await exists(directory)) await assertDirectory(directory);
      await rm(directory, { recursive: true, force: true });
    }
    await writeJson(path.join(workspace, 'operation.json'), {
      ...operation,
      cleanedAt: new Date().toISOString(),
    });
    return { status: 'cleaned', restoreId: id };
  }
}
