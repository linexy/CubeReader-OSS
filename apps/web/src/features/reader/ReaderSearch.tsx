import { useEffect, useRef, useState } from 'react';
import { Search, CircleX, List, ArrowLeft, ArrowRight, X } from 'lucide-react';
import { errorMessage } from '../../components/ui';
import type { ReaderController } from '../../reader/ReaderController';
import type { ReaderSearchHit } from '../../reader/engine/types';

export function ReaderSearch({
  reader,
  chapter,
  close,
  listOpen,
  previewActive,
  previewVisible,
  showList,
  showPreview,
}: {
  reader: ReaderController;
  chapter: (href: string | null) => string;
  close: () => Promise<void>;
  listOpen: boolean;
  previewActive: boolean;
  previewVisible: boolean;
  showList: () => void;
  showPreview: () => void;
}) {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<ReaderSearchHit[]>([]);
  const [status, setStatus] = useState<'idle' | 'searching' | 'done' | 'error'>('idle');
  const [error, setError] = useState('');
  const [submission, setSubmission] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState(-1);
  const [preview, setPreview] = useState<{ query: string; hits: ReaderSearchHit[] }>({
    query: '',
    hits: [],
  });
  const previewHits = hits.some((hit) => hit.id === preview.hits[selected]?.id)
    ? hits
    : preview.hits;
  const resultsContainer = useRef<HTMLDivElement>(null);
  const returnScrollTop = useRef(0);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const returnButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!listOpen) return;
    if (previewActive)
      resultsContainer.current
        ?.querySelector<HTMLButtonElement>('[aria-current="location"]')
        ?.focus({ preventScroll: true });
    else input.current?.focus({ preventScroll: true });
  }, [listOpen, previewActive]);
  useEffect(() => {
    if (previewActive && previewVisible && !busy)
      returnButton.current?.focus({ preventScroll: true });
  }, [previewActive, previewVisible, busy]);
  async function visit(index: number, results = hits, keyword = query) {
    const hit = results[index];
    if (!hit || working.current) return;
    working.current = true;
    setBusy(true);
    setError('');
    setSelected(index);
    setPreview({ query: keyword, hits: results });
    returnScrollTop.current = resultsContainer.current?.scrollTop ?? 0;
    input.current?.blur();
    showPreview();
    try {
      await reader.goToSearchHit(hit);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  function returnToList() {
    showList();
    requestAnimationFrame(() => {
      resultsContainer.current?.scrollTo({ top: returnScrollTop.current });
    });
  }
  async function finish() {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    try {
      await close();
      setSelected(-1);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  useEffect(() => {
    const keyword = query.trim();
    if (!keyword || (!listOpen && !previewActive)) return;
    let active = true;
    const failed = (reason: unknown) => {
      if (!active) return;
      setError(errorMessage(reason));
      setStatus('error');
    };
    const timer = setTimeout(() => {
      void reader
        .search(
          keyword,
          (next, done) => {
            if (!active) return;
            setHits((old) => [...old, ...next]);
            setStatus(done ? 'done' : 'searching');
          },
          failed,
        )
        .catch(failed);
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
      reader.cancelSearch();
    };
  }, [reader, query, submission, listOpen, previewActive]);
  function changeQuery(value: string) {
    reader.cancelSearch();
    setQuery(value);
    setHits([]);
    setError('');
    setStatus(value.trim() ? 'searching' : 'idle');
  }
  const groups = new Map<string | null, ReaderSearchHit[]>();
  for (const hit of hits) {
    const group = groups.get(hit.chapterHref) ?? [];
    group.push(hit);
    groups.set(hit.chapterHref, group);
  }
  return (
    <>
      <aside
        aria-label="书内搜索"
        hidden={!listOpen}
        className="reader-panel reader-search-panel absolute inset-0 z-10 md:left-auto"
      >
        <div className="reader-search-header">
          <button
            className="reader-search-handle"
            aria-label="收起搜索"
            onClick={() => void finish()}
            disabled={busy}
            tabIndex={-1}
          >
            <span />
          </button>
          <form
            className="reader-search-field"
            role="search"
            onSubmit={(event) => {
              event.preventDefault();
              if (!query.trim()) return;
              reader.cancelSearch();
              setHits([]);
              setStatus('searching');
              setSubmission((value) => value + 1);
              input.current?.blur();
            }}
          >
            <button
              type="submit"
              className="reader-search-icon"
              aria-label="搜索"
              disabled={!query.trim()}
            >
              <Search size={20} strokeWidth={1.8} />
            </button>
            <input
              ref={input}
              aria-label="书内搜索词"
              placeholder="搜索书中内容"
              value={query}
              maxLength={200}
              autoComplete="off"
              enterKeyHint="search"
              onChange={(event) => changeQuery(event.target.value)}
            />
            {query && (
              <button
                className="reader-search-clear"
                type="button"
                aria-label="清空搜索"
                onClick={() => {
                  changeQuery('');
                  input.current?.focus();
                }}
              >
                <CircleX size={18} />
              </button>
            )}
            <button
              type="button"
              className="reader-search-cancel"
              onClick={() => void finish()}
              disabled={busy}
            >
              取消
            </button>
          </form>
        </div>
        <div ref={resultsContainer} className="reader-search-results">
          <p
            role="status"
            className={
              status === 'searching' || (status === 'done' && !hits.length)
                ? 'reader-search-status'
                : 'sr-only'
            }
          >
            {status === 'searching'
              ? '正在搜索…'
              : status === 'done'
                ? hits.length
                  ? `${hits.length} 条结果`
                  : '未找到相关内容'
                : ''}
          </p>
          {error && (
            <p role="alert" className="reader-search-status">
              {error}
            </p>
          )}
          {[...groups].map(([href, results]) => (
            <section
              className="reader-search-group"
              key={href ?? 'body'}
              aria-label={chapter(href)}
            >
              <h3>{chapter(href)}</h3>
              <ul>
                {results.map((hit) => (
                  <li key={hit.id}>
                    <button
                      className="reader-search-result"
                      aria-current={
                        previewActive && previewHits[selected]?.id === hit.id
                          ? 'location'
                          : undefined
                      }
                      disabled={busy}
                      onClick={() => void visit(hits.indexOf(hit))}
                    >
                      {hit.before}
                      <mark>{hit.match}</mark>
                      {hit.after}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
          {hits.length >= 200 && (
            <p className="reader-search-status">最多显示 200 条，请缩小搜索范围</p>
          )}
        </div>
      </aside>
      {previewActive && previewVisible && (
        <>
          <div className="reader-search-preview-header" aria-label="搜索查看">
            <button
              ref={returnButton}
              aria-label="返回搜索结果"
              onClick={returnToList}
              disabled={busy}
            >
              <List size={21} strokeWidth={1.7} />
            </button>
            <div className="reader-search-preview-title">
              <p title={preview.query.trim()}>本书包含“{preview.query.trim()}”的结果</p>
              <span role="status">
                {busy ? '正在定位…' : `${selected + 1} / ${previewHits.length}`}
              </span>
            </div>
            <button
              aria-label="关闭搜索并返回原阅读位置"
              onClick={() => void finish()}
              disabled={busy}
            >
              <X size={20} />
            </button>
          </div>
          {error && (
            <p className="reader-search-preview-error" role="alert">
              {error}
            </p>
          )}
          <nav className="reader-search-preview-nav" aria-label="搜索结果导航">
            <button onClick={returnToList} disabled={busy}>
              <Search size={21} strokeWidth={1.7} />
              <span>搜索结果</span>
            </button>
            <button
              onClick={() => void visit(selected - 1, previewHits, preview.query)}
              disabled={busy || selected <= 0}
            >
              <ArrowLeft size={22} strokeWidth={1.7} />
              <span>上一个</span>
            </button>
            <button
              onClick={() => void visit(selected + 1, previewHits, preview.query)}
              disabled={busy || selected + 1 >= previewHits.length}
            >
              <ArrowRight size={22} strokeWidth={1.7} />
              <span>下一个结果</span>
            </button>
          </nav>
        </>
      )}
    </>
  );
}
