import type {
  Annotation,
  AnnotationCreateValue,
  AnnotationPatch,
  AnnotationValue,
  Book,
  EntityId,
  ReadingState,
  ReadingStateValue,
  Revision,
  SyncEpoch,
  UnixMs,
} from './domain';

export interface BaseMutation {
  mutationId: EntityId;
  baseRevision: number;
  clientUpdatedAt: UnixMs;
}
export interface ReadingStateMutation extends BaseMutation {
  entityType: 'reading_state';
  entityId: EntityId;
  operation: 'upsert';
  payload: Omit<ReadingStateValue, 'bookId'>;
}
type AnnotationMutationBase = BaseMutation & {
  entityType: 'annotation';
  entityId: EntityId;
  bookId: EntityId;
};
export type AnnotationMutation = AnnotationMutationBase &
  (
    | { operation: 'create'; payload: Omit<AnnotationCreateValue, 'id' | 'bookId'> }
    | { operation: 'patch'; payload: AnnotationPatch }
    | { operation: 'delete' }
  );
export type SyncMutation = ReadingStateMutation | AnnotationMutation;
export interface SyncRequest {
  protocolVersion: 1;
  syncEpoch: SyncEpoch;
  deviceId: EntityId;
  lastServerSeq: number;
  mutations: SyncMutation[];
  limit?: number;
}
export type RecoveryDraft =
  | { entityType: 'reading_state'; operation: 'upsert'; value: ReadingStateValue }
  | {
      entityType: 'annotation';
      operation: 'create' | 'patch' | 'delete';
      value: AnnotationValue;
      patch?: AnnotationPatch;
    };
/** Read-only compatibility for records written by earlier development builds. */
export interface RecoveryItem {
  id: EntityId;
  sourceEpoch: SyncEpoch;
  sourceDeviceId: EntityId;
  sourceMutationId: EntityId | null;
  entityId: EntityId;
  bookId: EntityId;
  bookSha256: string;
  reason: string;
  draft: RecoveryDraft;
  canonical: ReadingState | Annotation | null;
  revision: Revision;
  createdAt: UnixMs;
  updatedAt: UnixMs;
  resolvedAt: UnixMs | null;
}
export type MutationStatus = 'applied' | 'noop' | 'rejected';
export interface MutationResult {
  mutationId: EntityId;
  entityType: 'reading_state' | 'annotation';
  entityId: EntityId;
  status: MutationStatus;
  duplicate: boolean;
  appliedRevision: Revision | null;
  resultSeq: number | null;
  authoritative: ReadingState | Annotation | null;
  /** Retained wire field; basic synchronization never creates recovery copies. */
  recovery: null;
  reason?: string;
}
interface SyncChangeMeta {
  seq: number;
  entityId: EntityId;
  operation: 'upsert' | 'delete';
  serverUpdatedAt: UnixMs;
}
export type SyncChange = SyncChangeMeta &
  (
    | { entityType: 'book'; payload: Book }
    | { entityType: 'reading_state'; payload: ReadingState }
    | { entityType: 'annotation'; payload: Annotation }
    | { entityType: 'recovery'; payload: RecoveryItem }
  );
export interface SyncResponse {
  protocolVersion: 1;
  syncEpoch: SyncEpoch;
  mutationResults: MutationResult[];
  changes: SyncChange[];
  nextServerSeq: number;
  serverHeadSeq: number;
  hasMore: boolean;
}
export type MutationQueueStatus = 'queued' | 'inflight';
/** The request limit is shared by local validation and the server body reader. */
export const SYNC_REQUEST_MAX_BYTES = 2 * 1024 * 1024;
export interface LocalIntent {
  id: EntityId;
  entityType: 'reading_state' | 'annotation';
  entityId: EntityId;
  bookId: EntityId;
  bookSha256: string;
  syncEpoch: SyncEpoch;
  status: MutationQueueStatus;
  slotKey: string;
  baseRevision: number | null;
  dependsOnMutationId: EntityId | null;
  expectedBefore: ReadingStateValue | AnnotationValue | null;
  desired: RecoveryDraft;
  clientUpdatedAt: UnixMs;
  queuedAt: UnixMs;
  frozen: SyncMutation | null;
  /** Local-only isolation metadata; never included in a synchronization mutation. */
  syncIssue?: {
    code: 'payload_too_large';
    bytes: number;
  };
}
