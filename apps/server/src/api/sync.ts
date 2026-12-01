import type { Context } from 'hono';
import { z } from 'zod';
import { SYNC_REQUEST_MAX_BYTES, SyncRequestSchema } from '@cubereader/shared';
import { readJson } from './http';
import { AppError } from '../utils/errors';

export async function readSyncRequest(context: Context) {
  const input = await readJson(
    context,
    z.unknown(),
    SYNC_REQUEST_MAX_BYTES,
    'SYNC_PAYLOAD_TOO_LARGE',
  );
  if (
    input &&
    typeof input === 'object' &&
    'protocolVersion' in input &&
    input.protocolVersion !== 1
  )
    throw new AppError('SYNC_PROTOCOL_UNSUPPORTED', 409, '请更新应用后同步');
  const result = SyncRequestSchema.safeParse(input);
  if (!result.success) {
    const duplicate = result.error.issues.some((issue) => issue.message.startsWith('Duplicate'));
    throw new AppError(
      duplicate ? 'SYNC_DUPLICATE_ENTITY' : 'SYNC_INVALID_MUTATION',
      400,
      '同步请求字段不符合要求',
    );
  }
  return result.data;
}
