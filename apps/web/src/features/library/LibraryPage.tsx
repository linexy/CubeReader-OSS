import { useEffect, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link, useOutletContext, useSearchParams } from 'react-router-dom';
import type { LibraryOutletContext } from '../../app/App';
import { BookOpen, Check, ChevronLeft, ChevronRight, CirclePlus, Upload } from 'lucide-react';
import { libraryService } from '../../app/services';
import { Button, errorMessage, Notice } from '../../components/ui';
import { useUiStore } from '../../stores/uiStore';
import { setPendingWork } from '../../pwa/pendingWork';
import { ApiError } from '../../api/client';
import { BookMenu } from './BookMenu';
import { BookCover } from './BookCover';
import { ImportingBook, useImportPreview } from './ImportingBook';

const PAGE_SIZE = 40;
export function LibraryPage() {
  const { libraryView: view } = useOutletContext<LibraryOutletContext>();
  const search = useUiStore((s) => s.librarySearch);
  const [params, setParams] = useSearchParams();
  const recent = params.get('view') === 'recent';
  const [pagination, setPagination] = useState({ key: '', index: 0 });
  const [progress, setProgress] = useState(0);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  const connection = useUiStore((s) => s.connection);
  const updating = useUiStore((s) => s.updatePreparing);
  const online = connection === 'online' && !updating;
  const upload = useMutation({
    mutationFn: async (file: File) => {
      setFeedback(null);
      setProgress(0);
      abort.current = new AbortController();
      return libraryService.upload(file, setProgress, abort.current.signal);
    },
    onSuccess: () => {
      useUiStore.setState({ librarySearch: '' });
      setPagination({ key: '', index: 0 });
      if (recent) setParams({});
    },
  });
  const preview = useImportPreview(upload.variables);
  useEffect(() => {
    setPendingWork('upload', upload.isPending);
    return () => setPendingWork('upload', false);
  }, [upload.isPending]);
  useEffect(() => () => abort.current?.abort(), []);
  function pick(file: File | undefined) {
    if (!file || upload.isPending) return;
    if (!online) {
      setFeedback('连接服务器后才能导入书籍');
      return;
    }
    if (!/\.epub$/i.test(file.name)) {
      setFeedback('请选择 .epub 格式的文件');
      return;
    }
    upload.mutate(file);
  }
  const all = view?.books ?? [];
  const books = all
    .filter(
      (row) =>
        (!recent || row.lastReadAt !== null) &&
        (row.book.title + '\n' + (row.book.author ?? ''))
          .toLocaleLowerCase()
          .includes(search.trim().toLocaleLowerCase()),
    )
    .sort((a, b) => (b.lastReadAt ?? b.book.createdAt) - (a.lastReadAt ?? a.book.createdAt));
  const pageKey = JSON.stringify([search, recent]);
  const maxPage = Math.max(0, Math.ceil(books.length / PAGE_SIZE) - 1);
  const currentPage = pagination.key === pageKey ? Math.min(pagination.index, maxPage) : 0;
  const shown = books.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
  const duplicateId =
    upload.error instanceof ApiError &&
    upload.error.code === 'BOOK_EXISTS' &&
    upload.error.details &&
    typeof upload.error.details === 'object' &&
    'bookId' in upload.error.details &&
    typeof upload.error.details.bookId === 'string'
      ? upload.error.details.bookId
      : null;
  return (
    <div
      className="relative min-h-[65vh]"
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        if (event.dataTransfer.files.length > 1) {
          setFeedback('每次请选择一本 EPUB');
          return;
        }
        pick(event.dataTransfer.files[0]);
      }}
    >
      {dragging && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-lg border-2 border-dashed border-accent bg-paper/95 text-xl font-medium">
          松开以导入 EPUB
        </div>
      )}
      <header className="library-heading flex items-center justify-between gap-3">
        <h1 className="library-title flex min-h-11 min-w-0 items-center gap-3 text-[17px] font-semibold md:items-baseline md:font-serif md:text-[22px]">
          <span className="md:hidden">{recent ? '最近阅读' : '书架'}</span>
          <span className="hidden md:inline">{recent ? '最近阅读' : '我的书架'}</span>
          <span className="hidden text-xs font-normal tabular-nums text-muted md:inline md:text-sm">
            {recent ? all.filter((row) => row.lastReadAt !== null).length : all.length} 本
          </span>
        </h1>
        <div className="flex items-center gap-5">
          <input
            ref={input}
            type="file"
            accept=".epub,application/epub+zip"
            aria-label="选择 EPUB 文件"
            className="sr-only"
            onChange={(event) => {
              pick(event.target.files?.[0]);
              event.target.value = '';
            }}
            disabled={!online || upload.isPending}
          />
          <Button
            variant="secondary"
            aria-label="导入 EPUB"
            title={online ? '导入 EPUB' : '连接服务器后可以导入'}
            className="!gap-1 !bg-transparent !px-0 !text-xs md:!min-h-9 md:!gap-2 md:!bg-shelf md:!px-5 md:!py-1"
            onClick={() => input.current?.click()}
            disabled={!online || upload.isPending}
          >
            <CirclePlus size={19} strokeWidth={1.7} />
            <span className="md:hidden">导入</span>
            <span className="hidden md:inline">导入 EPUB</span>
          </Button>
        </div>
      </header>
      <div className="space-y-3">
        {upload.error &&
          !(upload.error instanceof DOMException && upload.error.name === 'AbortError') && (
            <Notice tone="error">
              {errorMessage(upload.error)}
              {duplicateId && (
                <Link className="ml-3 underline underline-offset-4" to={'/books/' + duplicateId}>
                  查看书籍
                </Link>
              )}
              {!duplicateId && upload.variables && (
                <button
                  className="ml-3 min-h-11 text-accent underline underline-offset-4"
                  disabled={!online}
                  onClick={() => pick(upload.variables)}
                >
                  重试导入
                </button>
              )}
            </Notice>
          )}
        {feedback && (
          <Notice>
            <span className="flex items-center gap-2">{feedback}</span>
          </Notice>
        )}
      </div>
      {!view ? (
        <p role="status" className="py-20 text-center text-muted">
          正在读取此设备的书架…
        </p>
      ) : books.length || upload.isPending ? (
        <>
          <div className="shelf-grid mt-2 md:mt-8" data-testid="book-grid">
            {upload.isPending && upload.variables && (
              <ImportingBook
                key={upload.submittedAt}
                file={upload.variables}
                preview={preview}
                progress={progress}
                cancel={() => abort.current?.abort()}
              />
            )}
            {shown.map(({ book, finishedAt, downloaded }, index) => (
              <article key={book.id} className="min-w-0">
                <BookMenu book={book} downloaded={downloaded}>
                  <Link
                    to={'/read/' + book.id}
                    aria-label={'查看《' + book.title + '》'}
                    title={book.title}
                    className="group block"
                  >
                    <div className="relative">
                      <BookCover
                        book={book}
                        eager={index < 12}
                        previewUrl={upload.data?.id === book.id ? preview?.url : null}
                      />
                      {finishedAt !== null && (
                        <span className="absolute right-0 top-0 bg-action px-1.5 py-0.5 text-[10px] text-white">
                          读完
                        </span>
                      )}
                    </div>
                    <h2 className="mt-2.5 line-clamp-1 break-all text-[13px] font-normal leading-[1.65] md:mt-3 md:line-clamp-2 md:text-[14px] md:leading-[19px] md:text-muted">
                      {downloaded && (
                        <span className="shelf-download-mark" role="img" aria-label="已下载">
                          <Check aria-hidden="true" />
                        </span>
                      )}
                      {book.title}
                    </h2>
                  </Link>
                </BookMenu>
              </article>
            ))}
          </div>
          {maxPage > 0 && (
            <nav
              className="mt-10 flex items-center justify-between border-t border-line pt-4"
              aria-label="书架分页"
            >
              <Button
                variant="secondary"
                disabled={currentPage === 0}
                onClick={() => setPagination({ key: pageKey, index: currentPage - 1 })}
              >
                <ChevronLeft size={16} />
                上一页
              </Button>
              <span className="text-sm tabular-nums text-muted">
                {currentPage + 1} / {maxPage + 1}
              </span>
              <Button
                variant="secondary"
                disabled={currentPage === maxPage}
                onClick={() => setPagination({ key: pageKey, index: currentPage + 1 })}
              >
                下一页
                <ChevronRight size={16} />
              </Button>
            </nav>
          )}
        </>
      ) : (
        <div className="flex min-h-[330px] items-start gap-5 py-16 md:min-h-[390px] md:gap-7">
          <BookOpen size={34} strokeWidth={1.25} className="mt-1 shrink-0 text-muted" />
          <div>
            <h2 className="text-xl font-semibold">
              {search ? '没有找到这本书' : recent ? '还没有阅读记录' : '书架还是空的'}
            </h2>
            <p className="mt-3 max-w-sm text-sm leading-7 text-muted">
              {search
                ? '换一个书名或作者试试。'
                : recent
                  ? '之后的阅读位置会显示在这里。'
                  : view.meta?.bootstrapComplete
                    ? '导入一本 EPUB，或把文件拖放到这里。'
                    : '首次使用需要连接服务器。书架准备好后，断网也能查看已保存的书籍信息。'}
            </p>
            {!search && !recent && (
              <Button
                variant="secondary"
                className="mt-5"
                disabled={!online || upload.isPending}
                onClick={() => input.current?.click()}
              >
                <Upload size={16} />
                选择第一本书
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
