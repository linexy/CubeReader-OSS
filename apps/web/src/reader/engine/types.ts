import type { ReaderPreferences, ReadingStateValue } from '@cubereader/shared';
export type ReaderLocator = Omit<ReadingStateValue, 'bookId' | 'finishedAt'>;
export interface ReaderPageProgress {
  current: number;
  total: number;
}
export type ReaderBookSource = { bookId: string; sha256: string } & (
  { kind: 'remote'; url: string; etag?: string } | { kind: 'local'; blob: Blob }
);
export interface ReaderSession {
  sessionId: string;
  bookId: string;
}
export type ReaderUserAction =
  | 'next'
  | 'previous'
  | 'scroll'
  | 'toc'
  | 'internal-link'
  | 'progress'
  | 'search-result'
  | 'annotation'
  | 'tts';
export interface ReaderUserIntent {
  source: 'user';
  intentId: string;
  action: ReaderUserAction;
}
export type ReaderNavigationIntent = ReaderUserIntent | { source: 'restore' | 'sync' | 'tts' };
export type ReaderRelocationCause =
  ReaderNavigationIntent | { source: 'initialization' | 'layout' };
export interface ReaderTocItem {
  id: string;
  label: string;
  href: string;
  children: ReaderTocItem[];
}
export interface ReaderTtsChapterInfo {
  /** The original spine index; non-linear and navigation sections are excluded, not renumbered. */
  index: number;
  href: string;
  title: string;
}
export interface ReaderTtsSentence {
  index: number;
  text: string;
  /** UTF-16 positions in the normalized audible chapter text. */
  start: number;
  end: number;
  cfi: string;
  startCfi: string;
  endCfi: string;
}
export interface ReaderTtsChapter extends ReaderTtsChapterInfo {
  sentences: ReaderTtsSentence[];
  textLength: number;
}
export interface ReaderOpenOptions {
  session: ReaderSession;
  initialLocator: ReaderLocator | null;
  preferences: ReaderPreferences;
  signal: AbortSignal;
}
export interface ReaderSearchHit {
  id: string;
  cfi: string;
  chapterHref: string | null;
  excerpt: string;
  before: string;
  match: string;
  after: string;
}
export interface ReaderSearchRequest {
  searchId: string;
  query: string;
  signal: AbortSignal;
}
export interface ReaderSearchBatch {
  session: ReaderSession;
  searchId: string;
  hits: ReaderSearchHit[];
  scannedSections: number;
  totalSections: number;
  done: boolean;
}
export interface ReaderSelection {
  cfi: string;
  chapterHref: string | null;
  text: string;
  exact: string;
  prefix: string | null;
  suffix: string | null;
  viewportRect: { x: number; y: number; width: number; height: number };
}
export interface ReaderImage {
  src: string;
  alt: string;
}
export interface ReaderAnchorInput {
  annotationId: string;
  cfi: string;
  chapterHref: string | null;
  quoteExact: string;
  quotePrefix: string | null;
  quoteSuffix: string | null;
}
export type ReaderAnchorOutcome =
  | { status: 'resolved' | 'reanchored'; resolvedCfi: string; chapterHref: string | null }
  | { status: 'orphaned'; reason: 'not-found' | 'ambiguous' | 'unresolvable' }
  | { status: 'error'; code: string; retryable: boolean };
export type ReaderAnchorResult = ReaderAnchorOutcome & {
  session: ReaderSession;
  annotationId: string;
  anchorFingerprint: string;
  engineVersion: string;
  transformVersion: string;
};
export interface ReaderAnnotation {
  id: string;
  /** A CFI already verified by the caller, never written back into the original annotation. */
  cfi: string;
  kind: 'highlight' | 'underline' | 'wavy';
  hasNote?: boolean;
  color: string;
}
export interface ReaderTypographyState {
  requestedFont: string;
  appliedFont: string | null;
  status: 'publisher' | 'loading' | 'ready' | 'fallback';
  reason?: string;
}
export interface ReaderEventMap {
  ready: {
    session: ReaderSession;
    toc: ReaderTocItem[];
    locator: ReaderLocator | null;
    /** Current navigation entry, including its fragment; display only, never persisted. */
    tocHref?: string | null;
    pageProgress: ReaderPageProgress | null;
    atEnd?: boolean;
    completionRestored?: boolean;
    initialLocationStatus: 'restored' | 'default' | 'fallback';
    engineVersion: string;
    transformVersion: string;
  };
  relocated: {
    session: ReaderSession;
    locator: ReaderLocator;
    tocHref?: string | null;
    pageProgress: ReaderPageProgress | null;
    atEnd?: boolean;
    cause: ReaderRelocationCause;
  };
  endRequested: { session: ReaderSession; locator: ReaderLocator };
  selection: { session: ReaderSession; selection: ReaderSelection | null };
  imageActivated: { session: ReaderSession; image: ReaderImage };
  dismissOverlays: { session: ReaderSession };
  contentTapped: {
    session: ReaderSession;
    /** Physical horizontal position in the reading viewport, from 0 to 1. */
    fractionX: number;
  };
  typographyChanged: { session: ReaderSession; typography: ReaderTypographyState };
  annotationActivated: {
    session: ReaderSession;
    annotationId: string;
    viewportRect: ReaderSelection['viewportRect'];
  };
  footnoteActivated: {
    session: ReaderSession;
    text: string;
    viewportRect: ReaderSelection['viewportRect'];
  };
  linkActivated: { session: ReaderSession; href: string; external: boolean };
  error: { session: ReaderSession; code: string; recoverable: boolean; error: unknown };
}
export const userIntent = (action: ReaderUserAction): ReaderUserIntent => ({
  source: 'user',
  intentId: crypto.randomUUID(),
  action,
});
