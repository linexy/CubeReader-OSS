import busboy from 'busboy';
import { createWriteStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import type { Config } from '../config';
import { MiB } from '../config';
import type { StorageService } from './StorageService';
import { AppError, isStorageFailure, storageError } from '../utils/errors';

export async function receiveUpload(
  request: Request,
  storage: StorageService,
  config: Config,
  outerSignal: AbortSignal,
) {
  if (
    !request.body ||
    !/^multipart\/form-data(?:;|$)/i.test(request.headers.get('content-type') ?? '')
  )
    throw new AppError('INVALID_EPUB', 422, '请选择一个 EPUB 文件');
  const budget = config.maxUploadBytes + MiB;
  const tooLarge = () =>
    new AppError('UPLOAD_TOO_LARGE', 413, '上传超过大小或字段限制', {
      maxFileBytes: config.maxUploadBytes,
    });
  if (Number(request.headers.get('content-length')) > budget) throw tooLarge();
  const upload = await storage.createUpload();
  const controller = new AbortController();
  const signal = AbortSignal.any([outerSignal, controller.signal]);
  const fail = (error: Error) => {
    queueMicrotask(() => controller.abort(error));
  };
  const jobs: Promise<void>[] = [];
  let idle: NodeJS.Timeout | undefined;
  let total = 0;
  let fileBytes = 0;
  let fileCount = 0;
  let fieldBytes = 0;
  const hash = createHash('sha256');
  const touch = () => {
    if (idle) clearTimeout(idle);
    idle = setTimeout(
      () => controller.abort(new AppError('UPLOAD_TIMEOUT', 408, '上传停滞，请重试')),
      config.uploadIdleTimeoutMs,
    );
  };
  try {
    signal.throwIfAborted();
    const parser = busboy({
      headers: Object.fromEntries(request.headers),
      limits: {
        files: 1,
        fileSize: config.maxUploadBytes + 1,
        fieldSize: 16 * 1024 + 1,
        fields: 64,
        parts: 65,
      },
    });
    parser.on('file', (name, file, info) => {
      fileCount++;
      // Prevent unhandled FileStream error events if the multipart pipeline aborts early.
      file.on('error', () => {});
      const mime = info.mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
      if (
        name !== 'file' ||
        !/\.epub$/i.test(info.filename) ||
        ![
          '',
          'application/epub+zip',
          'application/x-epub+zip',
          'application/zip',
          'application/octet-stream',
        ].includes(mime)
      ) {
        file.resume();
        fail(new AppError('INVALID_EPUB', 422, '只接受 file 字段中的 EPUB 文件'));
        return;
      }
      file.on('limit', () => fail(tooLarge()));
      const counter = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          fileBytes += chunk.length;
          if (fileBytes > config.maxUploadBytes) {
            done(tooLarge());
            return;
          }
          hash.update(chunk);
          done(null, chunk);
        },
      });
      const job = pipeline(
        file,
        counter,
        createWriteStream(upload.file, { flags: 'wx', mode: 0o600 }),
        { signal },
      );
      jobs.push(job);
      void job.catch((error) => {
        if (error instanceof AppError) {
          fail(error);
          return;
        }
        if (isStorageFailure(error)) {
          storage.markUnavailable();
          fail(storageError(error));
          return;
        }
        if (!signal.aborted) fail(new AppError('INVALID_EPUB', 422, '上传内容不完整，请重新上传'));
      });
    });
    parser.on('field', (_name, value, info) => {
      fieldBytes += Buffer.byteLength(value);
      if (info.valueTruncated || fieldBytes > 16 * 1024) fail(tooLarge());
    });
    parser.on('filesLimit', () => fail(tooLarge()));
    parser.on('fieldsLimit', () => fail(tooLarge()));
    parser.on('partsLimit', () => fail(tooLarge()));
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        total += chunk.length;
        touch();
        done(total > budget ? tooLarge() : null, chunk);
      },
    });
    touch();
    await pipeline(
      Readable.fromWeb(request.body as NodeReadableStream<Uint8Array>),
      counter,
      parser,
      { signal },
    );
    await Promise.all(jobs);
    signal.throwIfAborted();
    if (fileCount !== 1 || !fileBytes)
      throw new AppError('INVALID_EPUB', 422, '上传内容中没有有效 EPUB 文件');
    return { ...upload, sha256: hash.digest('hex'), fileSize: fileBytes };
  } catch (error) {
    controller.abort(error);
    await Promise.allSettled(jobs);
    await storage.removeUpload(upload);
    if (signal.reason instanceof AppError) throw signal.reason;
    if (error instanceof AppError) throw error;
    if (outerSignal.aborted) throw outerSignal.reason;
    throw new AppError('INVALID_EPUB', 422, '上传内容不完整，请重新上传');
  } finally {
    if (idle) clearTimeout(idle);
  }
}
