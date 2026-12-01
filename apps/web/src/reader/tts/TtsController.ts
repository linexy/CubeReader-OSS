import { ApiError } from '../../api/client';
import {
  isAppUpdatePreparing,
  onAppUpdatePreparation,
  setPendingWork,
} from '../../pwa/pendingWork';
import type { ReaderEngine } from '../engine/ReaderEngine';
import type { ReaderTtsChapter, ReaderTtsSentence } from '../engine/types';
import type { TtsClient } from './client';
import type { ListeningPositionStore } from './position';
import {
  TTS_RATES,
  TTS_VOICES,
  type ListeningPosition,
  type SleepTimer,
  type TtsAudio,
  type TtsRate,
  type TtsSnapshot,
  type TtsState,
  type TtsVoice,
} from './types';

interface Cursor {
  chapterIndex: number;
  sentenceIndex: number;
}
interface Clip extends TtsAudio {
  url: string;
}
interface Metadata {
  title: string;
  author: string | null;
  artwork?: string;
}

function createAudio(): HTMLAudioElement {
  const audio = document.createElement('audio');
  audio.preload = 'auto';
  audio.setAttribute('playsinline', '');
  audio.dataset.ttsAudio = 'true';
  audio.hidden = true;
  document.body.append(audio);
  return audio;
}
function silentAudio(): Blob {
  const bytes = new ArrayBuffer(44 + 4800),
    view = new DataView(bytes);
  const tag = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };
  tag(0, 'RIFF');
  view.setUint32(4, bytes.byteLength - 8, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 24_000, true);
  view.setUint32(28, 48_000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, 'data');
  view.setUint32(40, 4800, true);
  return new Blob([bytes], { type: 'audio/wav' });
}
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** Owns one media element. Audio events never navigate the EPUB or write reading progress. */
export class TtsController {
  private readonly listeners = new Set<() => void>();
  private readonly chapters = new Map<number, ReaderTtsChapter>();
  private readonly emptyChapters = new Set<number>();
  private readonly clips = new Map<string, Clip>();
  private readonly durations = new Map<string, number>();
  private readonly requests = new Map<string, Promise<Clip>>();
  private readonly cleanups: (() => void)[] = [];
  private readonly saveKey = `listening:${crypto.randomUUID()}`;
  private readonly audio: HTMLAudioElement;
  private abort = new AbortController();
  private disposed = false;
  private blocked = false;
  private wanted = false;
  private interrupted = false;
  private recoveryAttempts = 0;
  private pendingSeek = false;
  private statusChecked = false;
  private cursor: Cursor | null = null;
  private readingCursor: Cursor | null = null;
  private seconds = 0;
  private state: TtsState = 'idle';
  private voice: TtsVoice = '冰糖';
  private rate: TtsRate = 1;
  private timer: SleepTimer = { kind: 'off' };
  private message: string | null = null;
  private enabled: boolean | null = null;
  private storageWarning = false;
  private savedAt = 0;
  private restored: ListeningPosition | null;
  private loadedKey: string | null = null;
  private loadedSerial = 0;
  private handledEnd = -1;
  private prefetchSignal: AbortSignal | null = null;
  private previewVoice: TtsVoice | null = null;
  private previewResume = false;
  private previewUrl: string | null = null;
  private unlockUrl: string | null = null;
  private mediaMetadataKey = '';
  private metadata: Metadata;
  private snapshot: TtsSnapshot;

  constructor(
    private readonly engine: ReaderEngine,
    private readonly client: TtsClient,
    private readonly positions: ListeningPositionStore,
    metadata: Metadata,
    audio?: HTMLAudioElement,
  ) {
    this.audio = audio ?? createAudio();
    this.metadata = metadata;
    this.restored = positions.load();
    if (this.restored) {
      this.voice = this.restored.voice;
      this.rate = this.restored.rate;
    }
    this.snapshot = this.buildSnapshot();
    this.listen(this.audio, 'timeupdate', () => this.tick());
    this.listen(this.audio, 'ended', () => this.ended());
    this.listen(this.audio, 'playing', () => {
      if (!this.loadedKey || this.previewVoice || !this.wanted || this.expireTimer()) return;
      this.interrupted = false;
      this.recoveryAttempts = 0;
      this.state = 'playing';
      this.message = null;
      this.publish();
    });
    this.listen(this.audio, 'pause', () => {
      if (
        this.audio.paused &&
        !this.audio.ended &&
        this.state === 'playing' &&
        !this.previewVoice &&
        this.wanted
      ) {
        // iOS may interrupt the media element while waking the display. Keep the
        // user's playback intent so the foreground lifecycle can resume it.
        this.captureTime();
        this.interrupted = true;
        this.state = 'paused';
        this.save();
        this.publish();
        if (this.recoveryAttempts < 2) queueMicrotask(() => this.resumeInterruptedPlayback());
      }
    });
    this.listen(this.audio, 'waiting', () => {
      if (this.wanted && this.loadedKey && !this.previewVoice) {
        this.state = 'buffering';
        this.publish();
      }
    });
    this.listen(this.audio, 'error', () => {
      // Firefox can dispatch a delayed decode error for the short activation
      // clip after the real sentence request has already started. The
      // activation clip is intentionally best effort; it must not retire the
      // active listening session.
      if (this.unlockUrl) return;
      if (this.loadedKey && this.audio.error)
        this.fail(new Error('音频播放失败，请点播放重试。'), this.abort.signal);
    });
    const interval = setInterval(() => this.tick(), 1000);
    this.cleanups.push(() => clearInterval(interval));
    if (typeof document !== 'undefined') {
      this.listen(document, 'visibilitychange', () => {
        this.expireTimer();
        this.save();
        this.resumeInterruptedPlayback();
      });
      // iOS and installed PWAs may emit pagehide when the app is backgrounded or
      // the screen locks. Route teardown owns stopping; lifecycle events only save.
      this.listen(window, 'pagehide', () => this.save());
      this.listen(window, 'pageshow', () => this.resumeInterruptedPlayback());
      this.listen(window, 'focus', () => this.resumeInterruptedPlayback());
    }
    this.cleanups.push(onAppUpdatePreparation(() => this.pause()));
    this.installMediaSession();
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getSnapshot = () => this.snapshot;
  private listen(target: EventTarget, name: string, listener: EventListener) {
    target.addEventListener(name, listener);
    this.cleanups.push(() => target.removeEventListener(name, listener));
  }
  private key(cursor: Cursor) {
    return `${this.voice}:${cursor.chapterIndex}:${cursor.sentenceIndex}`;
  }
  private currentSentence(): ReaderTtsSentence | null {
    return this.cursor
      ? (this.chapters.get(this.cursor.chapterIndex)?.sentences[this.cursor.sentenceIndex] ?? null)
      : null;
  }
  get sentenceCfi(): string | null {
    return this.blocked || this.disposed ? null : (this.currentSentence()?.cfi ?? null);
  }
  private buildSnapshot(): TtsSnapshot {
    const list = this.engine.getTtsChapters();
    const chapter = this.cursor ? this.chapters.get(this.cursor.chapterIndex) : undefined;
    const sentence = this.currentSentence();
    const duration = this.cursor ? (this.durations.get(this.key(this.cursor)) ?? null) : null;
    let chapterElapsed: number | null = null,
      chapterDuration: number | null = null;
    if (chapter && this.cursor) {
      const values = chapter.sentences.map((_, sentenceIndex) =>
        this.durations.get(this.key({ chapterIndex: chapter.index, sentenceIndex })),
      );
      const before = values.slice(0, this.cursor.sentenceIndex);
      if (before.every((value) => value !== undefined))
        chapterElapsed = before.reduce((sum, value) => sum + value!, 0) + this.seconds;
      if (values.every((value) => value !== undefined))
        chapterDuration = values.reduce((sum, value) => sum + value!, 0);
    }
    const playable = list.filter((item) => !this.emptyChapters.has(item.index));
    const index = playable.findIndex((item) => item.index === this.cursor?.chapterIndex);
    const character = sentence
      ? sentence.start +
        (sentence.end - sentence.start) * (duration ? clamp(this.seconds / duration, 0, 1) : 0)
      : 0;
    return {
      state: this.state,
      chapters: list,
      chapterIndex: this.cursor?.chapterIndex ?? null,
      sentence,
      seconds: this.seconds,
      duration,
      progress: chapter?.textLength ? clamp(character / chapter.textLength, 0, 1) : 0,
      chapterElapsed,
      chapterDuration,
      voice: this.voice,
      rate: this.rate,
      timer: this.timer,
      timerRemaining:
        this.timer.kind === 'deadline' ? Math.max(0, this.timer.deadline - Date.now()) : null,
      previewVoice: this.previewVoice,
      message: this.message,
      storageWarning: this.storageWarning,
      readingPositionMismatch: this.readingCursor !== null,
      enabled: this.enabled,
      canPreviousChapter: index > 0,
      canNextChapter: index >= 0 && index < playable.length - 1,
    };
  }
  private publish() {
    this.snapshot = this.buildSnapshot();
    this.updateMediaSession();
    for (const listener of this.listeners) listener();
  }
  private valid(signal: AbortSignal) {
    return !this.disposed && !this.blocked && !signal.aborted && signal === this.abort.signal;
  }
  private canAct() {
    return !this.disposed && !this.blocked && !isAppUpdatePreparing();
  }
  private beginOperation(state: TtsState = 'buffering'): AbortSignal {
    this.abort.abort();
    this.abort = new AbortController();
    this.requests.clear();
    this.prefetchSignal = null;
    this.loadedKey = null;
    this.interrupted = false;
    this.pendingSeek = false;
    this.state = state;
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    if (this.unlockUrl) URL.revokeObjectURL(this.unlockUrl);
    this.unlockUrl = null;
    this.releasePreview();
    this.message = null;
    return this.abort.signal;
  }
  /** Called directly by a trusted click, before any fetch or IndexedDB work. */
  private unlock() {
    if (this.audio.src || this.unlockUrl) return;
    this.unlockUrl = URL.createObjectURL(silentAudio());
    this.audio.src = this.unlockUrl;
    void this.audio.play().catch(() => {});
  }
  play() {
    if (!this.canAct()) return;
    this.interrupted = false;
    this.recoveryAttempts = 0;
    if (
      !this.previewVoice &&
      this.wanted &&
      (this.state === 'loading' || (this.state === 'buffering' && this.loadedKey === null))
    )
      return;
    if (this.previewVoice) {
      this.releasePreview();
      this.beginOperation();
    }
    // Expiry must be evaluated before treating this explicit click as a new play request.
    this.expireTimer();
    this.wanted = true;
    this.message = null;
    if (!this.cursor) {
      const signal = this.beginOperation('loading');
      this.unlock();
      this.publish();
      void this.start(signal).catch((error) => this.fail(error, signal));
    } else if (this.loadedKey === this.key(this.cursor) && !this.audio.ended) {
      this.playLoaded(this.abort.signal);
    } else if (
      this.loadedKey === this.key(this.cursor) &&
      this.audio.ended &&
      this.state !== 'ended'
    ) {
      this.advance(this.abort.signal);
    } else {
      if (this.state === 'ended') this.seconds = 0;
      const signal = this.beginOperation();
      this.unlock();
      this.publish();
      void this.loadCurrent(signal).catch((error) => this.fail(error, signal));
    }
  }
  private async start(signal: AbortSignal) {
    if (!this.statusChecked) {
      const availability = await this.client.status(signal);
      if (!this.valid(signal)) return;
      this.enabled = availability.enabled;
      if (!availability.enabled) throw new Error('听书服务尚未启用。');
      if (!availability.ready) throw new Error('语音模型尚未就绪，请稍后重试。');
      this.statusChecked = true;
    }
    const list = this.engine.getTtsChapters();
    if (!list.length) throw new Error('这本书没有可朗读的正文。');
    const locator = this.engine.getCurrentLocator();
    const restored = this.restored;
    const target = restored?.chapterIndex ?? locator?.sectionIndex ?? list[0]?.index;
    if (target === undefined) throw new Error('这本书没有可朗读的正文。');
    const chapterIndex = list.some((chapter) => chapter.index === target) ? target : list[0]!.index;
    const chapter = await this.chapter(chapterIndex, signal);
    if (!this.valid(signal)) return;
    const cfi = restored?.cfi ?? locator?.cfi;
    const index = cfi ? this.engine.findTtsSentence(chapter, cfi) : 0;
    const cursor = chapter.sentences.length
      ? { chapterIndex, sentenceIndex: Math.max(0, index) }
      : await this.nonemptyChapter(chapterIndex, 1, signal);
    if (!this.valid(signal)) return;
    if (!cursor) throw new Error('这本书没有可朗读的正文。');
    this.cursor = cursor;
    this.readingCursor = null;
    if (restored && locator) {
      const readingChapterIndex =
        locator.sectionIndex !== null && list.some((item) => item.index === locator.sectionIndex)
          ? locator.sectionIndex
          : undefined;
      if (readingChapterIndex !== undefined) {
        const readingChapter = await this.chapter(readingChapterIndex, signal);
        if (!this.valid(signal)) return;
        const readingSentence = this.engine.findTtsSentence(readingChapter, locator.cfi);
        if (readingSentence >= 0) {
          const candidate = { chapterIndex: readingChapterIndex, sentenceIndex: readingSentence };
          if (
            candidate.chapterIndex !== cursor.chapterIndex ||
            candidate.sentenceIndex !== cursor.sentenceIndex
          )
            this.readingCursor = candidate;
        }
      }
    }
    this.seconds = restored && index >= 0 ? restored.seconds : 0;
    this.restored = null;
    await this.loadCurrent(signal);
  }
  startFromReadingPosition() {
    if (!this.canAct() || !this.readingCursor) return;
    const cursor = this.readingCursor;
    const signal = this.beginOperation();
    this.cursor = cursor;
    this.readingCursor = null;
    this.seconds = 0;
    this.wanted = true;
    this.unlock();
    this.save();
    this.publish();
    void this.loadCurrent(signal).catch((error) => this.fail(error, signal));
  }
  pause() {
    if (this.disposed) return;
    this.wanted = false;
    this.interrupted = false;
    this.pendingSeek = false;
    if (this.previewVoice) {
      this.beginOperation('paused');
    }
    this.captureTime();
    if (this.state !== 'idle' && this.state !== 'ended' && this.state !== 'error')
      this.state = 'paused';
    this.audio.pause();
    this.save();
    this.publish();
  }
  private resumeInterruptedPlayback() {
    if (
      !this.interrupted ||
      !this.wanted ||
      !this.canAct() ||
      (typeof document !== 'undefined' && document.visibilityState === 'hidden')
    )
      return;
    if (this.audio.ended) {
      this.interrupted = false;
      this.ended();
    } else if (this.audio.paused && this.cursor && this.loadedKey === this.key(this.cursor)) {
      const clip = this.clips.get(this.loadedKey);
      if (!clip) return;
      // WebKit can resolve play() and advance currentTime after wake while its
      // audio output remains silent. Re-loading the foreground media source
      // rebuilds the decoder/output path and seeks back to the captured time.
      this.interrupted = false;
      this.recoveryAttempts++;
      this.loadClip(this.cursor, clip, this.abort.signal, false);
    }
  }
  private captureTime() {
    if (
      !this.pendingSeek &&
      this.cursor &&
      this.loadedKey === this.key(this.cursor) &&
      !this.previewVoice &&
      Number.isFinite(this.audio.currentTime)
    )
      this.seconds = this.audio.currentTime;
  }
  private async chapter(index: number, signal: AbortSignal): Promise<ReaderTtsChapter> {
    signal.throwIfAborted();
    const cached = this.chapters.get(index);
    if (cached) return cached;
    const chapter = await this.engine.readTtsChapter(index, signal);
    signal.throwIfAborted();
    this.chapters.set(index, chapter);
    if (!chapter.sentences.length) this.emptyChapters.add(index);
    // Text/CFIs are cheap, but retaining every chapter document for a large book is not needed.
    if (this.chapters.size > 4) {
      for (const key of this.chapters.keys()) {
        if (key !== index && key !== this.cursor?.chapterIndex) {
          this.chapters.delete(key);
          break;
        }
      }
    }
    return chapter;
  }
  private async nonemptyChapter(
    index: number,
    direction: 1 | -1,
    signal: AbortSignal,
  ): Promise<Cursor | null> {
    const list = this.engine.getTtsChapters();
    const offset = list.findIndex((chapter) => chapter.index === index);
    for (let i = offset + direction; i >= 0 && i < list.length; i += direction) {
      const chapter = await this.chapter(list[i]!.index, signal);
      if (chapter.sentences.length)
        return {
          chapterIndex: chapter.index,
          sentenceIndex: direction === 1 ? 0 : chapter.sentences.length - 1,
        };
    }
    return null;
  }
  private async adjacent(
    cursor: Cursor,
    direction: 1 | -1,
    signal: AbortSignal,
  ): Promise<Cursor | null> {
    const chapter = await this.chapter(cursor.chapterIndex, signal);
    const sentenceIndex = cursor.sentenceIndex + direction;
    return sentenceIndex >= 0 && sentenceIndex < chapter.sentences.length
      ? { chapterIndex: cursor.chapterIndex, sentenceIndex }
      : this.nonemptyChapter(cursor.chapterIndex, direction, signal);
  }
  private async clip(cursor: Cursor, signal: AbortSignal): Promise<Clip> {
    signal.throwIfAborted();
    const key = this.key(cursor),
      cached = this.clips.get(key);
    if (cached) return cached;
    const pending = this.requests.get(key);
    if (pending) return pending;
    const voice = this.voice;
    const request = (async () => {
      const chapter = await this.chapter(cursor.chapterIndex, signal);
      const sentence = chapter.sentences[cursor.sentenceIndex];
      if (!sentence) throw new Error('没有找到可朗读的句子。');
      const audio = await this.client.speech(sentence.text, voice, signal);
      signal.throwIfAborted();
      if (!this.valid(signal)) throw new DOMException('听书操作已取消', 'AbortError');
      if (!Number.isFinite(audio.duration) || audio.duration <= 0 || audio.duration > 300)
        throw new Error('听书音频时长无效，请重试。');
      const clip = { ...audio, url: URL.createObjectURL(audio.blob) };
      this.clips.set(key, clip);
      this.durations.set(key, audio.duration);
      this.prune(key);
      this.publish();
      return clip;
    })();
    this.requests.set(key, request);
    try {
      return await request;
    } finally {
      if (this.requests.get(key) === request) this.requests.delete(key);
    }
  }
  private prune(retainKey?: string) {
    const currentKey = this.cursor ? this.key(this.cursor) : null;
    const list = this.engine.getTtsChapters();
    const order = new Map(list.map((chapter, index) => [chapter.index, index]));
    const rank = (key: string) => {
      const [, chapter, sentence] = key.split(':');
      return (order.get(Number(chapter)) ?? 0) * 1_000_000 + Number(sentence);
    };
    const currentRank = currentKey ? rank(currentKey) : 0;
    // Keep future audio. Backward seeks can reuse duration metadata and the server cache.
    for (const [key, clip] of this.clips) {
      if (key !== currentKey && key !== retainKey && rank(key) < currentRank) {
        URL.revokeObjectURL(clip.url);
        this.clips.delete(key);
      }
    }
    while (this.clips.size > 12) {
      const key = [...this.clips.keys()]
        .filter((key) => key !== currentKey && key !== retainKey)
        .sort((a, b) => rank(b) - rank(a))[0];
      if (!key) break;
      URL.revokeObjectURL(this.clips.get(key)!.url);
      this.clips.delete(key);
    }
  }
  private async loadCurrent(signal: AbortSignal) {
    if (!this.cursor) return;
    const cursor = this.cursor;
    const clip = await this.clip(cursor, signal);
    if (!this.valid(signal) || this.cursor !== cursor) return;
    this.seconds = clamp(this.seconds, 0, clip.duration);
    this.loadClip(cursor, clip, signal);
    this.prefetch(signal);
  }
  private loadClip(cursor: Cursor, clip: Clip, signal: AbortSignal, navigate = true) {
    if (!this.valid(signal)) return;
    this.loadedKey = this.key(cursor);
    ++this.loadedSerial;
    const seconds = this.seconds;
    this.pendingSeek = seconds > 0;
    this.audio.src = clip.url;
    this.audio.playbackRate = this.rate;
    this.audio.defaultPlaybackRate = this.rate;
    this.audio.preservesPitch = true;
    this.audio.load();
    // Safari may defer seeking until metadata is available. Guard both the URL and session.
    const seek = () => {
      if (
        this.valid(signal) &&
        this.loadedKey === this.key(cursor) &&
        this.audio.src === clip.url
      ) {
        this.audio.currentTime = clamp(seconds, 0, clip.duration);
        this.pendingSeek = false;
      }
    };
    try {
      seek();
    } catch {
      /* loadedmetadata will retry on older media implementations. */
    }
    this.audio.addEventListener('loadedmetadata', seek, { once: true, signal });
    const sentenceCfi = this.currentSentence()?.cfi ?? null;
    this.engine.setTtsHighlight(sentenceCfi);
    if (navigate && sentenceCfi) {
      const serial = this.loadedSerial;
      void this.engine
        .goToCfi(sentenceCfi, { source: 'tts' })
        .then(() => {
          if (this.valid(signal) && serial === this.loadedSerial)
            this.engine.setTtsHighlight(sentenceCfi);
        })
        .catch(() => {
          // Visual following must not interrupt audio or listening-position saves.
        });
    }
    if (this.unlockUrl) {
      URL.revokeObjectURL(this.unlockUrl);
      this.unlockUrl = null;
    }
    if (this.wanted && !this.expireTimer()) this.playLoaded(signal);
    else {
      this.state = 'paused';
      this.publish();
    }
  }
  private playLoaded(signal: AbortSignal) {
    if (!this.valid(signal) || !this.wanted || this.expireTimer()) return;
    const serial = this.loadedSerial;
    this.state = 'buffering';
    this.publish();
    void this.audio
      .play()
      .then(() => {
        if (!this.valid(signal) || serial !== this.loadedSerial || !this.wanted) return;
        if (this.expireTimer()) return;
        this.interrupted = false;
        this.state = 'playing';
        this.message = null;
        this.publish();
      })
      .catch((error: unknown) => {
        if (!this.valid(signal) || serial !== this.loadedSerial) return;
        if (error instanceof Error && error.name === 'NotAllowedError') {
          this.wanted = false;
          this.interrupted = false;
          this.state = 'paused';
          this.message = '语音已准备好，请点播放开始。';
          this.publish();
        } else if (!(error instanceof Error && error.name === 'AbortError'))
          this.fail(error, signal);
      });
  }
  private prefetch(signal: AbortSignal) {
    if (!this.cursor || this.prefetchSignal === signal || !this.valid(signal)) return;
    this.prefetchSignal = signal;
    void (async () => {
      let cursor = this.cursor!;
      while (this.valid(signal)) {
        const seconds = [...this.clips.values()].reduce((sum, clip) => sum + clip.duration, 0);
        if (this.clips.size >= 12 || seconds >= 60) break;
        const next = await this.adjacent(cursor, 1, signal);
        if (!next || !this.valid(signal)) break;
        if (this.timer.kind === 'chapter' && next.chapterIndex !== this.timer.chapterIndex) break;
        await this.clip(next, signal);
        cursor = next;
      }
    })()
      .catch((error) => {
        // A failed speculative request must not interrupt audio already buffered on this device.
        if (this.valid(signal) && this.isIdentityError(error)) this.invalidate(error.message);
      })
      .finally(() => {
        if (this.prefetchSignal === signal) this.prefetchSignal = null;
      });
  }
  private ended() {
    if (this.disposed || !this.audio.ended) return;
    if (this.previewVoice) {
      // The activation silence can finish while preview speech is still being generated.
      if (this.previewUrl && this.audio.src === this.previewUrl) this.stopPreview();
      return;
    }
    if (!this.loadedKey || this.handledEnd === this.loadedSerial || !this.wanted) return;
    this.handledEnd = this.loadedSerial;
    this.captureTime();
    if (this.expireTimer()) return;
    const chapter = this.cursor ? this.chapters.get(this.cursor.chapterIndex) : null;
    if (
      this.timer.kind === 'chapter' &&
      this.cursor?.chapterIndex === this.timer.chapterIndex &&
      this.cursor.sentenceIndex === (chapter?.sentences.length ?? 0) - 1
    ) {
      this.timer = { kind: 'off' };
      this.pause();
      this.message = '本章已播完。';
      this.publish();
      return;
    }
    this.advance(this.abort.signal);
  }
  private advance(signal: AbortSignal) {
    if (!this.cursor || !this.valid(signal)) return;
    const origin = this.cursor;
    // Play an already buffered sentence synchronously inside ended when possible.
    const chapter = this.chapters.get(origin.chapterIndex);
    const sameChapter =
      chapter && origin.sentenceIndex + 1 < chapter.sentences.length
        ? { chapterIndex: origin.chapterIndex, sentenceIndex: origin.sentenceIndex + 1 }
        : null;
    const cached = sameChapter ? this.clips.get(this.key(sameChapter)) : null;
    if (sameChapter && cached) {
      this.cursor = sameChapter;
      this.seconds = 0;
      this.loadClip(sameChapter, cached, signal);
      this.prune();
      this.save();
      this.prefetch(signal);
      return;
    }
    this.state = 'buffering';
    this.publish();
    void (async () => {
      const next = await this.adjacent(origin, 1, signal);
      if (!this.valid(signal) || this.cursor !== origin) return;
      if (!next) {
        this.state = 'ended';
        this.wanted = false;
        this.timer = { kind: 'off' };
        this.save();
        this.publish();
        return;
      }
      this.cursor = next;
      this.seconds = 0;
      this.prune();
      await this.loadCurrent(signal);
      this.save();
    })().catch((error) => this.fail(error, signal));
  }
  seekChapter(index: number, direction: 1 | -1 = 1) {
    if (!this.canAct() || !this.engine.getTtsChapters().some((chapter) => chapter.index === index))
      return;
    const signal = this.beginOperation();
    if (this.wanted) this.unlock();
    this.publish();
    void (async () => {
      const chapter = await this.chapter(index, signal);
      const found = chapter.sentences.length
        ? { chapterIndex: index, sentenceIndex: 0 }
        : await this.nonemptyChapter(index, direction, signal);
      const cursor = found ? { ...found, sentenceIndex: 0 } : null;
      if (!this.valid(signal)) return;
      if (!cursor) throw new Error('这一章没有可朗读的正文。');
      this.cursor = cursor;
      this.seconds = 0;
      if (this.timer.kind === 'chapter')
        this.timer = { kind: 'chapter', chapterIndex: cursor.chapterIndex };
      this.prune();
      await this.loadCurrent(signal);
      this.save();
    })().catch((error) => this.fail(error, signal));
  }
  changeChapter(direction: 1 | -1) {
    const list = this.engine
      .getTtsChapters()
      .filter((chapter) => !this.emptyChapters.has(chapter.index));
    const index = list.findIndex((chapter) => chapter.index === this.cursor?.chapterIndex);
    const next = list[index + direction];
    if (index >= 0 && next) this.seekChapter(next.index, direction);
  }
  seekProgress(progress: number) {
    if (!this.canAct() || !this.cursor || !Number.isFinite(progress)) return;
    const index = this.cursor.chapterIndex;
    const signal = this.beginOperation();
    if (this.wanted) this.unlock();
    this.publish();
    void (async () => {
      const chapter = await this.chapter(index, signal);
      if (!this.valid(signal) || !chapter.sentences.length) return;
      const target = clamp(progress, 0, 1) * chapter.textLength;
      const found = chapter.sentences.findIndex((sentence) => sentence.end > target);
      this.cursor = {
        chapterIndex: index,
        sentenceIndex: found < 0 ? chapter.sentences.length - 1 : found,
      };
      this.seconds = 0;
      this.prune();
      await this.loadCurrent(signal);
      this.save();
    })().catch((error) => this.fail(error, signal));
  }
  skip(delta: number) {
    if (!this.canAct() || !this.cursor || !Number.isFinite(delta) || delta === 0) return;
    this.captureTime();
    const origin = this.cursor;
    let remaining = this.seconds + clamp(delta, -300, 300);
    const signal = this.beginOperation();
    if (this.wanted) this.unlock();
    this.publish();
    void (async () => {
      let cursor = origin;
      for (;;) {
        signal.throwIfAborted();
        const key = this.key(cursor);
        const duration = this.durations.get(key) ?? (await this.clip(cursor, signal)).duration;
        if (remaining >= 0 && remaining < duration) break;
        const direction = remaining < 0 ? -1 : 1;
        const next = await this.adjacent(cursor, direction, signal);
        if (!next) {
          remaining = direction < 0 ? 0 : duration;
          break;
        }
        if (direction === 1) remaining -= duration;
        else
          remaining +=
            this.durations.get(this.key(next)) ?? (await this.clip(next, signal)).duration;
        cursor = next;
      }
      if (!this.valid(signal)) return;
      this.cursor = cursor;
      this.seconds = remaining;
      if (this.timer.kind === 'chapter')
        this.timer = { kind: 'chapter', chapterIndex: cursor.chapterIndex };
      this.prune();
      await this.loadCurrent(signal);
      this.save();
    })().catch((error) => this.fail(error, signal));
  }
  setVoice(voice: TtsVoice) {
    if (!this.canAct() || !TTS_VOICES.some((item) => item.id === voice)) return;
    if (this.voice === voice) {
      if (this.previewVoice) this.stopPreview();
      return;
    }
    const wanted = this.previewVoice ? this.previewResume : this.wanted;
    this.voice = voice;
    this.seconds = 0;
    const signal = this.beginOperation(this.cursor ? 'buffering' : 'idle');
    this.wanted = wanted;
    this.clearClips();
    this.durations.clear();
    this.publish();
    this.save();
    if (this.cursor) {
      if (this.wanted) this.unlock();
      void this.loadCurrent(signal).catch((error) => this.fail(error, signal));
    }
  }
  setRate(rate: TtsRate) {
    if (!this.canAct() || !TTS_RATES.some((value) => value === rate)) return;
    this.rate = rate;
    this.audio.playbackRate = rate;
    this.audio.defaultPlaybackRate = rate;
    this.audio.preservesPitch = true;
    this.save();
    this.publish();
  }
  setSleep(minutes: 0 | 15 | 30 | 45 | 60 | 'chapter') {
    if (!this.canAct()) return;
    if (minutes === 'chapter') {
      if (!this.cursor) return;
      this.timer = { kind: 'chapter', chapterIndex: this.cursor.chapterIndex };
    } else
      this.timer = minutes
        ? { kind: 'deadline', deadline: Date.now() + minutes * 60_000 }
        : { kind: 'off' };
    this.publish();
  }
  private expireTimer() {
    if (this.timer.kind !== 'deadline' || Date.now() < this.timer.deadline) return false;
    this.timer = { kind: 'off' };
    this.pause();
    this.message = '定时已结束。';
    this.publish();
    return true;
  }
  preview(voice: TtsVoice) {
    if (!this.canAct() || !TTS_VOICES.some((item) => item.id === voice)) return;
    const resume = this.previewVoice ? this.previewResume : this.wanted;
    this.captureTime();
    this.save();
    this.wanted = false;
    const signal = this.beginOperation('paused');
    this.previewResume = resume;
    this.previewVoice = voice;
    this.unlock();
    this.publish();
    void this.client
      .speech(
        TTS_VOICES.find((item) => item.id === voice)?.language === 'en'
          ? "Hello, let's open the book and listen to the story."
          : '你好，让我们一起翻开书页，听听文字里的故事。',
        voice,
        signal,
      )
      .then((clip) => {
        if (!this.valid(signal)) return;
        if (this.unlockUrl) {
          URL.revokeObjectURL(this.unlockUrl);
          this.unlockUrl = null;
        }
        this.previewUrl = URL.createObjectURL(clip.blob);
        this.audio.src = this.previewUrl;
        this.audio.playbackRate = 1;
        return this.audio.play();
      })
      .catch((error) => {
        if (this.valid(signal)) {
          this.releasePreview();
          this.fail(error, signal);
        }
      });
  }
  stopPreview(resume = true) {
    if (!this.previewVoice) return;
    const wanted = resume && this.previewResume;
    const signal = this.beginOperation('paused');
    this.wanted = wanted;
    if (wanted && this.cursor) this.unlock();
    this.publish();
    if (this.cursor) void this.loadCurrent(signal).catch((error) => this.fail(error, signal));
  }
  private releasePreview() {
    if (this.previewUrl) URL.revokeObjectURL(this.previewUrl);
    this.previewUrl = null;
    this.previewVoice = null;
    this.previewResume = false;
  }
  private tick() {
    if (this.disposed || this.expireTimer()) return;
    this.captureTime();
    if (this.wanted && Date.now() - this.savedAt >= 5000) this.save();
    if (this.cursor || this.timer.kind !== 'off') this.publish();
  }
  save() {
    const sentence = this.currentSentence();
    if (!this.cursor || !sentence) return;
    this.savedAt = Date.now();
    this.storageWarning = !this.positions.save({
      version: 3,
      chapterIndex: this.cursor.chapterIndex,
      cfi: sentence.startCfi,
      seconds: this.seconds,
      voice: this.voice,
      rate: this.rate,
      updatedAt: this.savedAt,
    });
    setPendingWork(this.saveKey, this.storageWarning);
  }
  retrySave() {
    this.save();
    this.publish();
  }
  private isIdentityError(error: unknown): error is ApiError {
    return (
      error instanceof ApiError &&
      [
        'AUTH_REQUIRED',
        'SYNC_EPOCH_MISMATCH',
        'BOOK_IDENTITY_MISMATCH',
        'BOOK_NOT_FOUND',
        'BOOK_DELETED',
      ].includes(error.code)
    );
  }
  private fail(error: unknown, signal: AbortSignal) {
    if (!this.valid(signal)) return;
    if (this.isIdentityError(error)) {
      this.invalidate(error.message);
      return;
    }
    this.wanted = false;
    this.interrupted = false;
    this.state = 'error';
    this.audio.pause();
    this.message = error instanceof Error ? error.message : '听书暂不可用，请重试。';
    this.save();
    this.publish();
  }
  invalidate(message = '书库或登录状态已变化，请重新打开这本书。') {
    if (this.disposed) return;
    this.pause();
    this.beginOperation('error');
    this.blocked = true;
    this.enabled = false;
    this.message = message;
    this.clearClips();
    this.engine.setTtsHighlight(null);
    this.publish();
  }
  setArtwork(url: string) {
    this.metadata = { ...this.metadata, artwork: url };
    this.updateMediaSession();
  }
  private mediaSession() {
    return typeof navigator !== 'undefined' ? navigator.mediaSession : undefined;
  }
  private installMediaSession() {
    const session = this.mediaSession();
    if (!session) return;
    const handlers: Partial<Record<MediaSessionAction, MediaSessionActionHandler>> = {
      play: () => this.play(),
      pause: () => this.pause(),
      stop: () => this.pause(),
      previoustrack: () => this.changeChapter(-1),
      nexttrack: () => this.changeChapter(1),
      seekbackward: (details) => this.skip(-(details.seekOffset ?? 15)),
      seekforward: (details) => this.skip(details.seekOffset ?? 15),
      seekto: (details) => {
        if (details.seekTime === undefined) return;
        const elapsed = this.snapshot.chapterDuration ? this.snapshot.chapterElapsed : this.seconds;
        if (elapsed !== null) this.skip(details.seekTime - elapsed);
      },
    };
    for (const [action, handler] of Object.entries(handlers)) {
      try {
        session.setActionHandler(action as MediaSessionAction, handler);
        this.cleanups.push(() => {
          try {
            session.setActionHandler(action as MediaSessionAction, null);
          } catch {
            /* Support can change when the system media session is released. */
          }
        });
      } catch {
        /* Media Session actions differ between Safari and desktop browsers. */
      }
    }
  }
  private updateMediaSession() {
    if (this.disposed) return;
    const session = this.mediaSession();
    if (!session) return;
    try {
      const chapter = this.snapshot.chapters.find(
        (item) => item.index === this.cursor?.chapterIndex,
      );
      if (typeof MediaMetadata !== 'undefined') {
        const title = chapter?.title ?? this.metadata.title;
        const artist = this.metadata.author ?? '';
        const album = this.metadata.title;
        const artwork = this.metadata.artwork ?? '';
        const key = `${title}\u0000${artist}\u0000${album}\u0000${artwork}`;
        if (!session.metadata || this.mediaMetadataKey !== key) {
          this.mediaMetadataKey = key;
          session.metadata = new MediaMetadata({
            title,
            artist,
            album,
            artwork: artwork ? [{ src: artwork }] : [],
          });
        }
      }
      session.playbackState = this.state === 'playing' ? 'playing' : 'paused';
      const duration = this.snapshot.chapterDuration ?? this.snapshot.duration;
      const position = this.snapshot.chapterDuration ? this.snapshot.chapterElapsed : this.seconds;
      if (duration && position !== null)
        session.setPositionState?.({
          duration,
          position: clamp(position, 0, duration),
          playbackRate: this.rate,
        });
      else session.setPositionState?.();
    } catch {
      /* Unsupported metadata/position APIs must not prevent playback. */
    }
  }
  private clearClips() {
    for (const clip of this.clips.values()) URL.revokeObjectURL(clip.url);
    this.clips.clear();
  }
  destroy() {
    if (this.disposed) return;
    this.pause();
    this.disposed = true;
    setPendingWork(this.saveKey, false);
    this.abort.abort();
    this.cleanups.splice(0).forEach((cleanup) => cleanup());
    this.audio.removeAttribute('src');
    this.audio.load();
    this.audio.remove();
    this.clearClips();
    this.releasePreview();
    if (this.unlockUrl) URL.revokeObjectURL(this.unlockUrl);
    this.engine.setTtsHighlight(null);
    this.chapters.clear();
    this.emptyChapters.clear();
    this.durations.clear();
    this.requests.clear();
    this.prefetchSignal = null;
    const session = this.mediaSession();
    if (session) {
      try {
        session.metadata = null;
        session.playbackState = 'none';
        session.setPositionState?.();
      } catch {
        /* An optional media API must not interrupt reader teardown. */
      }
    }
    this.state = 'idle';
    this.cursor = null;
    this.readingCursor = null;
    this.publish();
    this.listeners.clear();
  }
}
