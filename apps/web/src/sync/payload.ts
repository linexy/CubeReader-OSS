import {
  SYNC_REQUEST_MAX_BYTES,
  type Annotation,
  type Book,
  type LocalIntent,
  type SyncRequest,
} from '@cubereader/shared';
import { freezeIntent } from './intents';

export const syncRequestBytes = (request: SyncRequest): number =>
  new TextEncoder().encode(JSON.stringify(request)).length;

/** Reserve the full numeric envelope so a saved edit still fits after later pulls/receipts. */
export function assertSyncableIntent(intent: LocalIntent, deviceId: string): void {
  const request: SyncRequest = {
    protocolVersion: 1,
    syncEpoch: intent.syncEpoch,
    deviceId,
    lastServerSeq: Number.MAX_SAFE_INTEGER,
    mutations: [
      freezeIntent(intent, intent.desired.operation === 'create' ? 0 : Number.MAX_SAFE_INTEGER),
    ],
  };
  if (syncRequestBytes(request) > SYNC_REQUEST_MAX_BYTES)
    throw new Error('内容过长，无法同步。请缩短想法后保存。');
}

export function isolatedAnnotationMessage(
  intent: LocalIntent,
  book: Book | null | undefined,
  canonical?: Annotation | null,
): string | null {
  if (!intent.syncIssue) return null;
  if (!book || book.deletedAt !== null)
    return '书籍已移除，未同步内容仍保存在此设备，可复制或删除。';
  if (canonical?.deletedAt != null) return '原笔记已删除，未同步内容仍保存在此设备，可复制或删除。';
  return '内容过长，仅保存在此设备；请编辑并缩短想法后同步，也可以删除。';
}
