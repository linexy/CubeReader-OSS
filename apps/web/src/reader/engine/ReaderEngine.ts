import type { ReaderPreferences } from '@cubereader/shared';
import type {
  ReaderBookSource,
  ReaderOpenOptions,
  ReaderUserIntent,
  ReaderNavigationIntent,
  ReaderLocator,
  ReaderTocItem,
  ReaderSearchRequest,
  ReaderSearchBatch,
  ReaderEventMap,
  ReaderAnnotation,
  ReaderAnchorInput,
  ReaderAnchorResult,
  ReaderTtsChapterInfo,
  ReaderTtsChapter,
} from './types';
/** Reading and verified-anchor drawing; local persistence belongs to the controller/services. */
export interface ReaderEngine {
  mount(container: HTMLElement): Promise<void>;
  open(source: ReaderBookSource, options: ReaderOpenOptions): Promise<void>;
  close(): Promise<void>;
  destroy(): Promise<void>;
  next(intent: ReaderUserIntent): Promise<void>;
  previous(intent: ReaderUserIntent): Promise<void>;
  goTo(locator: ReaderLocator, intent: ReaderNavigationIntent): Promise<void>;
  goToCfi(cfi: string, intent: ReaderNavigationIntent): Promise<void>;
  goToHref(href: string, intent: ReaderUserIntent): Promise<void>;
  goToProgress(progress: number, intent: ReaderUserIntent): Promise<void>;
  getCurrentLocator(): ReaderLocator | null;
  getToc(): ReaderTocItem[];
  getTtsChapters(): ReaderTtsChapterInfo[];
  readTtsChapter(index: number, signal?: AbortSignal): Promise<ReaderTtsChapter>;
  /** Returns the containing/next sentence, or -1 for an empty or different chapter. */
  findTtsSentence(chapter: ReaderTtsChapter, cfi: string): number;
  /** Paint the current sentence without navigation, selection or reading-position events. */
  setTtsHighlight(cfi: string | null): void;
  setPreferences(preferences: ReaderPreferences): Promise<void>;
  resolveAnchors(
    anchors: readonly ReaderAnchorInput[],
    options: { signal: AbortSignal },
  ): AsyncIterable<ReaderAnchorResult>;
  setAnnotations(annotations: readonly ReaderAnnotation[]): Promise<void>;
  addAnnotation(annotation: ReaderAnnotation): Promise<void>;
  updateAnnotation(annotation: ReaderAnnotation): Promise<void>;
  removeAnnotation(annotationId: string): Promise<void>;
  search(request: ReaderSearchRequest): AsyncIterable<ReaderSearchBatch>;
  clearSearch(): Promise<void>;
  clearSelection(): void;
  on<K extends keyof ReaderEventMap>(
    event: K,
    handler: (payload: ReaderEventMap[K]) => void,
  ): () => void;
}
