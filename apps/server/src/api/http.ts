import type { Context } from 'hono';
import type { ZodType } from 'zod';
import { AppError } from '../utils/errors';
import type { ErrorCode } from '@cubereader/shared';

export async function readJson<T>(
  context: Context,
  schema: ZodType<T>,
  limit = 2 * 1024 * 1024,
  tooLargeCode: ErrorCode = 'VALIDATION_ERROR',
): Promise<T> {
  if (!/^application\/json(?:;|$)/i.test(context.req.header('content-type') ?? ''))
    throw new AppError('VALIDATION_ERROR', 400, '请求需要 JSON 内容');
  if (Number(context.req.header('content-length')) > limit)
    throw new AppError(tooLargeCode, 413, '请求内容过大');
  const reader = context.req.raw.body?.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  if (!reader) throw new AppError('VALIDATION_ERROR', 400, '请求内容为空');
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > limit) {
        await reader.cancel();
        throw new AppError(tooLargeCode, 413, '请求内容过大');
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  let json: unknown;
  try {
    json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new AppError('VALIDATION_ERROR', 400, 'JSON 格式不正确');
  }
  const result = schema.safeParse(json);
  if (!result.success)
    throw new AppError('VALIDATION_ERROR', 400, '请求字段不符合要求', {
      fields: result.error.issues.map((i) => i.path.join('.')),
    });
  return result.data;
}
