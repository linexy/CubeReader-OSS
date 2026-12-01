import type { Book, OfflineBookFile, OfflineFileProblem } from '../db/schema';

// Only copies made here after a full read and digest are trusted by the reader.
// The weak keys retain neither an IDB storage handle nor a second raw byte buffer.
const verifiedReadingCopies = new WeakMap<Blob, string>();

export function fileProblem(
  book: Book | undefined,
  file: OfflineBookFile | undefined,
  includePreviousCheck = true,
): OfflineFileProblem | null {
  if (!book || book.deletedAt !== null || !file) return 'unavailable';
  if (file.sha256 !== book.sha256) return 'identity';
  if (!(file.blob instanceof Blob)) return 'unreadable';
  if (file.blob.size === 0 || file.blob.size !== book.fileSize) return 'size';
  return includePreviousCheck ? (file.invalidReason ?? null) : null;
}

export function hasCompleteDownload(book: Book, file: OfflineBookFile | undefined): boolean {
  return fileProblem(book, file) === null;
}

export function sameDownload(left: OfflineBookFile, right: OfflineBookFile): boolean {
  return (
    left.downloadId === right.downloadId &&
    left.sha256 === right.sha256 &&
    left.downloadedAt === right.downloadedAt &&
    (left.blob instanceof Blob ? left.blob.size : null) ===
      (right.blob instanceof Blob ? right.blob.size : null)
  );
}

export async function inspectBookBlob(blob: Blob, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const bytes = await blob.arrayBuffer();
  signal?.throwIfAborted();
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  signal?.throwIfAborted();
  const sha256 = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  return { bytes, sha256 };
}

export async function hashBookBlob(blob: Blob, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  return verifiedReadingCopies.get(blob) ?? (await inspectBookBlob(blob, signal)).sha256;
}

export async function snapshotBookBlob(blob: Blob, signal?: AbortSignal) {
  const inspected = await inspectBookBlob(blob, signal);
  // Copy before returning or rewriting the IDB record: WebKit can invalidate its Blob handle.
  const copy = new Blob([inspected.bytes], { type: 'application/epub+zip' });
  verifiedReadingCopies.set(copy, inspected.sha256);
  return { blob: copy, sha256: inspected.sha256 };
}

export const fileProblemMessage: Record<OfflineFileProblem, string> = {
  unavailable: '此文件不属于当前书架中的书籍',
  identity: '本地文件与书籍版本不符，请重新下载',
  size: '本地文件不完整，请重新下载',
  checksum: '本地文件校验失败，请重新下载',
  unreadable: '浏览器无法读取此文件，请重新下载',
};
