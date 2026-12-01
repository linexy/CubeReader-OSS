import path from 'node:path';
import { open } from 'node:fs/promises';
import { EntityIdSchema, Sha256Schema } from '@cubereader/shared';
import { openDatabase } from '../db/client';
import { LibraryRepository } from '../repositories/LibraryRepository';
import { type SnapshotManifest, syncFile, syncDirectory } from './files';

export interface ValidationReport {
  syncEpoch: string;
  serverHeadSeq: number;
  epochStartSeq: number;
  books: number;
  activeBooks: number;
  annotations: number;
  readingStates: number;
  readingTimeSegments: number;
  verifiedFiles: number;
  bytes: number;
}

/** Migrate and verify a private copy; the supplied source files remain untouched. */
export async function validateSnapshot(
  databaseDir: string,
  filesDir: string,
  manifest: SnapshotManifest,
): Promise<ValidationReport> {
  const db = openDatabase(databaseDir, { requireExisting: true });
  try {
    const repository = new LibraryRepository(db);
    const metadata = repository.metadata();
    if (
      !Number.isSafeInteger(metadata.epochStartSeq) ||
      metadata.epochStartSeq < 0 ||
      metadata.epochStartSeq > metadata.serverHeadSeq
    )
      throw new Error('Snapshot has an invalid sync history boundary');
    const books = db.sqlite
      .prepare('SELECT id, sha256, file_path, file_size, cover_path, deleted_at FROM books')
      .all() as {
      id: string;
      sha256: string;
      file_path: string | null;
      file_size: number;
      cover_path: string | null;
      deleted_at: number | null;
    }[];
    const files = new Map(manifest.files.map((file) => [file.path, file]));
    let verifiedFiles = 0;
    for (const book of books) {
      EntityIdSchema.parse(book.id);
      Sha256Schema.parse(book.sha256);
      if (book.deleted_at === null && !book.file_path)
        throw new Error('An active book is missing its EPUB path: ' + book.id);
      if (book.file_path) {
        const file = files.get(book.file_path);
        if (
          !new RegExp('^books/' + book.id + '/[0-9a-f-]{36}\\.epub$').test(book.file_path) ||
          !file ||
          file.size !== book.file_size ||
          file.sha256 !== book.sha256
        )
          throw new Error('EPUB is missing or its SHA-256/size differs: ' + book.id);
        verifiedFiles++;
      }
      if (book.cover_path) {
        const file = files.get(book.cover_path);
        if (
          !new RegExp('^covers/' + book.id + '/[0-9a-f-]{36}\\.webp$').test(book.cover_path) ||
          !file ||
          file.size < 12
        )
          throw new Error('Cover is missing or invalid: ' + book.id);
        const handle = await open(path.join(filesDir, book.cover_path), 'r');
        try {
          const header = Buffer.alloc(12);
          await handle.read(header, 0, header.length, 0);
          if (header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8) !== 'WEBP')
            throw new Error('Cover is not a WebP file: ' + book.id);
        } finally {
          await handle.close();
        }
        verifiedFiles++;
      }
    }
    const count = (table: string) =>
      (db.sqlite.prepare('SELECT COUNT(*) AS count FROM ' + table).get() as { count: number })
        .count;
    db.sqlite.pragma('wal_checkpoint(TRUNCATE)');
    return {
      syncEpoch: metadata.syncEpoch,
      serverHeadSeq: metadata.serverHeadSeq,
      epochStartSeq: metadata.epochStartSeq,
      books: books.length,
      activeBooks: books.filter((book) => book.deleted_at === null).length,
      annotations: count('annotations'),
      readingStates: count('reading_states'),
      readingTimeSegments: count('reading_time_segments'),
      verifiedFiles,
      bytes: manifest.bytes,
    };
  } finally {
    db.close();
    await syncFile(path.join(databaseDir, 'reader.db'));
    await syncDirectory(databaseDir);
  }
}
