import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Link, useBlocker, useSearchParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { database } from '../../app/services';
import { Button, Notice } from '../../components/ui';
import { Notebook } from './Notebook';

export function LegacyNotebookPage() {
  const [params, setParams] = useSearchParams();
  const bookId = params.get('book') || undefined;
  const books = useLiveQuery(() => database.books.toArray(), []);
  const [protectedWork, setProtectedWork] = useState(false);
  const blocker = useBlocker(protectedWork);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (protectedWork) event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [protectedWork]);
  return (
    <div className="mx-auto max-w-2xl">
      <Link to={bookId ? `/notebook?book=${bookId}` : '/notebook'} className="back-link">
        <ArrowLeft size={16} />
        {bookId ? '返回本书笔记' : '全部笔记'}
      </Link>
      <div className="mb-6 mt-5 flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-[26px] font-semibold">我的笔记</h1>
        <select
          className="input max-w-full sm:max-w-xs"
          aria-label="笔记范围"
          value={bookId ?? ''}
          disabled={protectedWork}
          onChange={(event) =>
            setParams(
              event.target.value
                ? { book: event.target.value, manage: 'true' }
                : { manage: 'true' },
            )
          }
        >
          <option value="">全部书籍</option>
          {bookId && !books?.some((book) => book.id === bookId) && (
            <option value={bookId}>已移除的书籍</option>
          )}
          {books?.map((book) => (
            <option key={book.id} value={book.id}>
              {book.title}
              {book.deletedAt === null ? '' : '（已移除）'}
            </option>
          ))}
        </select>
      </div>
      {blocker.state === 'blocked' && (
        <div className="mb-5">
          <Notice>
            草稿尚未保存，请重试保存或复制文字后再离开。
            <div className="mt-2">
              <Button variant="secondary" onClick={() => blocker.reset()}>
                返回编辑
              </Button>
            </div>
          </Notice>
        </div>
      )}
      <Notebook
        key={bookId ?? 'all'}
        {...(bookId ? { bookId } : {})}
        onProtectionChange={setProtectedWork}
      />
    </div>
  );
}
