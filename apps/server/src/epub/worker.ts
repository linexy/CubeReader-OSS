import { parentPort } from 'node:worker_threads';
import type { EpubLimits, WorkerResult } from './types';
import { validateEpub } from './validate';
import { AppError } from '../utils/errors';

parentPort?.on(
  'message',
  async (input: { file: string; directory: string; limits: EpubLimits }) => {
    try {
      const metadata = await validateEpub(input.file, input.directory, input.limits);
      parentPort?.postMessage({ ok: true, metadata } satisfies WorkerResult);
    } catch (error) {
      const failure =
        error instanceof AppError ? error : new AppError('INVALID_EPUB', 422, '无法解析 EPUB');
      parentPort?.postMessage({
        ok: false,
        code: failure.code,
        status: failure.status,
        message: failure.message,
        details: failure.details,
      } satisfies WorkerResult);
    }
  },
);
