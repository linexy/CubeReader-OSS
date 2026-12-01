import path from 'node:path';
import { AppError } from '../utils/errors';

export function safeZipPath(name: string): string {
  if (
    !name ||
    /[\0\\]/.test(name) ||
    name.startsWith('/') ||
    /^[a-z]:/i.test(name) ||
    name.split('/').includes('..')
  ) {
    throw new AppError('INVALID_EPUB', 422, 'EPUB 包含不安全的文件路径');
  }
  const normalized = path.posix.normalize(name).normalize('NFC').replace(/\/$/, '');
  if (!normalized || normalized === '.')
    throw new AppError('INVALID_EPUB', 422, 'EPUB 文件路径无效');
  return normalized;
}
export function resolveEpubReference(baseFile: string, href: string): string | null {
  if (/^https?:\/\//i.test(href)) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(href.split(/[?#]/, 1)[0] ?? '');
  } catch {
    throw new AppError('INVALID_EPUB', 422, 'EPUB 资源地址编码无效');
  }
  if (
    !decoded ||
    /[\0\\]/.test(decoded) ||
    decoded.startsWith('/') ||
    /^[a-z][a-z\d+.-]*:/i.test(decoded)
  ) {
    throw new AppError('INVALID_EPUB', 422, 'EPUB 资源地址无效');
  }
  const result = path.posix
    .normalize(path.posix.join(path.posix.dirname(baseFile), decoded))
    .normalize('NFC');
  if (result === '..' || result.startsWith('../'))
    throw new AppError('INVALID_EPUB', 422, 'EPUB 资源地址越出文件边界');
  return result;
}
