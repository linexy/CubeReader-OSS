import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { Readable } from 'node:stream';
import type { Context } from 'hono';
import type { LibraryRepository } from '../repositories/LibraryRepository';
import type { StorageService } from '../services/StorageService';
import { AppError } from '../utils/errors';

export function parseRange(
  value: string,
  size: number,
): { start: number; end: number } | 'full' | 'invalid' {
  if (size <= 0) return 'invalid';
  if (value.includes(',')) return 'full';
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1] && !match[2])) return 'invalid';
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'invalid';
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || end < start)
    return 'invalid';
  return { start, end: Math.min(end, size - 1) };
}
export async function serveBookResource(
  context: Context,
  id: string,
  kind: 'file' | 'cover',
  repository: LibraryRepository,
  storage: StorageService,
): Promise<Response> {
  const resource = await storage.commitMutex.run(async () => {
    const book = repository.active(id);
    const relative = kind === 'file' ? book.filePath : book.coverPath;
    if (!relative) throw new AppError('BOOK_NOT_FOUND', 404, '这本书没有可用封面');
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(storage.absolute(relative), constants.O_RDONLY | constants.O_NOFOLLOW);
      const info = await handle.stat();
      if (!info.isFile() || (kind === 'file' && info.size !== book.fileSize)) {
        throw new Error('Invalid resource');
      }
      return { book, handle, info };
    } catch {
      await handle?.close().catch(() => {});
      storage.markFault(relative);
      throw new AppError('STORAGE_FILE_MISSING', 503, '书籍文件暂不可用，请检查服务器存储');
    }
  });
  const { book, handle, info } = resource;
  let streamed = false;
  try {
    const etag = `"${book.sha256}${kind === 'cover' ? '-cover' : ''}"`;
    context.header('ETag', etag);
    context.header('Accept-Ranges', 'bytes');
    context.header('Content-Type', kind === 'file' ? 'application/epub+zip' : 'image/webp');
    context.header('Last-Modified', info.mtime.toUTCString());
    const ifNone = context.req.header('if-none-match');
    if (
      ifNone
        ?.split(',')
        .some((value) => value.trim() === '*' || value.trim().replace(/^W\//, '') === etag)
    )
      return context.body(null, 304);
    const range = context.req.header('range');
    const ifRange = context.req.header('if-range');
    const validIfRange =
      !ifRange ||
      ifRange === etag ||
      (!ifRange.startsWith('"') && Date.parse(ifRange) === Math.floor(info.mtimeMs / 1000) * 1000);
    const parsed = range && validIfRange ? parseRange(range, info.size) : 'full';
    if (parsed === 'invalid') {
      context.header('Content-Range', `bytes */${info.size}`);
      return context.body(null, 416);
    }
    if (info.size === 0) {
      context.header('Content-Length', '0');
      return context.body(null, 200);
    }
    const start = parsed === 'full' ? 0 : parsed.start;
    const end = parsed === 'full' ? info.size - 1 : parsed.end;
    context.header('Content-Length', String(end - start + 1));
    if (parsed !== 'full') context.header('Content-Range', `bytes ${start}-${end}/${info.size}`);
    const status = parsed === 'full' ? 200 : 206;
    if (context.req.method === 'HEAD') return context.body(null, status);
    const stream = handle.createReadStream({ start, end, autoClose: true });
    const webStream = Readable.toWeb(stream) as ReadableStream<Uint8Array>;
    streamed = true;
    return context.newResponse(webStream, status);
  } finally {
    if (!streamed) await handle.close();
  }
}
