import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { EntityIdSchema } from '@cubereader/shared';
import * as schema from './schema';

export const migrationsFolder = fileURLToPath(new URL('./migrations', import.meta.url));

/** Refuse a newer or unrelated database before running this build's migrations. */
function assertMigrationHistory(sqlite: Database.Database, requireExisting: boolean): void {
  const tables = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as { name: string }[];
  if (!tables.some((table) => table.name === '__drizzle_migrations')) {
    if (tables.length || requireExisting)
      throw new Error('Unrecognized CubeReader database schema');
    return;
  }
  const known = readMigrationFiles({ migrationsFolder });
  const applied = sqlite
    .prepare('SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at, id')
    .all() as { hash: string; created_at: number }[];
  if (
    applied.length > known.length ||
    applied.some(
      (row, index) =>
        row.hash !== known[index]?.hash || row.created_at !== known[index]?.folderMillis,
    )
  )
    throw new Error('Database migrations do not match this build; use a compatible image');
  if (requireExisting) {
    if (!applied.length || !tables.some((table) => table.name === 'sync_metadata'))
      throw new Error('Snapshot has no initialized CubeReader schema');
    const metadata = sqlite.prepare('SELECT * FROM sync_metadata').all();
    if (metadata.length !== 1) throw new Error('Snapshot sync metadata is missing or invalid');
  }
}

export function openDatabase(dataDir: string, options: { requireExisting?: boolean } = {}) {
  const sqlite = new Database(path.join(dataDir, 'reader.db'), {
    fileMustExist: options.requireExisting ?? false,
  });
  try {
    assertMigrationHistory(sqlite, options.requireExisting ?? false);
    sqlite.pragma('foreign_keys = ON');
    sqlite.pragma('journal_mode = WAL');
    sqlite.pragma('synchronous = FULL');
    sqlite.pragma('busy_timeout = 5000');
    const orm = drizzle(sqlite, { schema });
    migrate(orm, { migrationsFolder });
    const existing = orm.select().from(schema.syncMetadata).get();
    if (!existing)
      orm
        .insert(schema.syncMetadata)
        .values({ singleton: 1, syncEpoch: randomUUID(), epochStartSeq: 0, protocolVersion: 1 })
        .run();
    else {
      EntityIdSchema.parse(existing.syncEpoch);
      if (existing.protocolVersion !== 1) throw new Error('Unsupported database protocol');
    }
    const foreignKeys = sqlite.pragma('foreign_key_check');
    if (
      sqlite.pragma('quick_check', { simple: true }) !== 'ok' ||
      !Array.isArray(foreignKeys) ||
      foreignKeys.length
    )
      throw new Error('SQLite integrity check failed');
    return { sqlite, orm, close: () => sqlite.close() };
  } catch (error) {
    sqlite.close();
    throw error;
  }
}
export type DatabaseContext = ReturnType<typeof openDatabase>;
