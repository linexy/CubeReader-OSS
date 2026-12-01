import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { validateEpub } from '../apps/server/src/epub/validate';
import { readConfig } from '../apps/server/src/config';

const file = process.argv[2];
if (!file) {
  console.error('用法：pnpm exec tsx scripts/inspect-epub.ts <file.epub>');
  process.exit(2);
}
const directory = await mkdtemp(path.join(os.tmpdir(), 'cubereader-epub-'));
try {
  const config = readConfig({
    ...process.env,
    NODE_ENV: 'development',
    APP_ORIGIN: process.env.APP_ORIGIN ?? 'http://127.0.0.1:8787',
    DATA_DIR: directory,
  });
  const metadata = await validateEpub(file, directory, {
    zipMaxEntries: config.zipMaxEntries,
    zipMaxTotalBytes: config.zipMaxTotalBytes,
    zipMaxEntryBytes: config.zipMaxEntryBytes,
    zipMaxXmlBytes: config.zipMaxXmlBytes,
    coverMaxInputPixels: config.coverMaxInputPixels,
  });
  console.log(JSON.stringify({ ok: true, metadata }, null, 2));
} catch (error) {
  console.error(
    JSON.stringify(
      {
        ok: false,
        code: error instanceof Error && 'code' in error ? error.code : 'INVALID_EPUB',
        message: error instanceof Error ? error.message : String(error),
      },
      null,
      2,
    ),
  );
  process.exitCode = 1;
} finally {
  await rm(directory, { recursive: true, force: true });
}
