import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { database } from '../../app/services';
import { ReaderNotebook } from '../reader/ReaderNotebook';
import { BookCover } from '../library/BookCover';
import { durationLabel } from '../settings/ReadingStats';
import { LegacyNotebookPage } from './LegacyNotebookPage';
import { summarizeNotebook } from '../../db/repositories/NotebookRepository';
export function NotebookPage() {
  const [params] = useSearchParams();
  if (params.get('tab') === 'drafts' || params.get('manage') === 'true')
    return <LegacyNotebookPage />;
  const bookId = params.get('book');
  if (bookId) return <SingleBookNotebookPage bookId={bookId} from={params.get('from')} />;
  return <NotebookOverviewPage />;
}

function SingleBookNotebookPage({ bookId, from }: { bookId: string; from: string | null }) {
  const navigate = useNavigate();
  const data = useLiveQuery(
    async () => ({
      book: await database.books.get(bookId),
      state: await database.readingStates.get(bookId),
    }),
    [bookId],
  );
  if (!data) return <p role="status">正在读取笔记…</p>;
  if (!data.book) return <LegacyNotebookPage />;
  const { book, state } = data;
  const back = from === 'shelf' ? '/' : '/notebook';
  return (
    <div className="standalone-notebook mx-auto max-w-2xl">
      <Link className="back-link mb-4" to={back}>
        <ArrowLeft size={18} />
        {back === '/' ? '返回书架' : '全部笔记'}
      </Link>
      <ReaderNotebook
        book={book}
        progress={state?.effective?.progress ?? 0}
        close={() => void navigate(back)}
        navigate={async (id) => {
          await navigate(`/read/${book.id}?annotation=${encodeURIComponent(id)}`);
        }}
      />
      <Link
        className="inline-flex min-h-11 items-center text-sm text-muted"
        to={`/notebook?book=${book.id}&manage=true`}
      >
        管理笔记与草稿
      </Link>
    </div>
  );
}

function NotebookOverviewPage() {
  const [query, setQuery] = useState('');
  const data = useLiveQuery(async () => ({
    books: await database.books.toArray(),
    notes: await database.annotations.toArray(),
    states: await database.readingStates.toArray(),
    time: await database.readingTime.toArray(),
  }));
  const summary = useMemo(() => (data ? summarizeNotebook(data) : null), [data]);
  if (!summary) return <p role="status">正在读取笔记…</p>;
  const needle = query.toLocaleLowerCase();
  const grouped = summary.grouped.filter((r) =>
    (r.book?.title ?? '已移除的书籍').toLocaleLowerCase().includes(needle),
  );
  return (
    <div className="all-notebooks mx-auto max-w-2xl">
      <Link to="/settings" className="back-link">
        <ArrowLeft size={18} />
        返回我的
      </Link>
      <header className="my-6">
        <h1 className="text-xl font-semibold">笔记</h1>
        <p className="mt-2 text-sm text-muted">
          {summary.noteCount} 个笔记 · 留在了 {summary.grouped.length} 本书上
        </p>
      </header>
      <input
        className="input mb-5 w-full"
        aria-label="搜索笔记书籍"
        placeholder="搜索书名"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="space-y-4">
        {grouped.map((row) => (
          <Link className="notebook-book" key={row.id} to={`/notebook?book=${row.id}`}>
            <div className="min-w-0">
              <p>
                <strong>{row.count}</strong> 个笔记
              </p>
              <h2>《{row.book?.title ?? '已移除的书籍'}》</h2>
              <small>
                {row.finished ? '已读完 · ' : ''}
                {durationLabel(row.time)}
              </small>
            </div>
            {row.book && (
              <div className="notebook-book-cover">
                <BookCover book={row.book} />
              </div>
            )}
          </Link>
        ))}
      </div>
      {!grouped.length && (
        <p className="py-14 text-center text-muted">{query ? '没有找到相关书籍' : '还没有笔记'}</p>
      )}
      <Link
        className="mt-5 inline-flex min-h-11 items-center text-sm text-muted"
        to="/notebook?manage=true"
      >
        管理笔记与草稿
      </Link>
    </div>
  );
}
