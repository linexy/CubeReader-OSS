import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import {
  dictionaryQueryLength,
  normalizeDictionaryQuery,
  normalizeWikipediaQuery,
  type DictionaryLookup,
} from '@cubereader/shared';
import { ChevronDown, ChevronRight, ChevronUp, X } from 'lucide-react';
import { api, ApiError, ConnectionError } from '../../api/client';
import type { ReaderSelection } from '../../reader/engine/types';
import { useReadingViewport } from './useReadingViewport';
import { ReaderWikipedia } from './ReaderWikipedia';

type LookupResult = {
  query: string;
  attempt: number;
} & ({ data: DictionaryLookup; error?: never } | { data?: never; error: string });

function lookupError(error: unknown): string {
  if (error instanceof ConnectionError) return '暂时无法连接字典，请稍后重试。';
  if (error instanceof ApiError) {
    if (error.status === 401) return '登录已过期，请重新登录后查词。';
    if (error.code === 'DICTIONARY_UNAVAILABLE') return '本地字典尚未准备好。';
    if (error.code === 'DICTIONARY_INVALID') return '这份字典暂时无法读取。';
  }
  return '暂时无法查询，请稍后重试。';
}

function outside(element: HTMLElement, point: { clientX: number; clientY: number }) {
  const rect = element.getBoundingClientRect();
  return (
    point.clientX < rect.left ||
    point.clientX > rect.right ||
    point.clientY < rect.top ||
    point.clientY > rect.bottom
  );
}

export function ReaderDictionary({
  query,
  anchor,
  onClose,
}: {
  query: string;
  anchor: ReaderSelection['viewportRect'];
  onClose: () => void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const wikipediaButton = useRef<HTMLButtonElement>(null);
  const savedScroll = useRef(0);
  const restoreDictionaryFocus = useRef(false);
  const backdropPointer = useRef<number | null>(null);
  const backdropClick = useRef(false);
  const viewport = useReadingViewport();
  const [height, setHeight] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<LookupResult | null>(null);
  const [pronunciationFor, setPronunciationFor] = useState<string | null>(null);
  const [wikipediaFor, setWikipediaFor] = useState<string | null>(null);
  const word = normalizeDictionaryQuery(query);
  const wikipediaQuery = normalizeWikipediaQuery(query);
  const length = dictionaryQueryLength(word);
  const valid = length > 0 && length <= 64;
  const wikipediaOpen = valid && wikipediaFor === wikipediaQuery;
  const current = result?.query === word && result.attempt === attempt ? result : null;
  const data = current?.data;
  const showPronunciation = length <= 2 || pronunciationFor === word;
  const canTogglePronunciation = length > 2 && data?.entries.some((entry) => entry.pinyin);
  const gap = 12;
  const width = Math.min(360, viewport.width - gap * 2);
  const heightLimit = Math.min(420, viewport.height - gap * 2);
  const aboveSpace = Math.max(0, anchor.y - gap * 2);
  const belowSpace = Math.max(0, viewport.height - anchor.y - anchor.height - gap * 2);
  // Pick the side independently of the response height so loading cannot flip the popup.
  const above = aboveSpace >= heightLimit || aboveSpace >= belowSpace;
  const availableHeight = above ? aboveSpace : belowSpace;
  const maxHeight = Math.min(heightLimit, Math.max(200, availableHeight));
  const measuredHeight = Math.min(height || 200, maxHeight);
  const minimumX = gap;
  const maximumX = Math.max(minimumX, viewport.width - width - gap);
  const minimumY = gap;
  const maximumY = Math.max(minimumY, viewport.height - measuredHeight - gap);
  const left = Math.max(minimumX, Math.min(maximumX, anchor.x + anchor.width / 2 - width / 2));
  const top = Math.max(
    minimumY,
    Math.min(maximumY, above ? anchor.y - measuredHeight - gap : anchor.y + anchor.height + gap),
  );

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    title.current?.focus({ preventScroll: true });
    const measure = () => setHeight(element.getBoundingClientRect().height);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
      element.close();
    };
  }, []);

  useEffect(() => {
    if (!valid) return;
    const controller = new AbortController();
    void api.dictionary(word, controller.signal).then(
      ({ data: response }) => {
        if (!controller.signal.aborted) setResult({ query: word, attempt, data: response });
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setResult({ query: word, attempt, error: lookupError(error) });
      },
    );
    return () => controller.abort();
  }, [word, valid, attempt]);

  useEffect(() => {
    setWikipediaFor(null);
  }, [wikipediaQuery]);

  useLayoutEffect(() => {
    if (wikipediaOpen || !restoreDictionaryFocus.current) return;
    if (content.current) content.current.scrollTop = savedScroll.current;
    wikipediaButton.current?.focus({ preventScroll: true });
    restoreDictionaryFocus.current = false;
  }, [wikipediaOpen]);

  return (
    <dialog
      ref={dialog}
      className="reader-dictionary-dialog"
      data-placement={above ? 'above' : 'below'}
      data-view={wikipediaOpen ? 'wikipedia' : 'dictionary'}
      lang="zh-CN"
      aria-labelledby={wikipediaOpen ? `${id}-wikipedia-title` : `${id}-title`}
      style={
        {
          width,
          maxHeight,
          left: left + viewport.x,
          top: top + viewport.y,
          '--reader-dictionary-max-height': `${maxHeight}px`,
          '--reader-dictionary-pointer': `${Math.max(22, Math.min(width - 22, anchor.x + anchor.width / 2 - left))}px`,
        } as CSSProperties
      }
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      onKeyDown={(event) => event.stopPropagation()}
      onKeyUp={(event) => event.stopPropagation()}
      onPointerDown={(event) => {
        event.stopPropagation();
        backdropClick.current = false;
        backdropPointer.current = outside(event.currentTarget, event) ? event.pointerId : null;
      }}
      onPointerUp={(event) => {
        event.stopPropagation();
        backdropClick.current =
          backdropPointer.current === event.pointerId && outside(event.currentTarget, event);
        backdropPointer.current = null;
      }}
      onPointerCancel={() => {
        backdropPointer.current = null;
        backdropClick.current = false;
      }}
      onClick={(event) => {
        event.stopPropagation();
        const shouldClose = backdropClick.current && outside(event.currentTarget, event);
        backdropClick.current = false;
        // Close on the completed click so its release cannot turn the reading page.
        if (shouldClose) onClose();
      }}
    >
      <div className="reader-dictionary-surface" hidden={wikipediaOpen}>
        <header className="reader-dictionary-header">
          <h2
            ref={title}
            id={`${id}-title`}
            className="reader-dictionary-title"
            data-long={length > 12}
            tabIndex={-1}
          >
            {valid ? word : '字典'}
          </h2>
          <button
            type="button"
            className="reader-dictionary-close"
            aria-label="关闭字典"
            onClick={(event) => {
              event.stopPropagation();
              onClose();
            }}
          >
            <X size={20} aria-hidden="true" />
          </button>
          {canTogglePronunciation && (
            <button
              type="button"
              className="reader-dictionary-pronunciation-toggle"
              aria-expanded={showPronunciation}
              aria-controls={`${id}-entries`}
              onClick={() => setPronunciationFor(showPronunciation ? null : word)}
            >
              {showPronunciation ? '收起读音' : '查看读音'}
              {showPronunciation ? (
                <ChevronUp size={15} aria-hidden="true" />
              ) : (
                <ChevronDown size={15} aria-hidden="true" />
              )}
            </button>
          )}
        </header>
        <div
          ref={content}
          className="reader-dictionary-content"
          role="region"
          aria-label="词典释义"
          aria-busy={valid && !current}
          tabIndex={0}
        >
          {!valid ? (
            <div className="reader-dictionary-state" role="status">
              <p>请缩小选区，选择词语或成语查询。</p>
            </div>
          ) : current?.error ? (
            <div className="reader-dictionary-state">
              <p role="alert">{current.error}</p>
              <button
                type="button"
                className="reader-dictionary-retry"
                onClick={() => setAttempt((value) => value + 1)}
              >
                重试
              </button>
            </div>
          ) : data ? (
            data.entries.length ? (
              <div id={`${id}-entries`} className="reader-dictionary-entries">
                {data.entries.map((entry, index) => (
                  <section className="reader-dictionary-entry" key={index}>
                    {entry.headword !== word && (
                      <h3 className="reader-dictionary-headword">{entry.headword}</h3>
                    )}
                    {entry.pinyin && showPronunciation && (
                      <p className="reader-dictionary-pinyin" lang="zh-Latn">
                        {entry.pinyin}
                      </p>
                    )}
                    <div className="reader-dictionary-definitions">
                      {entry.definitions.map((definition, definitionIndex) => (
                        <p key={definitionIndex}>{definition}</p>
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            ) : (
              <div className="reader-dictionary-state" role="status">
                <p>未找到对应词条</p>
                <p>可缩小选区后重试。</p>
              </div>
            )
          ) : (
            <div className="reader-dictionary-state" role="status">
              <p>正在查词…</p>
            </div>
          )}
        </div>
        <footer className="reader-dictionary-footer">
          {data?.source && (
            <span className="reader-dictionary-source" aria-label="词典来源">
              {data.source}
            </span>
          )}
          <button
            ref={wikipediaButton}
            type="button"
            className="reader-dictionary-wikipedia"
            disabled={!valid}
            onClick={() => {
              savedScroll.current = content.current?.scrollTop ?? 0;
              setWikipediaFor(wikipediaQuery);
            }}
          >
            查百科
            <ChevronRight size={15} aria-hidden="true" />
          </button>
        </footer>
      </div>
      {wikipediaOpen && (
        <ReaderWikipedia
          key={wikipediaQuery}
          query={wikipediaQuery}
          titleId={`${id}-wikipedia-title`}
          onBack={() => {
            restoreDictionaryFocus.current = true;
            setWikipediaFor(null);
          }}
          onClose={onClose}
        />
      )}
    </dialog>
  );
}
