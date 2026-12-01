import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../apps/web/src/api/client';
import { canApplyUpdate, setAppUpdatePreparing } from '../../apps/web/src/pwa/pendingWork';
import type { ReaderEngine } from '../../apps/web/src/reader/engine/ReaderEngine';
import type {
  ReaderLocator,
  ReaderNavigationIntent,
  ReaderTtsChapter,
} from '../../apps/web/src/reader/engine/types';
import { HttpTtsClient, wavDuration, type TtsClient } from '../../apps/web/src/reader/tts/client';
import { ListeningPositionStore } from '../../apps/web/src/reader/tts/position';
import { TtsController } from '../../apps/web/src/reader/tts/TtsController';
import {
  TTS_VOICES,
  type ListeningPosition,
  type TtsAudio,
} from '../../apps/web/src/reader/tts/types';

// These tests exercise media state transitions with controlled events. Real browser/background
// playback and online synthesis are verified separately; this fake never claims those guarantees.
const identity = { syncEpoch: 'history-a', bookId: 'book-a', bookSha256: 'a'.repeat(64) };
const controllers: TtsController[] = [];
const blobDurations = new WeakMap<Blob, number>();
let urls: Map<string, number>;
let revoked: Set<string>;
let actions: Map<MediaSessionAction, MediaSessionActionHandler | null>;
let documentEvents: EventTarget;
let windowEvents: EventTarget;
let visibilityState: DocumentVisibilityState;
let media: {
  playbackState: MediaSessionPlaybackState;
  metadata: MediaMetadata | null;
  setActionHandler: ReturnType<typeof vi.fn>;
  setPositionState: ReturnType<typeof vi.fn>;
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function pcm(duration: number): ArrayBuffer {
  const samples = Math.round(duration * 24_000);
  const bytes = new ArrayBuffer(44 + samples * 2);
  const view = new DataView(bytes);
  const tag = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index++)
      view.setUint8(offset + index, value.charCodeAt(index));
  };
  tag(0, 'RIFF');
  view.setUint32(4, bytes.byteLength - 8, true);
  tag(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 24_000, true);
  view.setUint32(28, 48_000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, 'data');
  view.setUint32(40, samples * 2, true);
  if (samples > 0) view.setInt16(44, 1_000, true);
  return bytes;
}

function clip(duration = 10): TtsAudio {
  const bytes = pcm(duration);
  const blob = new Blob([bytes], { type: 'audio/wav' });
  const measured = wavDuration(bytes);
  blobDurations.set(blob, measured);
  return { blob, duration: measured };
}

class FakeAudio extends EventTarget {
  src = '';
  currentTime = 0;
  duration = 0;
  paused = true;
  ended = false;
  error: MediaError | null = null;
  playbackRate = 1;
  defaultPlaybackRate = 1;
  preservesPitch = true;
  removed = false;
  play = vi.fn(async () => {
    if (revoked.has(this.src)) throw new Error('The audio source was revoked before playback');
    this.paused = false;
    this.ended = false;
    this.dispatchEvent(new Event('playing'));
  });
  pause = vi.fn(() => {
    if (this.paused) return;
    this.paused = true;
    this.dispatchEvent(new Event('pause'));
  });
  load = vi.fn(() => {
    this.currentTime = 0;
    this.ended = false;
    this.paused = true;
    this.duration = urls.get(this.src) ?? 0.1;
    void Promise.resolve().then(() => this.dispatchEvent(new Event('loadedmetadata')));
  });
  removeAttribute(name: string) {
    if (name === 'src') this.src = '';
  }
  remove() {
    this.removed = true;
  }
  finish(duplicate = false) {
    this.currentTime = this.duration;
    this.paused = true;
    this.ended = true;
    this.dispatchEvent(new Event('ended'));
    if (duplicate) this.dispatchEvent(new Event('ended'));
  }
  progress(seconds: number) {
    this.currentTime = seconds;
    this.dispatchEvent(new Event('timeupdate'));
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  setAppUpdatePreparing(false);
  urls = new Map();
  revoked = new Set();
  actions = new Map();
  documentEvents = new EventTarget();
  windowEvents = new EventTarget();
  visibilityState = 'visible';
  Object.defineProperty(documentEvents, 'visibilityState', {
    configurable: true,
    get: () => visibilityState,
  });
  vi.stubGlobal('document', documentEvents);
  vi.stubGlobal('window', windowEvents);
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
    const url = `blob:tts-test/${urls.size + 1}`;
    urls.set(url, (blob instanceof Blob ? blobDurations.get(blob) : undefined) ?? 0.1);
    return url;
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => {
    revoked.add(url);
  });
  media = {
    playbackState: 'none',
    metadata: null,
    setActionHandler: vi.fn(
      (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
        actions.set(action, handler);
      },
    ),
    setPositionState: vi.fn(),
  };
  vi.stubGlobal('navigator', { mediaSession: media });
  vi.stubGlobal(
    'MediaMetadata',
    class {
      constructor(values: MediaMetadataInit) {
        Object.assign(this, values);
      }
    },
  );
});

afterEach(() => {
  for (const controller of controllers.splice(0)) controller.destroy();
  setAppUpdatePreparing(false);
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const settle = () => vi.advanceTimersByTimeAsync(0);
type ChapterFixture = { index: number; durations: number[] };

function harness(
  specs: ChapterFixture[] = [{ index: 0, durations: [10, 10, 10] }],
  options: {
    sectionIndex?: number;
    sentenceIndex?: number;
    restored?: ListeningPosition;
    speech?: TtsClient['speech'];
  } = {},
) {
  const durations = new Map<string, number>();
  const chapters = specs.map(({ index, durations: lengths }): ReaderTtsChapter => {
    let offset = 0;
    return {
      index,
      href: `chapter-${index}.xhtml`,
      title: `第 ${index + 1} 章`,
      sentences: lengths.map((duration, sentenceIndex) => {
        const text = `第${index + 1}章第${sentenceIndex + 1}句正文。`;
        const cfi = `epubcfi(/6/${(index + 1) * 2}!/4/${(sentenceIndex + 1) * 2})`;
        const start = offset;
        offset += text.length;
        durations.set(text, duration);
        return { index: sentenceIndex, text, start, end: offset, cfi, startCfi: cfi, endCfi: cfi };
      }),
      get textLength() {
        return offset;
      },
    };
  });
  const first = chapters.find(({ index }) => index === options.sectionIndex) ?? chapters[0];
  const locator: ReaderLocator = {
    cfi:
      first?.sentences[options.sentenceIndex ?? 0]?.startCfi ??
      first?.sentences[0]?.startCfi ??
      'epubcfi(/6/2!/4/2)',
    chapterHref: first?.href ?? null,
    sectionIndex: options.sectionIndex ?? first?.index ?? 0,
    progress: 0,
  };
  const engine = {
    getTtsChapters: vi.fn(() => chapters.map(({ index, href, title }) => ({ index, href, title }))),
    getCurrentLocator: vi.fn(() => locator),
    readTtsChapter: vi.fn(async (index: number, signal?: AbortSignal) => {
      signal?.throwIfAborted();
      const chapter = chapters.find((value) => value.index === index);
      if (!chapter) throw new Error('Missing chapter fixture');
      return chapter;
    }),
    findTtsSentence: vi.fn((chapter: ReaderTtsChapter, cfi: string) =>
      chapter.sentences.findIndex((sentence) => sentence.startCfi === cfi),
    ),
    setTtsHighlight: vi.fn(),
    goToCfi: vi.fn(async (_cfi: string, _intent: ReaderNavigationIntent) => {}),
    goTo: vi.fn(async () => {}),
  };
  const speech = vi.fn<TtsClient['speech']>(
    options.speech ?? (async (text) => clip(durations.get(text) ?? 3)),
  );
  const status = vi.fn<TtsClient['status']>(async () => ({
    enabled: true,
    ready: true,
    voices: [...TTS_VOICES],
  }));
  const values = new Map<string, string>();
  const storage = {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      values.set(key, value);
    }),
  };
  const positions = new ListeningPositionStore(identity, storage);
  if (options.restored) positions.save(options.restored);
  const audio = new FakeAudio();
  const controller = new TtsController(
    engine as unknown as ReaderEngine,
    { speech, status },
    positions,
    { title: '听书测试书', author: '测试作者', artwork: 'https://reader.test/cover' },
    audio as unknown as HTMLAudioElement,
  );
  controllers.push(controller);
  return { controller, audio, speech, status, positions, storage, chapters, engine };
}

describe('TTS playback regressions', () => {
  it('finds the preceding nonempty chapter when navigating backward across an empty chapter', async () => {
    const { controller } = harness(
      [
        { index: 0, durations: [10] },
        { index: 2, durations: [] },
        { index: 4, durations: [10] },
      ],
      { sectionIndex: 4 },
    );
    controller.play();
    await settle();
    expect(controller.getSnapshot().chapterIndex).toBe(4);
    controller.changeChapter(-1);
    await settle();
    expect(controller.getSnapshot().chapterIndex).toBe(0);
  });

  it('replays the final sentence from its start after reaching the end of the book', async () => {
    const { controller, audio } = harness([{ index: 0, durations: [10] }]);
    controller.play();
    await settle();
    audio.finish();
    await settle();
    expect(controller.getSnapshot().state).toBe('ended');
    controller.play();
    await settle();
    expect(controller.getSnapshot()).toMatchObject({ state: 'playing', seconds: 0 });
    expect(audio.currentTime).toBe(0);
  });

  it('reports no audible content when an EPUB has no eligible chapters but has a reading locator', async () => {
    const { controller, speech } = harness([]);
    controller.play();
    await settle();
    expect(controller.getSnapshot()).toMatchObject({
      state: 'error',
      message: '这本书没有可朗读的正文。',
    });
    expect(speech).not.toHaveBeenCalled();
  });

  it('clears browser audio, media metadata, and playback state when destroyed', async () => {
    const { controller, audio } = harness();
    controller.play();
    await settle();
    expect(media.playbackState).toBe('playing');
    controller.destroy();
    expect(media.playbackState).toBe('none');
    expect(media.metadata).toBeNull();
    expect([...actions.values()].every((handler) => handler === null)).toBe(true);
    expect(audio.removed).toBe(true);
  });

  it('does not regenerate the backward target after measuring its previously unknown duration', async () => {
    const { controller, audio, speech, chapters } = harness(
      [
        { index: 0, durations: [20] },
        { index: 1, durations: [10] },
      ],
      { sectionIndex: 1 },
    );
    controller.play();
    await settle();
    audio.progress(5);
    controller.skip(-15);
    await settle();
    expect(controller.getSnapshot()).toMatchObject({
      chapterIndex: 0,
      seconds: 10,
      state: 'playing',
    });
    expect(
      speech.mock.calls.filter(([text]) => text === chapters[0]!.sentences[0]!.text),
    ).toHaveLength(1);
  });

  it('invalidates cached playback when speculative synthesis learns that the book was deleted', async () => {
    const result = deferred<TtsAudio>();
    const { controller, speech } = harness();
    speech.mockResolvedValueOnce(clip(10)).mockImplementationOnce(() => result.promise);
    controller.play();
    await settle();
    expect(controller.getSnapshot().state).toBe('playing');
    result.reject(
      new ApiError('这本书已从书架删除', 'BOOK_DELETED', 410, null, identity.syncEpoch),
    );
    await settle();
    expect(controller.getSnapshot()).toMatchObject({ state: 'error', enabled: false });
    const requests = speech.mock.calls.length;
    controller.play();
    await settle();
    expect(speech).toHaveBeenCalledTimes(requests);
  });
});

describe('TTS playback sessions and buffering', () => {
  it('keeps a pending sentence paused when synthesis finishes after the user pauses', async () => {
    const result = deferred<TtsAudio>();
    const { controller, audio, speech } = harness([{ index: 0, durations: [10] }]);
    speech.mockImplementationOnce(() => result.promise);
    controller.play();
    await settle();
    expect(speech).toHaveBeenCalledTimes(1);
    controller.pause();
    const plays = audio.play.mock.calls.length;
    result.resolve(clip(10));
    await settle();
    expect(controller.getSnapshot()).toMatchObject({ state: 'paused', duration: 10 });
    expect(audio.play).toHaveBeenCalledTimes(plays);
    expect(audio.paused).toBe(true);
    controller.play();
    await settle();
    expect(controller.getSnapshot().state).toBe('playing');
    expect(speech).toHaveBeenCalledTimes(1);
  });

  it('does not turn a late play promise into a resumed session after pause', async () => {
    const result = deferred<void>();
    const { controller, audio } = harness([{ index: 0, durations: [10] }]);
    audio.play.mockResolvedValueOnce().mockImplementationOnce(() => result.promise);
    controller.play();
    await settle();
    expect(controller.getSnapshot().state).toBe('buffering');
    controller.pause();
    result.resolve();
    await settle();
    expect(controller.getSnapshot().state).toBe('paused');
  });

  it.each(['chapter', 'voice', 'destroy'] as const)(
    'ignores a late synthesis response from the generation cancelled by %s',
    async (action) => {
      const result = deferred<TtsAudio>();
      const { controller, audio, speech } = harness([
        { index: 0, durations: [10] },
        { index: 1, durations: [12] },
      ]);
      speech.mockImplementationOnce(() => result.promise);
      controller.play();
      await settle();
      const staleSignal = speech.mock.calls[0]![2];
      if (action === 'chapter') controller.seekChapter(1);
      else if (action === 'voice') controller.setVoice('白桦');
      else controller.destroy();
      await settle();
      expect(staleSignal.aborted).toBe(true);
      const snapshot = controller.getSnapshot();
      const source = audio.src;
      const plays = audio.play.mock.calls.length;
      result.resolve(clip(10));
      await settle();
      expect(controller.getSnapshot()).toEqual(snapshot);
      expect(audio.src).toBe(source);
      expect(audio.play).toHaveBeenCalledTimes(plays);
      if (action === 'chapter') expect(snapshot.chapterIndex).toBe(1);
      else if (action === 'voice') expect(snapshot.voice).toBe('白桦');
      else expect(snapshot.state).toBe('idle');
    },
  );

  it('advances each completed clip once even when ended is delivered twice', async () => {
    const { controller, audio, speech, engine } = harness();
    controller.play();
    await settle();
    expect(speech).toHaveBeenCalledTimes(3);
    for (const index of [1, 2]) {
      audio.finish(true);
      await settle();
      expect(controller.getSnapshot().sentence?.index).toBe(index);
    }
    audio.finish(true);
    await settle();
    expect(controller.getSnapshot().state).toBe('ended');
    expect(speech).toHaveBeenCalledTimes(3);
    expect(engine.goTo).not.toHaveBeenCalled();
    expect(engine.goToCfi).toHaveBeenCalledTimes(3);
    expect(engine.goToCfi.mock.calls.every(([, intent]) => intent.source === 'tts')).toBe(true);
  });

  it('skips leading, intermediate and trailing empty chapters during continuous playback', async () => {
    const { controller, audio } = harness([
      { index: 0, durations: [] },
      { index: 2, durations: [6] },
      { index: 4, durations: [] },
      { index: 6, durations: [7] },
      { index: 8, durations: [] },
    ]);
    controller.play();
    await settle();
    expect(controller.getSnapshot().chapterIndex).toBe(2);
    audio.finish();
    await settle();
    expect(controller.getSnapshot().chapterIndex).toBe(6);
    audio.finish();
    await settle();
    expect(controller.getSnapshot().state).toBe('ended');
  });

  it('keeps at most twelve clips and refills one slot after advancing', async () => {
    const { controller, audio, speech } = harness([{ index: 0, durations: Array(30).fill(1) }]);
    controller.play();
    await settle();
    expect(speech).toHaveBeenCalledTimes(12);
    const live = () => [...urls.keys()].filter((url) => !revoked.has(url) && urls.get(url)! > 0.1);
    expect(live()).toHaveLength(12);
    controller.pause();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(speech).toHaveBeenCalledTimes(12);
    controller.play();
    await settle();
    audio.finish();
    await settle();
    expect(speech).toHaveBeenCalledTimes(13);
    expect(live()).toHaveLength(12);
  });

  it('stops prefetching once measured buffered duration reaches sixty seconds', async () => {
    const { controller, speech } = harness([{ index: 0, durations: Array(20).fill(10) }]);
    controller.play();
    await settle();
    expect(speech).toHaveBeenCalledTimes(6);
    const duration = [...urls]
      .filter(([url]) => !revoked.has(url))
      .reduce((sum, [, value]) => sum + value, 0);
    expect(duration).toBe(60);
    expect(controller.getSnapshot().chapterDuration).toBeNull();
  });

  it('uses actual newly measured durations to skip fifteen seconds into ungenerated audio', async () => {
    const jobs: {
      text: string;
      signal: AbortSignal;
      result: ReturnType<typeof deferred<TtsAudio>>;
    }[] = [];
    const { controller, audio, speech, chapters } = harness([{ index: 0, durations: [10, 7, 12] }]);
    speech.mockImplementation(async (text, _voice, signal) => {
      if (text === chapters[0]!.sentences[0]!.text) return clip(10);
      const result = deferred<TtsAudio>();
      jobs.push({ text, signal, result });
      return result.promise;
    });
    controller.play();
    await settle();
    expect(jobs).toHaveLength(1);
    audio.progress(4);
    controller.skip(15);
    await settle();
    expect(jobs[0]!.signal.aborted).toBe(true);
    expect(jobs).toHaveLength(2);
    expect(controller.getSnapshot()).toMatchObject({ state: 'buffering', chapterDuration: null });
    jobs[1]!.result.resolve(clip(7));
    await settle();
    expect(jobs).toHaveLength(3);
    expect(jobs[2]!.text).toBe(chapters[0]!.sentences[2]!.text);
    expect(controller.getSnapshot().state).toBe('buffering');
    jobs[2]!.result.resolve(clip(12));
    await settle();
    expect(controller.getSnapshot()).toMatchObject({
      state: 'playing',
      seconds: 2,
      chapterElapsed: 19,
      chapterDuration: 29,
    });
    expect(controller.getSnapshot().sentence?.index).toBe(2);
    jobs[0]!.result.resolve(clip(100));
    await settle();
    expect(controller.getSnapshot().duration).toBe(12);
    controller.skip(-15);
    await settle();
    expect(controller.getSnapshot()).toMatchObject({ seconds: 4, chapterElapsed: 4 });
    expect(controller.getSnapshot().sentence?.index).toBe(0);
    for (const job of jobs) job.result.reject(new DOMException('test complete', 'AbortError'));
    await settle();
  });

  it('clamps a fifteen-second skip at both ends of a short book', async () => {
    const { controller, audio } = harness([{ index: 0, durations: [3] }]);
    controller.play();
    await settle();
    audio.progress(1);
    controller.skip(-15);
    await settle();
    expect(controller.getSnapshot().seconds).toBe(0);
    controller.skip(15);
    await settle();
    expect(controller.getSnapshot().seconds).toBe(3);
    expect(controller.getSnapshot().sentence?.index).toBe(0);
  });

  it('does not lose a failed next sentence when retrying after the previous audio ended', async () => {
    const { controller, audio, speech } = harness();
    speech
      .mockResolvedValueOnce(clip(10))
      .mockRejectedValueOnce(new Error('offline prefetch'))
      .mockRejectedValueOnce(new Error('offline current sentence'));
    controller.play();
    await settle();
    expect(controller.getSnapshot().state).toBe('playing');
    audio.finish();
    await settle();
    expect(controller.getSnapshot().state).toBe('error');
    expect(controller.getSnapshot().sentence?.index).toBe(1);
    controller.play();
    await settle();
    expect(controller.getSnapshot().state).toBe('playing');
    expect(controller.getSnapshot().sentence?.index).toBe(1);
  });

  it('changes media speed without synthesizing another voice clip or changing pitch', async () => {
    const { controller, audio, speech } = harness([{ index: 0, durations: [10] }]);
    controller.play();
    await settle();
    const source = audio.src;
    for (const rate of [0.75, 1.5, 2] as const) {
      controller.setRate(rate);
      expect(audio.playbackRate).toBe(rate);
      expect(audio.preservesPitch).toBe(true);
      expect(controller.getSnapshot().duration).toBe(10);
      expect(audio.src).toBe(source);
    }
    expect(speech).toHaveBeenCalledTimes(1);
  });

  it('retries model readiness instead of permanently disabling an enabled but cold service', async () => {
    const { controller, status, speech } = harness();
    status.mockResolvedValueOnce({ enabled: true, ready: false, voices: [...TTS_VOICES] });
    controller.play();
    await settle();
    expect(controller.getSnapshot()).toMatchObject({ state: 'error', enabled: true });
    expect(speech).not.toHaveBeenCalled();
    controller.play();
    await settle();
    expect(status).toHaveBeenCalledTimes(2);
    expect(controller.getSnapshot().state).toBe('playing');
  });
});

describe('TTS timers, persistence and system media', () => {
  it('loads local position and voice without autoplay, then resumes only on a play request', async () => {
    const position: ListeningPosition = {
      version: 3,
      chapterIndex: 2,
      cfi: 'epubcfi(/6/6!/4/4)',
      seconds: 4.5,
      voice: '白桦',
      rate: 1.5,
      updatedAt: 900_000,
    };
    const { controller, audio, speech } = harness(
      [
        { index: 0, durations: [7] },
        { index: 2, durations: [8, 9] },
      ],
      { restored: position },
    );
    expect(controller.getSnapshot()).toMatchObject({ state: 'idle', voice: '白桦', rate: 1.5 });
    expect(audio.play).not.toHaveBeenCalled();
    expect(speech).not.toHaveBeenCalled();
    controller.play();
    await settle();
    expect(controller.getSnapshot()).toMatchObject({
      state: 'playing',
      chapterIndex: 2,
      seconds: 4.5,
    });
    expect(controller.getSnapshot().sentence?.index).toBe(1);
    expect(audio.currentTime).toBe(4.5);
    expect(audio.playbackRate).toBe(1.5);
    expect(speech.mock.calls[0]![1]).toBe('白桦');
  });

  it('offers the current reading position when it differs from the saved listening position', async () => {
    const position: ListeningPosition = {
      version: 3,
      chapterIndex: 0,
      cfi: 'epubcfi(/6/2!/4/2)',
      seconds: 4,
      voice: '冰糖',
      rate: 1,
      updatedAt: 900_000,
    };
    const { controller, audio } = harness([{ index: 0, durations: [8, 9, 10] }], {
      restored: position,
      sentenceIndex: 2,
    });
    controller.play();
    await settle();
    expect(controller.getSnapshot()).toMatchObject({
      chapterIndex: 0,
      seconds: 4,
      readingPositionMismatch: true,
    });
    expect(controller.getSnapshot().sentence?.index).toBe(0);

    controller.startFromReadingPosition();
    await settle();
    expect(controller.getSnapshot()).toMatchObject({
      chapterIndex: 0,
      seconds: 0,
      readingPositionMismatch: false,
      state: 'playing',
    });
    expect(controller.getSnapshot().sentence?.index).toBe(2);
    expect(audio.currentTime).toBe(0);
  });

  it('follows listening sentences visually while saving only the independent listening position', async () => {
    const { controller, audio, positions, engine } = harness();
    controller.play();
    await settle();
    expect(engine.goToCfi).toHaveBeenCalledWith(
      'epubcfi(/6/2!/4/2)',
      expect.objectContaining({ source: 'tts' }),
    );
    audio.currentTime = 3;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(positions.load()).toMatchObject({ seconds: 3, chapterIndex: 0 });
    audio.currentTime = 4;
    controller.pause();
    expect(positions.load()).toMatchObject({ seconds: 4 });
    expect(engine.goTo).not.toHaveBeenCalled();
  });

  it('keeps playing through pagehide so iOS background lifecycle is not treated as user pause', async () => {
    const { controller, audio, positions } = harness();
    controller.play();
    await settle();
    audio.progress(4);
    windowEvents.dispatchEvent(new Event('pagehide'));
    expect(controller.getSnapshot().state).toBe('playing');
    expect(audio.paused).toBe(false);
    expect(positions.load()).toMatchObject({ seconds: 4 });
  });

  it('recovers playback intent after a system pause during screen wake', async () => {
    const { controller, audio, positions } = harness();
    controller.play();
    await settle();
    audio.progress(4);
    const plays = audio.play.mock.calls.length;

    // iOS can interrupt the media element while restoring the foreground page.
    // This pause did not come from the player or a Media Session pause action.
    audio.paused = true;
    audio.dispatchEvent(new Event('pause'));
    expect(controller.getSnapshot().state).toBe('paused');
    expect(positions.load()).toMatchObject({ seconds: 4 });

    documentEvents.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(audio.play).toHaveBeenCalledTimes(plays + 1);
    expect(controller.getSnapshot().state).toBe('playing');

    controller.pause();
    const afterUserPause = audio.play.mock.calls.length;
    windowEvents.dispatchEvent(new Event('pageshow'));
    documentEvents.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(audio.play).toHaveBeenCalledTimes(afterUserPause);
    expect(controller.getSnapshot().state).toBe('paused');
  });

  it('waits for the foreground and reloads audio after a hidden system interruption', async () => {
    const { controller, audio, positions } = harness();
    controller.play();
    await settle();
    audio.progress(4);
    const plays = audio.play.mock.calls.length;
    const loads = audio.load.mock.calls.length;

    visibilityState = 'hidden';
    audio.paused = true;
    audio.dispatchEvent(new Event('pause'));
    await settle();
    expect(audio.play).toHaveBeenCalledTimes(plays);
    expect(audio.load).toHaveBeenCalledTimes(loads);
    expect(positions.load()).toMatchObject({ seconds: 4 });

    visibilityState = 'visible';
    documentEvents.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(audio.load).toHaveBeenCalledTimes(loads + 1);
    expect(audio.currentTime).toBe(4);
    expect(audio.play).toHaveBeenCalledTimes(plays + 1);
    expect(controller.getSnapshot().state).toBe('playing');
  });

  it('requires an explicit retry when foreground recovery is blocked by the browser', async () => {
    const { controller, audio } = harness();
    controller.play();
    await settle();
    const plays = audio.play.mock.calls.length;
    visibilityState = 'hidden';
    audio.paused = true;
    audio.dispatchEvent(new Event('pause'));
    await settle();
    expect(audio.play).toHaveBeenCalledTimes(plays);
    expect(controller.getSnapshot().state).toBe('paused');

    visibilityState = 'visible';
    audio.play.mockRejectedValueOnce(new DOMException('gesture required', 'NotAllowedError'));
    windowEvents.dispatchEvent(new Event('pageshow'));
    await settle();
    expect(audio.play).toHaveBeenCalledTimes(plays + 1);
    expect(controller.getSnapshot()).toMatchObject({
      state: 'paused',
      message: '语音已准备好，请点播放开始。',
    });

    controller.play();
    await settle();
    expect(audio.play).toHaveBeenCalledTimes(plays + 2);
    expect(controller.getSnapshot().state).toBe('playing');
  });

  it('surfaces failed local saves without interrupting playback and allows saving again', async () => {
    const { controller, storage, positions } = harness();
    controller.play();
    await settle();
    storage.setItem.mockImplementationOnce(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    controller.retrySave();
    expect(controller.getSnapshot()).toMatchObject({ state: 'playing', storageWarning: true });
    controller.retrySave();
    expect(controller.getSnapshot().storageWarning).toBe(false);
    expect(positions.load()).not.toBeNull();
  });

  it('checks the absolute sleep deadline when returning from a background suspension', async () => {
    const { controller, audio, positions } = harness();
    controller.play();
    await settle();
    audio.progress(4);
    controller.setSleep(15);
    vi.setSystemTime(Date.now() + 15 * 60_000 + 1);
    documentEvents.dispatchEvent(new Event('visibilitychange'));
    expect(controller.getSnapshot()).toMatchObject({
      state: 'paused',
      timer: { kind: 'off' },
      message: '定时已结束。',
    });
    expect(audio.paused).toBe(true);
    expect(positions.load()).toMatchObject({ seconds: 4 });
  });

  it('does not start delayed speech after its absolute sleep deadline', async () => {
    const result = deferred<TtsAudio>();
    const { controller, audio, speech } = harness([{ index: 0, durations: [10] }]);
    speech.mockImplementationOnce(() => result.promise);
    controller.play();
    await settle();
    controller.setSleep(15);
    const plays = audio.play.mock.calls.length;
    vi.setSystemTime(Date.now() + 15 * 60_000 + 1);
    result.resolve(clip(10));
    await settle();
    expect(controller.getSnapshot().state).toBe('paused');
    expect(audio.play).toHaveBeenCalledTimes(plays);
  });

  it('stops at the end of the selected chapter and resumes into the next only on a play request', async () => {
    const { controller, audio } = harness([
      { index: 0, durations: [6, 6] },
      { index: 1, durations: [8] },
    ]);
    controller.play();
    await settle();
    controller.setSleep('chapter');
    audio.finish();
    await settle();
    expect(controller.getSnapshot().sentence?.index).toBe(1);
    audio.finish();
    await settle();
    expect(controller.getSnapshot()).toMatchObject({
      state: 'paused',
      chapterIndex: 0,
      timer: { kind: 'off' },
    });
    controller.play();
    await settle();
    expect(controller.getSnapshot()).toMatchObject({ state: 'playing', chapterIndex: 1 });
  });

  it('pauses and saves synchronously for PWA update preparation and gates subsequent actions', async () => {
    const { controller, audio, speech, positions } = harness();
    controller.play();
    await settle();
    audio.progress(4);
    setAppUpdatePreparing(true);
    expect(controller.getSnapshot().state).toBe('paused');
    expect(positions.load()).toMatchObject({ seconds: 4 });
    const requests = speech.mock.calls.length;
    controller.play();
    controller.skip(15);
    controller.seekChapter(0);
    controller.setVoice('白桦');
    controller.preview('白桦');
    await settle();
    expect(controller.getSnapshot()).toMatchObject({ state: 'paused', voice: '冰糖' });
    expect(speech).toHaveBeenCalledTimes(requests);
    setAppUpdatePreparing(false);
    controller.play();
    await settle();
    expect(controller.getSnapshot().state).toBe('playing');
  });

  it('keeps a late sentence paused during PWA update preparation', async () => {
    const result = deferred<TtsAudio>();
    const { controller, audio, speech } = harness([{ index: 0, durations: [10] }]);
    speech.mockImplementationOnce(() => result.promise);
    controller.play();
    await settle();
    setAppUpdatePreparing(true);
    const plays = audio.play.mock.calls.length;
    result.resolve(clip(10));
    await settle();
    expect(controller.getSnapshot().state).toBe('paused');
    expect(audio.play).toHaveBeenCalledTimes(plays);
  });

  it('keeps failed listening saves in the update gate across repeated preparation attempts', async () => {
    const { controller, audio, storage } = harness();
    controller.play();
    await settle();
    const save = storage.setItem.getMockImplementation()!;
    storage.setItem.mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    audio.currentTime = 6;
    setAppUpdatePreparing(true);
    expect(controller.getSnapshot()).toMatchObject({ state: 'paused', storageWarning: true });
    expect(canApplyUpdate()).toBe(false);
    setAppUpdatePreparing(false);
    expect(canApplyUpdate()).toBe(false);
    setAppUpdatePreparing(true);
    expect(canApplyUpdate()).toBe(false);
    setAppUpdatePreparing(false);
    storage.setItem.mockImplementation(save);
    controller.retrySave();
    expect(controller.getSnapshot()).toMatchObject({ state: 'paused', storageWarning: false });
    expect(canApplyUpdate()).toBe(true);
  });

  it('handles system play, pause, seek and chapter controls through the same controller', async () => {
    const { controller, audio, positions } = harness([
      { index: 0, durations: [20] },
      { index: 1, durations: [20] },
    ]);
    actions.get('play')?.({ action: 'play' });
    await settle();
    expect(controller.getSnapshot().state).toBe('playing');
    audio.progress(5);
    actions.get('pause')?.({ action: 'pause' });
    expect(positions.load()).toMatchObject({ seconds: 5 });
    actions.get('play')?.({ action: 'play' });
    await settle();
    actions.get('seekforward')?.({ action: 'seekforward', seekOffset: 3 });
    await settle();
    expect(controller.getSnapshot().seconds).toBe(8);
    actions.get('nexttrack')?.({ action: 'nexttrack' });
    await settle();
    expect(controller.getSnapshot().chapterIndex).toBe(1);
    actions.get('stop')?.({ action: 'stop' });
    expect(controller.getSnapshot().state).toBe('paused');
  });

  it('does not let an unsupported Media Session position API break destruction', async () => {
    media.setPositionState.mockImplementation(() => {
      throw new DOMException('unsupported', 'NotSupportedError');
    });
    const { controller } = harness();
    controller.play();
    await settle();
    expect(controller.getSnapshot().state).toBe('playing');
    expect(() => controller.destroy()).not.toThrow();
  });

  it('keeps a delayed voice preview active when its unlocking silence ends', async () => {
    const result = deferred<TtsAudio>();
    const { controller, audio, speech } = harness([{ index: 0, durations: [10] }]);
    controller.play();
    await settle();
    audio.progress(4);
    let previewSignal: AbortSignal | undefined;
    speech.mockImplementationOnce((_text, _voice, signal) => {
      previewSignal = signal;
      return result.promise;
    });
    controller.preview('白桦');
    await settle();
    const unlockUrl = audio.src;
    expect(urls.get(unlockUrl)).toBe(0.1);
    expect(controller.getSnapshot()).toMatchObject({
      state: 'paused',
      previewVoice: '白桦',
      seconds: 4,
    });
    const plays = audio.play.mock.calls.length;
    // The trusted gesture starts a short silent WAV before the preview HTTP response arrives.
    audio.finish();
    await settle();
    expect(controller.getSnapshot()).toMatchObject({
      state: 'paused',
      previewVoice: '白桦',
      seconds: 4,
    });
    expect(previewSignal?.aborted).toBe(false);
    expect(audio.play).toHaveBeenCalledTimes(plays);

    const preview = clip(3);
    result.resolve(preview);
    await settle();
    expect(audio.src).not.toBe(unlockUrl);
    expect(urls.get(audio.src)).toBe(preview.duration);
    expect(audio.paused).toBe(false);
    expect(controller.getSnapshot().previewVoice).toBe('白桦');
    audio.duration = preview.duration;
    audio.finish();
    await settle();
    expect(controller.getSnapshot()).toMatchObject({
      state: 'playing',
      previewVoice: null,
      voice: '冰糖',
      seconds: 4,
    });
    expect(audio.currentTime).toBe(4);
  });

  it('returns from voice preview to the same listening position and chosen playback rate', async () => {
    const { controller, audio, positions } = harness();
    controller.play();
    await settle();
    audio.progress(4);
    controller.setRate(1.5);
    controller.preview('白桦');
    await settle();
    expect(controller.getSnapshot().previewVoice).toBe('白桦');
    expect(audio.playbackRate).toBe(1);
    audio.finish();
    await settle();
    expect(controller.getSnapshot()).toMatchObject({
      state: 'playing',
      previewVoice: null,
      voice: '冰糖',
      seconds: 4,
      rate: 1.5,
    });
    expect(audio.currentTime).toBe(4);
    expect(audio.playbackRate).toBe(1.5);
    expect(positions.load()).toMatchObject({ seconds: 4, voice: '冰糖' });
  });

  it('continues the current sentence in the selected voice when closing settings during a preview', async () => {
    const { controller, audio } = harness();
    controller.play();
    await settle();
    audio.progress(4);
    controller.preview('白桦');
    await settle();
    expect(controller.getSnapshot().previewVoice).toBe('白桦');
    // ReaderAudioPlayer selects the voice, then closes its voice sheet.
    controller.setVoice('白桦');
    controller.stopPreview();
    await settle();
    expect(controller.getSnapshot()).toMatchObject({
      state: 'playing',
      voice: '白桦',
      previewVoice: null,
      seconds: 0,
    });
  });
});

describe('TTS HTTP client identity', () => {
  it('preserves an authentication error when the server does not disclose an epoch to logged-out callers', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              error: { code: 'AUTH_REQUIRED', message: '请登录以连接书库', details: null },
            }),
            { status: 401, headers: { 'Content-Type': 'application/json' } },
          ),
      ),
    );
    await expect(
      new HttpTtsClient(identity).status(new AbortController().signal),
    ).rejects.toMatchObject({
      code: 'AUTH_REQUIRED',
      status: 401,
    });
  });

  it('sends the bound book identity and reads duration from actual PCM samples', async () => {
    const network = vi.fn<typeof fetch>(
      async () =>
        new Response(pcm(2.25), {
          headers: { 'Content-Type': 'audio/wav', 'X-Sync-Epoch': identity.syncEpoch },
        }),
    );
    vi.stubGlobal('fetch', network);
    const result = await new HttpTtsClient(identity).speech(
      '测试正文',
      '白桦',
      new AbortController().signal,
    );
    expect(result.duration).toBe(2.25);
    expect(result.blob.type).toBe('audio/wav');
    const [url, options] = network.mock.calls[0]!;
    expect(url).toBe('/api/v1/tts/speech');
    expect(options).toMatchObject({
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
    });
    expect(new Headers(options?.headers).get('x-sync-epoch')).toBe(identity.syncEpoch);
    expect(JSON.parse(String(options?.body))).toEqual({
      bookId: identity.bookId,
      bookSha256: identity.bookSha256,
      text: '测试正文',
      voice: '白桦',
    });
  });

  it('rejects audio from another server history before delivering it to playback', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(pcm(1), {
            headers: { 'Content-Type': 'audio/wav', 'X-Sync-Epoch': 'replaced-history' },
          }),
      ),
    );
    await expect(
      new HttpTtsClient(identity).speech('测试', '冰糖', new AbortController().signal),
    ).rejects.toMatchObject({
      code: 'SYNC_EPOCH_MISMATCH',
      status: 409,
    });
  });

  it('rejects invalid sample rate, odd data length and truncated WAVs', () => {
    const rate = pcm(1);
    new DataView(rate).setUint32(24, 48_000, true);
    expect(() => wavDuration(rate)).toThrow();
    const odd = pcm(1);
    new DataView(odd).setUint32(40, 47_999, true);
    expect(() => wavDuration(odd)).toThrow();
    expect(() => wavDuration(pcm(1).slice(0, -1))).toThrow();
  });
});
