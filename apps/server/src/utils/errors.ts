import type { ErrorCode } from '@cubereader/shared';

export class AppError extends Error {
  constructor(
    public readonly code: ErrorCode,
    public readonly status: number,
    message: string,
    public readonly details: unknown = null,
    public readonly retryAfter?: number,
  ) {
    super(message);
    this.name = 'AppError';
  }
}
export function isFsError(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}
export function storageError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  return new AppError('STORAGE_UNAVAILABLE', 503, '存储暂不可用，请检查数据目录和剩余空间');
}

export function isStorageFailure(error: unknown): boolean {
  if (!(error instanceof Error) || !('code' in error) || typeof error.code !== 'string')
    return false;
  return (
    ['ENOSPC', 'EDQUOT', 'EACCES', 'EROFS', 'EIO'].includes(error.code) ||
    /^SQLITE_(FULL|READONLY|CANTOPEN|IOERR)(_|$)/.test(error.code)
  );
}
