import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  dictionaryQueryLength,
  type WikipediaLookup,
  type WikipediaMode,
} from '@cubereader/shared';
import { ChevronLeft, ChevronRight, ExternalLink, X } from 'lucide-react';
import { api, ApiError, ConnectionError } from '../../api/client';

interface WikipediaRequest {
  query: string;
  mode: WikipediaMode;
  attempt: number;
}

type WikipediaResult = {
  request: WikipediaRequest;
} & ({ data: WikipediaLookup; error?: never } | { data?: never; error: string });

function wikipediaError(error: unknown): string {
  if (error instanceof ApiError && error.status === 401) return '登录已过期，请重新登录后查百科。';
  if (error instanceof ConnectionError) return '暂时无法连接百科，请稍后重试。';
  return '暂时无法查询维基百科，请稍后重试。';
}

function articleUrl(url: string, title: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' && parsed.hostname === 'zh.wikipedia.org') return parsed.href;
  } catch {
    // A title still gives us a same-source article link if the supplied URL is unusable.
  }
  return 'https://zh.wikipedia.org/zh-hans/' + encodeURIComponent(title.replaceAll(' ', '_'));
}

export function ReaderWikipedia({
  query,
  titleId,
  onBack,
  onClose,
}: {
  query: string;
  titleId: string;
  onBack: () => void;
  onClose: () => void;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [request, setRequest] = useState<WikipediaRequest>({ query, mode: 'lookup', attempt: 0 });
  const [result, setResult] = useState<WikipediaResult | null>(null);
  const current = result?.request === request ? result : null;
  const data = current?.data;
  const heading =
    data?.kind === 'article'
      ? (data.article.displayTitle ?? data.article.title)
      : request.mode === 'search'
        ? '相关条目'
        : request.query;
  const searchUrl =
    'https://zh.wikipedia.org/w/index.php?variant=zh-hans&uselang=zh-hans&search=' +
    encodeURIComponent(query);

  useLayoutEffect(() => {
    if (content.current) content.current.scrollTop = 0;
    title.current?.focus({ preventScroll: true });
  }, [request]);

  useEffect(() => {
    const controller = new AbortController();
    void api.wikipedia(request.query, request.mode, controller.signal).then(
      ({ data: response }) => {
        if (!controller.signal.aborted) setResult({ request, data: response });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setResult({ request, error: wikipediaError(error) });
      },
    );
    return () => controller.abort();
  }, [request]);

  function lookup(nextQuery: string, mode: WikipediaMode = 'lookup') {
    setRequest((previous) => ({ query: nextQuery, mode, attempt: previous.attempt + 1 }));
  }

  return (
    <div className="reader-dictionary-surface reader-wikipedia-surface">
      <header className="reader-wikipedia-header">
        <button type="button" className="reader-wikipedia-back" onClick={onBack}>
          <ChevronLeft size={16} aria-hidden="true" />
          返回词典
        </button>
        <h2
          ref={title}
          id={titleId}
          className="reader-dictionary-title reader-wikipedia-title"
          data-long={dictionaryQueryLength(heading) > 12}
          tabIndex={-1}
        >
          {heading}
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
      </header>
      <div
        ref={content}
        className="reader-dictionary-content reader-wikipedia-content"
        role="region"
        aria-label="百科内容"
        aria-busy={!current}
        tabIndex={0}
      >
        {current?.error ? (
          <div className="reader-dictionary-state">
            <p role="alert">{current.error}</p>
            <button
              type="button"
              className="reader-dictionary-retry"
              onClick={() => lookup(request.query, request.mode)}
            >
              重试
            </button>
          </div>
        ) : !data ? (
          <div className="reader-dictionary-state" role="status">
            <p>正在查询百科…</p>
          </div>
        ) : data.kind === 'article' ? (
          <>
            {data.article.redirectedFrom && (
              <p className="reader-wikipedia-redirect">
                “{data.article.redirectedFrom}”重定向至“{heading}”。
              </p>
            )}
            {data.article.extract ? (
              <div className="reader-wikipedia-extract">
                {data.article.extract.split(/\n{2,}/u).map((paragraph, index) => (
                  <p key={index}>{paragraph}</p>
                ))}
              </div>
            ) : (
              <p className="reader-wikipedia-hint">该词条暂时没有可显示的摘要。</p>
            )}
            <button
              type="button"
              className="reader-wikipedia-related"
              onClick={() => lookup(query, 'search')}
            >
              其他相关条目
              <ChevronRight size={15} aria-hidden="true" />
            </button>
            <footer className="reader-wikipedia-source">
              <p>中文维基百科 · 节选</p>
              <div className="reader-wikipedia-source-links">
                <a
                  href={articleUrl(data.article.url, data.article.title)}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  查看原词条
                  <ExternalLink size={13} aria-hidden="true" />
                </a>
                <a
                  href="https://creativecommons.org/licenses/by-sa/4.0/deed.zh"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  CC BY-SA 4.0
                </a>
              </div>
            </footer>
          </>
        ) : data.kind === 'choices' && data.choices.length ? (
          <>
            <p className="reader-wikipedia-hint">
              {data.reason === 'disambiguation'
                ? `“${data.query}”可能指：`
                : `与“${data.query}”相关的条目：`}
            </p>
            <ul className="reader-wikipedia-choices">
              {data.choices.map((choice) => (
                <li key={choice.title}>
                  <button type="button" onClick={() => lookup(choice.title)}>
                    <span>{choice.displayTitle ?? choice.title}</span>
                    <ChevronRight size={16} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
            <p className="reader-wikipedia-credit">中文维基百科</p>
          </>
        ) : (
          <div className="reader-dictionary-state">
            <p role="status">未找到对应的百科词条</p>
            <a
              className="reader-wikipedia-search"
              href={searchUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              在维基百科搜索
              <ExternalLink size={13} aria-hidden="true" />
            </a>
          </div>
        )}
      </div>
    </div>
  );
}
