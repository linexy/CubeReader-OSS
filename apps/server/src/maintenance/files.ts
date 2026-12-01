import {
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  statfs,
} from 'node:fs/promises';
import { constants, createReadStream } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';

export const dataParts = [
  'reader.db',
  'reader.db-wal',
  'reader.db-shm',
  'books',
  'covers',
] as const;
export type DataPart = (typeof dataParts)[number];
export const restoreMarker = '.restore-in-progress.json';

export async function exists(file: string): Promise<boolean> {
  try {
    await lstat(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

export async function assertDirectory(directory: string): Promise<void> {
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new Error('Expected a real directory: ' + directory);
}

export async function syncFile(file: string): Promise<void> {
  const handle = await open(file, 'r+');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export async function syncDirectory(directory: string): Promise<void> {
  const handle = await open(directory, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export async function writeJson(file: string, value: unknown): Promise<void> {
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(JSON.stringify(value, null, 2) + '\n');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, file);
    await syncDirectory(path.dirname(file));
  } finally {
    await rm(temporary, { force: true });
  }
}

export const readJsonFile = async (file: string): Promise<unknown> =>
  JSON.parse(await readFile(file, 'utf8'));

export async function hashFile(file: string): Promise<{ size: number; sha256: string }> {
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink())
    throw new Error('Snapshot contains a non-regular file: ' + file);
  let size = 0;
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(file)) {
    const chunk = bytes as Buffer;
    size += chunk.length;
    hash.update(chunk);
  }
  if (size !== info.size) throw new Error('Snapshot changed while reading: ' + file);
  return { size, sha256: hash.digest('hex') };
}

export interface SnapshotManifest {
  directories: string[];
  files: { path: string; size: number; sha256: string }[];
  bytes: number;
  fingerprint: string;
}

/** Read only. Do not open the source SQLite file, even to inspect its WAL. */
export async function snapshotManifest(
  source: string,
  allowMaintenance = false,
): Promise<SnapshotManifest> {
  await assertDirectory(source);
  if (!allowMaintenance && (await exists(path.join(source, restoreMarker))))
    throw new Error('The source snapshot contains an unfinished restore');
  const files: SnapshotManifest['files'] = [];
  const directories: string[] = [];
  const addFile = async (relative: string) => {
    files.push({ path: relative, ...(await hashFile(path.join(source, relative))) });
  };
  const walk = async (relative: string): Promise<void> => {
    await assertDirectory(path.join(source, relative));
    directories.push(relative);
    for (const entry of await readdir(path.join(source, relative), { withFileTypes: true })) {
      const child = relative + '/' + entry.name;
      if (entry.isDirectory()) await walk(child);
      else await addFile(child);
    }
  };
  await addFile('reader.db');
  for (const name of ['reader.db-wal', 'reader.db-shm'])
    if (await exists(path.join(source, name))) await addFile(name);
  for (const name of ['books', 'covers']) await walk(name);
  files.sort((a, b) => a.path.localeCompare(b.path, 'en'));
  directories.sort();
  const fingerprint = createHash('sha256')
    .update(JSON.stringify({ directories, files }))
    .digest('hex');
  return {
    directories,
    files,
    bytes: files.reduce((total, file) => total + file.size, 0),
    fingerprint,
  };
}

export async function copySnapshot(
  source: string,
  destination: string,
  manifest: SnapshotManifest,
  databaseOnly = false,
): Promise<void> {
  await mkdir(destination, { mode: 0o750 });
  if (!databaseOnly)
    for (const relative of manifest.directories)
      await mkdir(path.join(destination, relative), { recursive: true, mode: 0o750 });
  for (const file of manifest.files) {
    if (databaseOnly && !file.path.startsWith('reader.db')) continue;
    const target = path.join(destination, file.path);
    await copyFile(path.join(source, file.path), target, constants.COPYFILE_EXCL);
    const copied = await hashFile(target);
    if (copied.size !== file.size || copied.sha256 !== file.sha256)
      throw new Error('Snapshot changed while copying: ' + file.path);
    await syncFile(target);
  }
  for (const relative of databaseOnly ? [] : [...manifest.directories].reverse())
    await syncDirectory(path.join(destination, relative));
  await syncDirectory(destination);
  await syncDirectory(path.dirname(destination));
}

export async function assertSpace(directory: string, requiredBytes: number): Promise<void> {
  const info = await statfs(directory);
  if (info.bavail * info.bsize < requiredBytes)
    throw new Error('Not enough free space to stage and verify the snapshot');
}
