import type {
  Annotation,
  AnnotationValue,
  Book,
  LocalIntent,
  ReaderPreferences,
  ReadingState,
  ReadingStateValue,
  RecoveryDraft,
  RecoveryItem,
} from '@cubereader/shared';
import type { ReaderAnchorOutcome } from '../reader/engine/types';

export interface LocalReadingStateRecord {
  bookId: string;
  canonical: ReadingState | null;
  effective: ReadingStateValue | null;
  lastLocalActionAt: number | null;
}
export interface LocalAnnotationRecord {
  id: string;
  bookId: string;
  canonical: Annotation | null;
  effective: AnnotationValue | null;
  deletedAt: number | null;
  /** Explicit local deletion of an isolated edit whose book was already removed remotely. */
  localDeletedAt?: number;
}
export interface OfflineBookFile {
  bookId: string;
  blob: Blob;
  sha256: string;
  downloadedAt: number;
  lastAccessedAt: number;
  /** Identifies one committed download, so a late check cannot mark its replacement invalid. */
  downloadId?: string;
  /** A failed local check preserves the file for explicit replacement or removal. */
  invalidReason?: OfflineFileProblem;
}
export interface CachedBookCover {
  bookId: string;
  sha256: string;
  blob: Blob;
  /** Identifies a stored image so late decode failures cannot remove its replacement. */
  cacheId: string;
  cachedAt: number;
}
export type OfflineFileProblem = 'unavailable' | 'identity' | 'size' | 'checksum' | 'unreadable';
export interface LocalRecovery {
  id: string;
  dedupeKey: string;
  sourceEpoch: string;
  sourceDeviceId: string;
  sourceMutationId: string | null;
  entityId: string;
  bookId: string;
  bookSha256: string;
  reason: string;
  draft: RecoveryDraft;
  /** Original editor values for local-only drafts; never part of a synchronization DTO. */
  editorBasis?: AnnotationValue;
  createdAt: number;
  serverId: string | null;
  uploadStatus: 'pending' | 'stored' | 'local_only';
  uploadError?: string;
}
export interface SyncMeta {
  key: 'main';
  protocolVersion: 1;
  syncEpoch: string | null;
  lastServerSeq: number;
  bootstrapComplete: boolean;
  mode: 'uninitialized' | 'ready' | 'reconciling' | 'upgrade_required';
  generation: number;
  pendingLogout: boolean;
}
export interface SyncLease {
  key: 'main';
  ownerId: string;
  generation: number;
  expiresAt: number;
  renewedAt: number;
}
export interface Device {
  id: string;
  name: string;
  createdAt: number;
}
export interface ReconciliationSnapshot {
  key: string;
  sourceEpoch: string;
  entityType: string;
  entityId: string;
  value: Book | LocalReadingStateRecord | LocalAnnotationRecord | LocalIntent;
  createdAt: number;
}
export interface AnchorResolution {
  key: string;
  annotationId: string;
  bookId: string;
  bookSha256: string;
  anchorFingerprint: string;
  engineVersion: string;
  transformVersion: string;
  result: ReaderAnchorOutcome;
  checkedAt: number;
  chapterLabel?: string;
}
export type ReaderPreferenceRecord = { key: 'reader'; value: ReaderPreferences };
export type { Book, LocalIntent, RecoveryItem };
