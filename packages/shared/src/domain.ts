export type EntityId = string;
export type UnixMs = number;
export type Revision = number;
export type SyncEpoch = string;

export interface Book {
  id: EntityId;
  sha256: string;
  title: string;
  author: string | null;
  language: string | null;
  identifier: string | null;
  publisher: string | null;
  fileSize: number;
  hasCover: boolean;
  coverMediaType: 'image/webp' | null;
  revision: Revision;
  createdAt: UnixMs;
  updatedAt: UnixMs;
  deletedAt: UnixMs | null;
}

export interface ReadingStateValue {
  bookId: EntityId;
  cfi: string;
  chapterHref: string | null;
  sectionIndex: number | null;
  progress: number;
  /** First explicit completion, retained when returning to earlier pages. */
  finishedAt?: UnixMs | undefined;
}

export interface ReadingState extends ReadingStateValue {
  revision: Revision;
  originDeviceId: EntityId;
  clientUpdatedAt: UnixMs;
  serverUpdatedAt: UnixMs;
}

export type AnnotationKind = 'highlight' | 'underline' | 'wavy';

export interface AnnotationValue {
  id: EntityId;
  bookId: EntityId;
  kind: AnnotationKind;
  cfi: string;
  chapterHref: string | null;
  quoteExact: string;
  quotePrefix: string | null;
  quoteSuffix: string | null;
  color: string;
  note: string | null;
  createdAt: UnixMs;
  deletedAt: UnixMs | null;
}

export type AnnotationCreateValue = Omit<AnnotationValue, 'deletedAt'>;
export type AnnotationPatch = Partial<Pick<AnnotationValue, 'kind' | 'color' | 'note'>>;

export interface Annotation extends AnnotationValue {
  revision: Revision;
  /** Legacy snapshot metadata; synchronization orders edits by server receipt, without field arbitration. */
  fieldRevisions: { kind: Revision; color: Revision; note: Revision; deletedAt: Revision };
  originDeviceId: EntityId;
  clientUpdatedAt: UnixMs;
  serverUpdatedAt: UnixMs;
}

export type ReaderTheme = 'light' | 'sepia' | 'dark';
export type ReaderFlow = 'paginated' | 'scrolled';
export type ReaderSpread = 'auto' | 'single' | 'double';

export interface ReaderPreferences {
  theme: ReaderTheme;
  flow: ReaderFlow;
  spread: ReaderSpread;
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  letterSpacing: number;
  paragraphSpacing: number;
  paragraphIndent: number;
  pageMargin: number;
  textAlign: 'publisher' | 'left' | 'justify';
  respectPublisherStyles: boolean;
}

export const DEFAULT_READER_PREFERENCES: Readonly<ReaderPreferences> = {
  theme: 'light',
  flow: 'paginated',
  spread: 'auto',
  fontFamily: 'app-cjk-serif',
  fontSize: 18,
  lineHeight: 2,
  letterSpacing: 0,
  paragraphSpacing: 1,
  paragraphIndent: 2,
  pageMargin: 24,
  textAlign: 'justify',
  respectPublisherStyles: false,
};
