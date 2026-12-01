import '../polyfillCrypto';
import type { ReaderPreferences } from '@cubereader/shared';
import { FoliateReaderEngine } from '../reader/engine/FoliateReaderEngine';
import { restorePreferences } from '../reader/preferences';
import {
  userIntent,
  type ReaderAnchorInput,
  type ReaderAnnotation,
  type ReaderLocator,
  type ReaderNavigationIntent,
  type ReaderTtsChapter,
  type ReaderUserAction,
} from '../reader/engine/types';

declare global {
  interface Window {
    AndroidHost?: {
      postEvent(type: string, payloadJson: string): void;
    };
    CubeReaderBridge?: {
      dispatch(commandJson: string): void;
    };
  }
}

type BridgeCommand =
  | {
      type: 'open';
      bookId: string;
      sha256: string;
      bookUrl: string;
      sessionId: string;
      initialLocator: ReaderLocator | null;
      preferences: Partial<ReaderPreferences> | null;
    }
  | { type: 'close' }
  | { type: 'next' }
  | { type: 'previous' }
  | {
      type: 'goToCfi';
      cfi: string;
      source?: 'user' | 'restore' | 'sync' | 'tts';
      action?: ReaderUserAction;
    }
  | { type: 'goToHref'; href: string; action?: ReaderUserAction }
  | { type: 'goToProgress'; progress: number }
  | { type: 'setPreferences'; preferences: Partial<ReaderPreferences> }
  | { type: 'setAnnotations'; annotations: ReaderAnnotation[] }
  | { type: 'addAnnotation'; annotation: ReaderAnnotation }
  | { type: 'updateAnnotation'; annotation: ReaderAnnotation }
  | { type: 'removeAnnotation'; annotationId: string }
  | { type: 'resolveAnchors'; requestId: string; anchors: ReaderAnchorInput[] }
  | { type: 'search'; searchId: string; query: string }
  | { type: 'clearSearch' }
  | { type: 'clearSelection' }
  | { type: 'readTtsChapter'; requestId: string; chapterIndex: number }
  | { type: 'findTtsSentence'; requestId: string; chapterIndex: number; cfi: string }
  | { type: 'setTtsHighlight'; cfi: string | null };

function emit(type: string, payload: unknown) {
  try {
    window.AndroidHost?.postEvent(type, JSON.stringify(payload));
  } catch (error) {
    console.error('[CubeReaderBridge] postEvent failed', type, error);
  }
}

async function resolveImageDataUrl(src: string): Promise<string> {
  if (!src) return src;
  // Convert WebView-local blob: URLs to base64 data URLs so native Android can decode them.
  if (src.startsWith('blob:')) {
    const response = await fetch(src);
    const blob = await response.blob();
    if (blob.type === 'image/svg+xml') {
      const svgUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ''));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
      return rasterizeSvgDataUrl(svgUrl);
    }
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ''));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }
  if (src.startsWith('data:image/svg+xml')) {
    return rasterizeSvgDataUrl(src);
  }
  return src;
}

async function rasterizeSvgDataUrl(svgDataUrl: string): Promise<string> {
  return new Promise<string>((resolve) => {
    const img = new Image();
    img.onload = () => {
      const w = Math.max(1, Math.min(2048, img.naturalWidth || 1024));
      const h = Math.max(1, Math.min(2048, img.naturalHeight || 1024));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(img, 0, 0, w, h);
        try {
          resolve(canvas.toDataURL('image/png'));
          return;
        } catch {
          // Fall through
        }
      }
      resolve(svgDataUrl);
    };
    img.onerror = () => resolve(svgDataUrl);
    img.src = svgDataUrl;
  });
}

function applyPaperBackground(theme: ReaderPreferences['theme']) {
  const bg = theme === 'dark' ? '#000000' : theme === 'sepia' ? '#f3ecd8' : '#f8f8fa';
  document.documentElement.style.background = bg;
  document.body.style.background = bg;
  const root = document.getElementById('reader-root');
  if (root) root.style.background = bg;
}

class AndroidReaderBridge {
  private engine: FoliateReaderEngine | null = null;
  private openAbort: AbortController | null = null;
  private searchAbort: AbortController | null = null;
  private anchorAbort: AbortController | null = null;
  private ttsChapters = new Map<number, ReaderTtsChapter>();

  private async resetEngine() {
    this.searchAbort?.abort();
    this.anchorAbort?.abort();
    this.openAbort?.abort();
    this.searchAbort = null;
    this.anchorAbort = null;
    this.openAbort = null;
    this.ttsChapters.clear();
    if (this.engine) {
      try {
        await this.engine.destroy();
      } catch {
        // Ignore teardown races on rapid book switch.
      }
      this.engine = null;
    }
    const root = document.getElementById('reader-root');
    if (root) root.replaceChildren();
  }

  private wireEvents(engine: FoliateReaderEngine) {
    engine.on('ready', (payload) => {
      emit('ready', { ...payload, ttsChapters: engine.getTtsChapters() });
    });
    engine.on('relocated', (payload) => emit('relocated', payload));
    engine.on('endRequested', (payload) => emit('endRequested', payload));
    engine.on('selection', (payload) => emit('selection', payload));
    engine.on('contentTapped', (payload) => emit('contentTapped', payload));
    engine.on('annotationActivated', (payload) => emit('annotationActivated', payload));
    engine.on('footnoteActivated', (payload) => emit('footnoteActivated', payload));
    engine.on('imageActivated', (payload) => {
      void resolveImageDataUrl(payload.image.src)
        .then((resolvedSrc) => {
          emit('imageActivated', {
            ...payload,
            image: { ...payload.image, src: resolvedSrc },
          });
        })
        .catch(() => {
          emit('imageActivated', payload);
        });
    });
    engine.on('linkActivated', (payload) => emit('linkActivated', payload));
    engine.on('dismissOverlays', (payload) => emit('dismissOverlays', payload));
    engine.on('typographyChanged', (payload) => emit('typographyChanged', payload));
    engine.on('error', (payload) =>
      emit('error', {
        session: payload.session,
        code: payload.code,
        recoverable: payload.recoverable,
        message:
          payload.error instanceof Error
            ? payload.error.message
            : typeof payload.error === 'string'
              ? payload.error
              : '阅读器发生错误',
      }),
    );
  }

  async handle(command: BridgeCommand) {
    switch (command.type) {
      case 'open': {
        await this.resetEngine();
        const root = document.getElementById('reader-root');
        if (!root) throw new Error('Missing reader-root container');
        const preferences = restorePreferences(command.preferences);
        applyPaperBackground(preferences.theme);
        const engine = new FoliateReaderEngine();
        this.engine = engine;
        this.wireEvents(engine);
        const abort = new AbortController();
        this.openAbort = abort;
        // Wait briefly for Android WebView layout pass so foliate-js never paginates into 0x0.
        const waitStart = performance.now();
        while (
          (root.clientWidth < 16 || root.clientHeight < 16) &&
          performance.now() - waitStart < 1000
        ) {
          if (abort.signal.aborted) return;
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
        if (abort.signal.aborted) return;
        await engine.mount(root);
        try {
          await engine.open(
            {
              kind: 'remote',
              bookId: command.bookId,
              sha256: command.sha256,
              url: command.bookUrl,
            },
            {
              session: { sessionId: command.sessionId, bookId: command.bookId },
              initialLocator: command.initialLocator,
              preferences,
              signal: abort.signal,
            },
          );
        } catch (error) {
          if (abort.signal.aborted) return;
          emit('error', {
            session: { sessionId: command.sessionId, bookId: command.bookId },
            code: 'OPEN_FAILED',
            recoverable: true,
            message: error instanceof Error ? error.message : '打开书籍失败',
          });
        }
        return;
      }
      case 'close':
        await this.resetEngine();
        return;
      case 'next':
        await this.engine?.next(userIntent('next'));
        return;
      case 'previous':
        await this.engine?.previous(userIntent('previous'));
        return;
      case 'goToCfi': {
        const intent: ReaderNavigationIntent =
          command.source && command.source !== 'user'
            ? { source: command.source }
            : userIntent(command.action ?? 'annotation');
        await this.engine?.goToCfi(command.cfi, intent);
        return;
      }
      case 'goToHref':
        await this.engine?.goToHref(command.href, userIntent(command.action ?? 'toc'));
        return;
      case 'goToProgress':
        await this.engine?.goToProgress(command.progress, userIntent('progress'));
        return;
      case 'setPreferences': {
        const preferences = restorePreferences(command.preferences);
        applyPaperBackground(preferences.theme);
        await this.engine?.setPreferences(preferences);
        return;
      }
      case 'setAnnotations':
        await this.engine?.setAnnotations(command.annotations);
        return;
      case 'addAnnotation':
        await this.engine?.addAnnotation(command.annotation);
        return;
      case 'updateAnnotation':
        await this.engine?.updateAnnotation(command.annotation);
        return;
      case 'removeAnnotation':
        await this.engine?.removeAnnotation(command.annotationId);
        return;
      case 'resolveAnchors': {
        if (!this.engine) return;
        this.anchorAbort?.abort();
        const abort = new AbortController();
        this.anchorAbort = abort;
        const results = [];
        try {
          for await (const result of this.engine.resolveAnchors(command.anchors, {
            signal: abort.signal,
          })) {
            results.push(result);
            if (results.length >= 25) {
              emit('anchorsResolved', {
                requestId: command.requestId,
                results: results.splice(0, results.length),
                done: false,
              });
            }
          }
          if (!abort.signal.aborted) {
            emit('anchorsResolved', {
              requestId: command.requestId,
              results,
              done: true,
            });
          }
        } catch {
          if (!abort.signal.aborted) {
            emit('anchorsResolved', { requestId: command.requestId, results, done: true });
          }
        }
        return;
      }
      case 'search': {
        if (!this.engine) return;
        this.searchAbort?.abort();
        const abort = new AbortController();
        this.searchAbort = abort;
        try {
          for await (const batch of this.engine.search({
            searchId: command.searchId,
            query: command.query,
            signal: abort.signal,
          })) {
            if (abort.signal.aborted) break;
            emit('searchBatch', batch);
          }
        } catch {
          if (!abort.signal.aborted) {
            emit('searchBatch', {
              searchId: command.searchId,
              hits: [],
              scannedSections: 0,
              totalSections: 0,
              done: true,
            });
          }
        }
        return;
      }
      case 'clearSearch':
        this.searchAbort?.abort();
        this.searchAbort = null;
        await this.engine?.clearSearch();
        return;
      case 'clearSelection':
        this.engine?.clearSelection();
        return;
      case 'readTtsChapter': {
        if (!this.engine) {
          emit('ttsChapterLoaded', {
            requestId: command.requestId,
            chapterIndex: command.chapterIndex,
            error: '阅读器尚未就绪',
          });
          return;
        }
        try {
          const cached = this.ttsChapters.get(command.chapterIndex);
          const chapter =
            cached ??
            (await this.engine.readTtsChapter(command.chapterIndex, this.openAbort?.signal));
          this.ttsChapters.set(command.chapterIndex, chapter);
          emit('ttsChapterLoaded', {
            requestId: command.requestId,
            chapterIndex: command.chapterIndex,
            chapter,
          });
        } catch (error) {
          emit('ttsChapterLoaded', {
            requestId: command.requestId,
            chapterIndex: command.chapterIndex,
            error: error instanceof Error ? error.message : '读取章节文本失败',
          });
        }
        return;
      }
      case 'findTtsSentence': {
        if (!this.engine) {
          emit('ttsSentenceFound', { requestId: command.requestId, sentenceIndex: -1 });
          return;
        }
        try {
          const chapter =
            this.ttsChapters.get(command.chapterIndex) ??
            (await this.engine.readTtsChapter(command.chapterIndex, this.openAbort?.signal));
          this.ttsChapters.set(command.chapterIndex, chapter);
          const sentenceIndex = this.engine.findTtsSentence(chapter, command.cfi);
          emit('ttsSentenceFound', { requestId: command.requestId, sentenceIndex });
        } catch {
          emit('ttsSentenceFound', { requestId: command.requestId, sentenceIndex: -1 });
        }
        return;
      }
      case 'setTtsHighlight':
        this.engine?.setTtsHighlight(command.cfi);
        return;
    }
  }
}

const bridge = new AndroidReaderBridge();

window.CubeReaderBridge = {
  dispatch(commandJson: string) {
    try {
      const command = JSON.parse(commandJson) as BridgeCommand;
      void bridge.handle(command).catch((error) => {
        emit('error', {
          code: 'BRIDGE_COMMAND_FAILED',
          recoverable: true,
          message: error instanceof Error ? error.message : '阅读器指令执行失败',
        });
      });
    } catch (error) {
      emit('error', {
        code: 'BRIDGE_PARSE_FAILED',
        recoverable: true,
        message: error instanceof Error ? error.message : '阅读器指令解析失败',
      });
    }
  },
};

emit('bridgeReady', { ok: true });
