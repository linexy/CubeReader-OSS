import type { ErrorCode } from '@cubereader/shared';
export interface EpubLimits {
  zipMaxEntries: number;
  zipMaxTotalBytes: number;
  zipMaxEntryBytes: number;
  zipMaxXmlBytes: number;
  coverMaxInputPixels: number;
}
export interface EpubMetadata {
  title: string;
  author: string | null;
  language: string | null;
  identifier: string | null;
  publisher: string | null;
  hasCover: boolean;
}
export type WorkerResult =
  | { ok: true; metadata: EpubMetadata }
  | { ok: false; code: ErrorCode; status: number; message: string; details: unknown };
