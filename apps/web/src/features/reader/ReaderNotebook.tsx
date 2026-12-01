import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { MessageCircle, Underline } from 'lucide-react';
import type { Book } from '@cubereader/shared';
import { database } from '../../app/services';
import { NotebookRepository, type NotebookEntry } from '../../db/repositories/NotebookRepository';
import { errorMessage } from '../../components/ui';
import { BookCover } from '../library/BookCover';
import { ReadingSyncStatus } from './ReadingSyncStatus';

const repository = new NotebookRepository(database);

export function ReaderNotebook({
  book,
  progress,
  close,
  navigate,
}: {
  book: Book;
  progress: number;
  close: () => void;
  navigate: (id: string) => Promise<void>;
}) {
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    root.current?.focus({ preventScroll: true });
  }, []);
  const result = useLiveQuery(
    () =>
      repository
        .view(book.id)
        .then((view) => ({ view, error: null }))
        .catch((error: unknown) => ({ view: null, error: errorMessage(error) })),
    [book.id],
  );
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);
  const notes = result?.view?.entries.filter((entry) => entry.value.deletedAt === null) ?? [];
  const chapters = new Map<string, { label: string; entries: NotebookEntry[] }>();
  for (const entry of notes) {
    const key = entry.value.chapterHref ?? '';
    if (!chapters.has(key))
      chapters.set(key, { label: entry.anchor?.chapterLabel ?? '章节笔记', entries: [] });
    chapters.get(key)!.entries.push(entry);
  }
  async function go(id: string) {
    setPending(true);
    setMessage('');
    try {
      await navigate(id);
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setPending(false);
    }
  }
  return (
    <aside
      ref={root}
      tabIndex={-1}
      className="reader-notebook"
      aria-label="本书笔记"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          close();
        }
      }}
    >
      <button className="reader-sheet-handle" aria-label="收起笔记面板" onClick={close}>
        <span aria-hidden="true" />
      </button>
      <header className="reader-notebook-summary">
        <div className="min-w-0 flex-1">
          <h2>{book.title}</h2>
          <p>
            已读到{Math.round(progress * 100)}%{result?.view ? ` · 共${notes.length}条笔记` : ''}
          </p>
          <p role="status">
            <ReadingSyncStatus bookId={book.id} />
          </p>
        </div>
        <div className="reader-notebook-cover">
          <BookCover book={book} />
        </div>
      </header>
      <div className="reader-notebook-scroll">
        {!result ? (
          <p role="status" className="py-10 text-center text-sm text-muted">
            正在读取笔记…
          </p>
        ) : !result.view ? (
          <p role="alert">无法读取笔记：{result.error}</p>
        ) : !notes.length ? (
          <p className="py-16 text-center text-sm text-muted">还没有笔记</p>
        ) : (
          [...chapters].map(([key, chapter]) => (
            <section key={key} aria-label={chapter.label}>
              <h3>{chapter.label}</h3>
              {chapter.entries.map(({ value, anchor, syncIssue }) => (
                <article key={value.id} data-testid="notebook-entry">
                  <button
                    className="reader-notebook-note"
                    disabled={pending}
                    aria-label={`前往原文：${value.quoteExact}`}
                    onClick={() => void go(value.id)}
                  >
                    <span className="reader-notebook-icon" aria-hidden="true">
                      {value.note ? <MessageCircle size={14} /> : <Underline size={14} />}
                    </span>
                    <span className="min-w-0">
                      <span className="reader-notebook-text">{value.note || value.quoteExact}</span>
                      {value.note && (
                        <span className="reader-notebook-quote">{value.quoteExact}</span>
                      )}
                      {syncIssue && <span className="reader-notebook-quote">{syncIssue}</span>}
                      {(anchor?.result.status === 'error' ||
                        anchor?.result.status === 'orphaned') && (
                        <span className="reader-notebook-quote">原文位置暂时无法定位</span>
                      )}
                    </span>
                  </button>
                </article>
              ))}
            </section>
          ))
        )}
      </div>
      <footer className="reader-notebook-footer">
        {message && <p role="status">{message}</p>}
        <button
          disabled={!notes.length || pending}
          onClick={() => {
            const text = [
              book.title,
              ...[...chapters.values()].map((chapter) =>
                [
                  chapter.label,
                  ...chapter.entries.map(({ value }) =>
                    [value.note, value.quoteExact].filter(Boolean).join('\n'),
                  ),
                ].join('\n\n'),
              ),
            ].join('\n\n');
            void Promise.resolve()
              .then(() => {
                if (!navigator.clipboard?.writeText)
                  throw new Error('当前环境不支持直接复制，请在 HTTPS 下重试。');
                return navigator.clipboard.writeText(text);
              })
              .then(() => setMessage('已复制全部笔记。'))
              .catch((error) => setMessage(errorMessage(error)));
          }}
        >
          复制全部笔记{result?.view ? ` · ${notes.length}` : ''}
        </button>
      </footer>
    </aside>
  );
}
