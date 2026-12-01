import { useEffect, useRef, useState, useSyncExternalStore, type MouseEvent } from 'react';
import {
  BookOpen,
  ChevronDown,
  Headphones,
  List,
  Mic,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  SkipBack,
  SkipForward,
  Timer,
  X,
} from 'lucide-react';
import type { Book } from '@cubereader/shared';
import { BookCover } from '../library/BookCover';
import type { TtsController } from '../../reader/tts/TtsController';
import { TTS_RATES, TTS_VOICES } from '../../reader/tts/types';

type Sheet = 'timer' | 'voice' | 'rate' | 'toc';
const VOICE_GROUPS = ['自动', '中文', '英文'] as const;
const time = (seconds: number) => {
  const value = Math.max(0, Math.floor(seconds));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
};

export function ReaderAudioPlayer({
  book,
  player,
  open,
  expand,
  collapse,
  stop,
  original,
}: {
  book: Book;
  player: TtsController;
  open: boolean;
  expand: () => void;
  collapse: () => void;
  stop: () => void;
  original: () => Promise<void>;
}) {
  const state = useSyncExternalStore(player.subscribe, player.getSnapshot);
  const dialog = useRef<HTMLDialogElement>(null);
  const sheetPanel = useRef<HTMLElement>(null);
  const sheetTrigger = useRef<HTMLButtonElement | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [draftProgress, setDraftProgress] = useState<number | null>(null);
  const [navigationError, setNavigationError] = useState<string | null>(null);
  const chapter = state.chapters.find((chapter) => chapter.index === state.chapterIndex);
  const wantsPause = ['playing', 'buffering', 'loading'].includes(state.state);
  const preparing = state.state === 'loading' || state.state === 'buffering';
  const canPlay = state.enabled !== false;
  const timerLabel =
    state.timer.kind === 'chapter'
      ? '本章结束'
      : state.timerRemaining !== null
        ? time(Math.ceil(state.timerRemaining / 1000))
        : '定时关闭';
  const message =
    state.message ??
    (state.previewVoice
      ? '正在试听…'
      : preparing
        ? '正在准备语音…'
        : state.state === 'ended'
          ? '全书已播完'
          : state.state === 'paused'
            ? '已暂停'
            : state.state === 'playing'
              ? '正在播放'
              : '从阅读位置开始');

  useEffect(() => {
    if (!open) return;
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, [open]);
  useEffect(() => {
    if (sheet) sheetPanel.current?.focus({ preventScroll: true });
  }, [sheet]);
  function showSheet(value: Sheet, event: MouseEvent<HTMLButtonElement>) {
    sheetTrigger.current = event.currentTarget;
    setSheet(value);
  }
  function closeSheet() {
    if (sheet === 'voice') player.stopPreview();
    setSheet(null);
    requestAnimationFrame(() => sheetTrigger.current?.focus({ preventScroll: true }));
  }
  function minimize() {
    player.stopPreview();
    setSheet(null);
    setNavigationError(null);
    collapse();
  }
  function commitProgress(value: number) {
    setDraftProgress(null);
    player.seekProgress(value / 100);
  }
  function toggle() {
    if (wantsPause) player.pause();
    else player.play();
  }
  const playLabel = wantsPause ? '暂停听书' : state.state === 'error' ? '重试听书' : '播放听书';

  if (!open)
    return (
      <div className="reader-audio-mini" aria-label="听书控制">
        <button
          type="button"
          className="reader-audio-mini-expand"
          aria-label="展开听书播放器"
          onClick={expand}
        >
          <Headphones size={19} />
        </button>
        <button type="button" aria-label={playLabel} disabled={!canPlay} onClick={toggle}>
          {wantsPause ? (
            <Pause size={18} fill="currentColor" />
          ) : (
            <Play size={18} fill="currentColor" />
          )}
        </button>
      </div>
    );
  return (
    <dialog
      ref={dialog}
      className="reader-audio-dialog"
      aria-label="听书播放器"
      data-state={state.state}
      onCancel={(event) => {
        event.preventDefault();
        if (sheet) closeSheet();
        else minimize();
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key !== 'Tab') return;
        event.preventDefault();
        const root = sheet ? sheetPanel.current : event.currentTarget;
        const controls = Array.from(
          root?.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input:not(:disabled), [tabindex="0"]',
          ) ?? [],
        ).filter(
          (control) =>
            control.tabIndex >= 0 &&
            !control.closest('[inert]') &&
            control.getClientRects().length > 0,
        );
        const current = controls.indexOf(
          event.currentTarget.ownerDocument.activeElement as HTMLElement,
        );
        const next = event.shiftKey
          ? current <= 0
            ? controls.length - 1
            : current - 1
          : (current + 1) % controls.length;
        (controls[next] ?? root)?.focus();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) minimize();
      }}
    >
      <div className="reader-audio-surface" inert={sheet !== null}>
        <header className="reader-audio-header">
          <button type="button" aria-label="收起听书" onClick={minimize} autoFocus>
            <ChevronDown size={24} />
          </button>
          <h2 title={book.title}>{book.title}</h2>
          <button type="button" aria-label="结束听书" onClick={stop}>
            <X size={21} />
          </button>
        </header>
        <div className="reader-audio-body">
          <div
            className="reader-audio-cover"
            onLoadCapture={(event) => {
              if (event.target instanceof HTMLImageElement)
                player.setArtwork(event.target.currentSrc || event.target.src);
            }}
          >
            <BookCover book={book} large />
          </div>
          <div className="reader-audio-chapter">
            <h3>{chapter?.title ?? book.title}</h3>
            <p className="reader-audio-status" role={state.state === 'error' ? 'alert' : 'status'}>
              {message}
            </p>
            {(state.state === 'idle' || state.state === 'loading') && (
              <p className="reader-audio-online-note">在线听书会将当前朗读片段发送至小米 MiMo。</p>
            )}
          </div>
          <div className="reader-audio-options" aria-label="听书设置">
            <button
              type="button"
              aria-label="定时关闭"
              onClick={(event) => showSheet('timer', event)}
            >
              <Timer size={19} />
              <span>{timerLabel}</span>
            </button>
            <button type="button" aria-label="音色" onClick={(event) => showSheet('voice', event)}>
              <Mic size={19} />
              <span>{TTS_VOICES.find((voice) => voice.id === state.voice)?.name}</span>
            </button>
            <button type="button" aria-label="语速" onClick={(event) => showSheet('rate', event)}>
              <span className="reader-audio-rate">{state.rate}×</span>
              <span>语速</span>
            </button>
          </div>
          {state.storageWarning && (
            <p className="reader-audio-warning" role="alert">
              续听位置尚未保存。
              <button type="button" onClick={() => player.retrySave()}>
                重试保存
              </button>
            </p>
          )}
          {navigationError && (
            <p className="reader-audio-warning" role="alert">
              {navigationError}
            </p>
          )}
        </div>
        <footer className="reader-audio-footer">
          <div className="reader-audio-progress">
            <input
              type="range"
              min="0"
              max="100"
              step="0.1"
              aria-label="听书章节进度"
              aria-valuetext={`本章 ${Math.round(draftProgress ?? state.progress * 100)}%`}
              value={draftProgress ?? state.progress * 100}
              disabled={!state.sentence || !canPlay}
              onChange={(event) => setDraftProgress(Number(event.currentTarget.value))}
              onPointerUp={(event) => commitProgress(Number(event.currentTarget.value))}
              onKeyUp={(event) => {
                if (
                  ['ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'].includes(
                    event.key,
                  )
                )
                  commitProgress(Number(event.currentTarget.value));
              }}
              onBlur={(event) => {
                if (draftProgress !== null) commitProgress(Number(event.currentTarget.value));
              }}
            />
            <div aria-live="off">
              <span>{Math.round(draftProgress ?? state.progress * 100)}%</span>
              {state.chapterDuration !== null && state.chapterElapsed !== null ? (
                <span>{`${time(state.chapterElapsed)} / ${time(state.chapterDuration)}`}</span>
              ) : preparing ? (
                <span>准备中</span>
              ) : null}
            </div>
          </div>
          <div className="reader-audio-playback">
            <button
              type="button"
              aria-label="后退15秒"
              disabled={!state.sentence || !canPlay}
              onClick={() => player.skip(-15)}
            >
              <RotateCcw size={30} strokeWidth={1.5} />
              <span>15</span>
            </button>
            <button
              type="button"
              className="reader-audio-play"
              aria-label={playLabel}
              disabled={!canPlay}
              onClick={toggle}
            >
              {wantsPause ? (
                <Pause size={29} fill="currentColor" strokeWidth={1.2} />
              ) : (
                <Play size={29} fill="currentColor" strokeWidth={1.2} />
              )}
            </button>
            <button
              type="button"
              aria-label="前进15秒"
              disabled={!state.sentence || !canPlay}
              onClick={() => player.skip(15)}
            >
              <RotateCw size={30} strokeWidth={1.5} />
              <span>15</span>
            </button>
          </div>
          <nav className="reader-audio-navigation" aria-label="听书导航">
            <button
              type="button"
              disabled={!state.sentence || !canPlay}
              onClick={() => {
                void original()
                  .then(minimize)
                  .catch((error: unknown) =>
                    setNavigationError(
                      error instanceof Error ? error.message : '暂时无法返回原文，请重试。',
                    ),
                  );
              }}
            >
              <BookOpen size={20} />
              <span>原文</span>
            </button>
            <button
              type="button"
              aria-label="听书上一章"
              disabled={!state.canPreviousChapter || !canPlay}
              onClick={() => player.changeChapter(-1)}
            >
              <SkipBack size={20} />
              <span>上一章</span>
            </button>
            <button
              type="button"
              aria-label="听书下一章"
              disabled={!state.canNextChapter || !canPlay}
              onClick={() => player.changeChapter(1)}
            >
              <SkipForward size={20} />
              <span>下一章</span>
            </button>
            <button
              type="button"
              aria-label="听书目录"
              onClick={(event) => showSheet('toc', event)}
            >
              <List size={21} />
              <span>目录</span>
            </button>
          </nav>
        </footer>
        {state.readingPositionMismatch && (
          <div className="reader-audio-position-notice" role="status">
            <span>当前阅读与播放位置不一致</span>
            <button type="button" onClick={() => player.startFromReadingPosition()}>
              听当前
            </button>
          </div>
        )}
      </div>
      {sheet && (
        <>
          <button
            type="button"
            className="reader-audio-sheet-backdrop"
            aria-label="关闭听书设置"
            tabIndex={-1}
            onClick={closeSheet}
          />
          <section
            ref={sheetPanel}
            className="reader-audio-sheet"
            role="dialog"
            aria-modal="true"
            tabIndex={-1}
            aria-label={
              { timer: '定时关闭设置', voice: '听书音色', rate: '听书语速', toc: '听书章节目录' }[
                sheet
              ]
            }
          >
            <header>
              <h3>{{ timer: '定时关闭', voice: '音色', rate: '语速', toc: '目录' }[sheet]}</h3>
              <button type="button" aria-label="关闭听书设置" onClick={closeSheet}>
                <X size={20} />
              </button>
            </header>
            <div className="reader-audio-sheet-content">
              {sheet === 'timer' && (
                <div className="reader-audio-choices">
                  {([0, 15, 30, 45, 60, 'chapter'] as const).map((value) => (
                    <button
                      type="button"
                      key={value}
                      disabled={value === 'chapter' && !state.sentence}
                      aria-pressed={
                        value === 0
                          ? state.timer.kind === 'off'
                          : value === 'chapter'
                            ? state.timer.kind === 'chapter'
                            : false
                      }
                      onClick={() => {
                        player.setSleep(value);
                        closeSheet();
                      }}
                    >
                      {value === 0
                        ? '关闭定时'
                        : value === 'chapter'
                          ? '播完本章'
                          : `${value} 分钟`}
                    </button>
                  ))}
                </div>
              )}
              {sheet === 'voice' && (
                <div className="reader-audio-voices">
                  {VOICE_GROUPS.map((group) => (
                    <section className="reader-audio-voice-group" key={group} aria-label={group}>
                      <h4>{group}</h4>
                      {TTS_VOICES.filter((voice) => voice.group === group).map((voice) => (
                        <div key={voice.id}>
                          <button
                            type="button"
                            aria-pressed={state.voice === voice.id}
                            onClick={() => {
                              player.setVoice(voice.id);
                              closeSheet();
                            }}
                          >
                            <Mic size={19} />
                            <span>{voice.name}</span>
                            <span>{state.voice === voice.id ? '使用中' : ''}</span>
                          </button>
                          <button
                            type="button"
                            aria-label={`${state.previewVoice === voice.id ? '停止试听' : '试听'}${voice.name}`}
                            disabled={!canPlay}
                            onClick={() =>
                              state.previewVoice === voice.id
                                ? player.stopPreview()
                                : player.preview(voice.id)
                            }
                          >
                            {state.previewVoice === voice.id ? (
                              <Pause size={19} />
                            ) : (
                              <Play size={19} />
                            )}
                          </button>
                        </div>
                      ))}
                    </section>
                  ))}
                </div>
              )}
              {sheet === 'rate' && (
                <div className="reader-audio-choices">
                  {TTS_RATES.map((rate) => (
                    <button
                      type="button"
                      key={rate}
                      aria-pressed={state.rate === rate}
                      onClick={() => {
                        player.setRate(rate);
                        closeSheet();
                      }}
                    >
                      {rate}×
                    </button>
                  ))}
                </div>
              )}
              {sheet === 'toc' && (
                <ol className="reader-audio-toc">
                  {state.chapters.map((chapter) => (
                    <li key={chapter.index}>
                      <button
                        type="button"
                        aria-current={chapter.index === state.chapterIndex ? 'true' : undefined}
                        disabled={!canPlay}
                        onClick={() => {
                          player.seekChapter(chapter.index);
                          closeSheet();
                        }}
                      >
                        {chapter.title}
                      </button>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </section>
        </>
      )}
    </dialog>
  );
}
