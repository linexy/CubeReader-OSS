import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Link } from 'react-router-dom';
import { Check } from 'lucide-react';
import type { Book } from '@cubereader/shared';
import { database } from '../../app/services';
import { Button, errorMessage } from '../../components/ui';
import { BookCover } from '../library/BookCover';
import { durationLabel } from '../settings/ReadingStats';
import { totalReadingTime } from '../../local/ReadingTime';

export function ReaderCompletion({
  book,
  saving,
  finish,
  back,
}: {
  book: Book;
  saving: boolean;
  finish: () => Promise<void>;
  back: () => void;
}) {
  const region = useRef<HTMLElement>(null);
  useEffect(() => {
    region.current?.focus({ preventScroll: true });
  }, []);
  const data = useLiveQuery(async () => {
    const [state, time, notes] = await Promise.all([
      database.readingStates.get(book.id),
      database.readingTime.where('bookId').equals(book.id).toArray(),
      database.annotations.where('bookId').equals(book.id).toArray(),
    ]);
    return {
      finishedAt: state?.effective?.finishedAt,
      duration: totalReadingTime(time),
      days: new Set(time.map((row) => new Date(row.startedAt).toLocaleDateString())).size,
      notes: notes.filter((row) => row.effective?.deletedAt === null).length,
    };
  }, [book.id]);
  const [error, setError] = useState<string | null>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const completed = data?.finishedAt !== undefined;
  const date = completed ? new Date(data.finishedAt!) : null;
  return (
    <section
      ref={region}
      tabIndex={-1}
      className="reader-completion focus:outline-none"
      aria-label="本书阅读总结"
      data-testid="reader-completion"
      onTouchStart={(event) => {
        const point = event.touches[0];
        touch.current =
          point && !(event.target as Element).closest('button,a')
            ? { x: point.clientX, y: point.clientY }
            : null;
      }}
      onTouchEnd={(event) => {
        const point = event.changedTouches[0];
        const start = touch.current;
        touch.current = null;
        if (
          point &&
          start &&
          point.clientX - start.x > 60 &&
          Math.abs(point.clientY - start.y) < 35 &&
          !saving
        )
          back();
      }}
    >
      <div className="reader-completion-inner">
        <div className="reader-completion-cover">
          <BookCover book={book} eager />
        </div>
        <h2>{book.title}</h2>
        {book.author && <p className="reader-completion-author">{book.author}</p>}
        <p className="reader-completion-label">
          {completed ? (
            <>
              <Check size={16} />
              已读完
            </>
          ) : (
            '全书完'
          )}
        </p>
        {completed && data && date ? (
          <>
            <p className="reader-completion-date">
              <time dateTime={date.toISOString()}>
                {date.getFullYear()} 年 {date.getMonth() + 1} 月 {date.getDate()} 日
              </time>
              读完
            </p>
            <dl className="reader-completion-stats">
              <div>
                <dt>阅读时长</dt>
                <dd>{data.duration < 60_000 ? '不足 1 分钟' : durationLabel(data.duration)}</dd>
              </div>
              <div>
                <dt>阅读天数</dt>
                <dd>
                  {data.days}
                  <small> 天</small>
                </dd>
              </div>
              <div>
                <dt>笔记</dt>
                <dd>
                  {data.notes}
                  <small> 条</small>
                </dd>
              </div>
            </dl>
            <Link to="/" className="reader-completion-shelf">
              返回书架
            </Link>
          </>
        ) : (
          <Button
            className="reader-completion-finish"
            disabled={saving}
            onClick={() => {
              setError(null);
              void finish().catch((reason) => setError(errorMessage(reason)));
            }}
          >
            {saving ? '正在保存…' : '标记读完'}
          </Button>
        )}
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
        <div className="reader-completion-actions">
          <button onClick={back} disabled={saving}>
            返回正文
          </button>
          {completed && <Link to={`/notebook?book=${book.id}`}>查看笔记</Link>}
        </div>
      </div>
    </section>
  );
}
