import type { Annotation, Book, ReadingState, SyncEpoch } from './domain';
import type { RecoveryItem } from './sync';

export const ERROR_CODES = [
  'AUTH_REQUIRED',
  'AUTH_INVALID',
  'AUTH_RATE_LIMITED',
  'ORIGIN_NOT_ALLOWED',
  'VALIDATION_ERROR',
  'BOOK_NOT_FOUND',
  'BOOK_DELETED',
  'BOOK_EXISTS',
  'BOOK_REVISION_CONFLICT',
  'BOOK_IDENTITY_MISMATCH',
  'STORAGE_FILE_MISSING',
  'STORAGE_UNAVAILABLE',
  'SERVER_SHUTTING_DOWN',
  'DICTIONARY_UNAVAILABLE',
  'DICTIONARY_INVALID',
  'WIKIPEDIA_UNAVAILABLE',
  'TTS_DISABLED',
  'TTS_UNAVAILABLE',
  'TTS_QUEUE_FULL',
  'TTS_TIMEOUT',
  'TTS_CANCELLED',
  'INVALID_EPUB',
  'UPLOAD_TOO_LARGE',
  'UPLOAD_BUSY',
  'UPLOAD_TIMEOUT',
  'EPUB_RESOURCE_LIMIT',
  'EPUB_VALIDATION_TIMEOUT',
  'SYNC_PROTOCOL_UNSUPPORTED',
  'SYNC_EPOCH_MISMATCH',
  'SYNC_CURSOR_INVALID',
  'SYNC_INVALID_MUTATION',
  'SYNC_DUPLICATE_ENTITY',
  'SYNC_PAYLOAD_TOO_LARGE',
  'MUTATION_ID_REUSE',
  'ANNOTATION_ID_EXISTS',
  'ANNOTATION_DELETED',
  'INTERNAL_ERROR',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];
export interface AuthStatus {
  enabled: boolean;
  authenticated: boolean;
  expiresAt: number | null;
}
export interface DeviceTokenLoginRequest {
  password: string;
  deviceId: string;
  deviceName?: string;
}
export interface DeviceTokenLoginResponse {
  enabled: boolean;
  authenticated: boolean;
  token: string | null;
  tokenId: string | null;
  expiresAt: number | null;
}
export interface BootstrapResponse {
  protocolVersion: 1;
  syncEpoch: SyncEpoch;
  serverHeadSeq: number;
  books: Book[];
  readingStates: ReadingState[];
  annotations: Annotation[];
  recoveryItems: RecoveryItem[];
}
export interface UpdateBookRequest {
  baseRevision: number;
  title?: string;
  author?: string | null;
}
export interface DeleteBookRequest {
  baseRevision: number;
}
