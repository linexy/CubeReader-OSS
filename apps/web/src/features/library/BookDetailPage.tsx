import { DownloadBook } from '../reader/DownloadBook';
import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useMutation } from '@tanstack/react-query';
import { Link, useBlocker, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Check, Trash2 } from 'lucide-react';
import { AuthorSchema, TitleSchema, type Book } from '@cubereader/shared';
import { libraryRepository, libraryService } from '../../app/services';
import { ApiError } from '../../api/client';
import { Button, errorMessage, formatBytes, Notice } from '../../components/ui';
import { useUiStore } from '../../stores/uiStore';
import { setPendingWork } from '../../pwa/pendingWork';
import { BookCover } from './BookCover';

export function BookDetailPage() {
  const { id = '' } = useParams();
  const result = useLiveQuery(async () => ({ book: await libraryRepository.getBook(id) }), [id]);
  const connection = useUiStore((s) => s.connection);
  if (!result)
    return (
      <p role="status" className="py-12 text-muted">
        正在打开书籍…
      </p>
    );
  const { book } = result;
  if (!book || book.deletedAt !== null)
    return (
      <>
        <Link className="back-link" to="/">
          <ArrowLeft size={16} />
          返回书架
        </Link>
        <h1 className="mt-8 font-serif text-3xl">
          {connection === 'checking' ? '正在查找这本书…' : '这本书不在当前书架上'}
        </h1>
        <p className="mt-4 text-muted">可以返回书架，或连接服务器刷新书籍信息。</p>
      </>
    );
  return <BookEditor key={book.id} book={book} />;
}
function BookEditor({ book }: { book: Book }) {
  const [title, setTitle] = useState(book.title);
  const [author, setAuthor] = useState(book.author ?? '');
  const [revision, setRevision] = useState(book.revision);
  const [baseline, setBaseline] = useState({ title: book.title, author: book.author ?? '' });
  const [message, setMessage] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [deleteRevision, setDeleteRevision] = useState<number | null>(null);
  const connection = useUiStore((s) => s.connection);
  const updating = useUiStore((s) => s.updatePreparing);
  const navigate = useNavigate();
  const dirty = title !== baseline.title || author !== baseline.author;
  const online = connection === 'online' && !updating;
  const blocker = useBlocker(dirty);
  useEffect(() => {
    if (!dirty && book.revision !== revision) {
      setTitle(book.title);
      setAuthor(book.author ?? '');
      setBaseline({ title: book.title, author: book.author ?? '' });
      setRevision(book.revision);
    }
  }, [book.author, book.revision, book.title, dirty, revision]);
  useEffect(() => {
    setPendingWork(`book:${book.id}`, dirty);
    return () => setPendingWork(`book:${book.id}`, false);
  }, [book.id, dirty]);
  useEffect(() => {
    const handler = (event: BeforeUnloadEvent) => {
      if (dirty) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);
  const save = useMutation({
    mutationFn: async (baseRevision: number) => {
      setFieldError(null);
      setMessage(null);
      const t = TitleSchema.safeParse(title);
      const a = AuthorSchema.safeParse(author || null);
      if (!t.success || !a.success) {
        const text = !t.success
          ? t.error.issues[0]?.message
          : !a.success
            ? a.error.issues[0]?.message
            : '';
        setFieldError(text ?? '请检查书籍信息');
        throw new Error(text);
      }
      await libraryService.update(book.id, { baseRevision, title: t.data, author: a.data });
      const current = await libraryRepository.getBook(book.id);
      if (current) {
        setTitle(current.title);
        setAuthor(current.author ?? '');
        setBaseline({ title: current.title, author: current.author ?? '' });
        setRevision(current.revision);
      }
      setMessage('书籍信息已保存');
    },
  });
  const remove = useMutation({
    mutationFn: async () => {
      if (deleteRevision === null) return;
      await libraryService.delete(book.id, deleteRevision);
    },
    onSuccess: () => {
      void navigate('/');
    },
  });
  useEffect(() => {
    setPendingWork(`manage:${book.id}`, save.isPending || remove.isPending);
    return () => setPendingWork(`manage:${book.id}`, false);
  }, [book.id, save.isPending, remove.isPending]);
  const conflict = save.error instanceof ApiError && save.error.code === 'BOOK_REVISION_CONFLICT';
  function reset() {
    setTitle(book.title);
    setAuthor(book.author ?? '');
    setBaseline({ title: book.title, author: book.author ?? '' });
    setRevision(book.revision);
    setFieldError(null);
    save.reset();
  }
  return (
    <>
      <Link className="back-link" to="/">
        <ArrowLeft size={16} />
        返回书架
      </Link>
      {blocker.state === 'blocked' && (
        <div className="mt-4">
          <Notice>
            书籍信息尚未保存。
            <div className="mt-2 flex flex-wrap gap-3">
              <Button variant="secondary" onClick={() => blocker.reset()}>
                继续编辑
              </Button>
              <Button variant="secondary" onClick={() => blocker.proceed()}>
                放弃修改并离开
              </Button>
            </div>
          </Notice>
        </div>
      )}
      <div className="mt-8 grid gap-9 md:grid-cols-[170px_minmax(0,1fr)] lg:grid-cols-[205px_minmax(0,1fr)] lg:gap-12">
        <aside className="flex items-start gap-6 md:block">
          <div className="w-28 shrink-0 md:w-full">
            <BookCover book={book} large />
          </div>
          <div className="min-w-0 text-xs leading-7 text-muted md:mt-6">
            <p>{formatBytes(book.fileSize)} · EPUB</p>
            {book.language && <p>语言：{book.language}</p>}
            <p>加入于 {new Date(book.createdAt).toLocaleDateString('zh-CN')}</p>
            {book.publisher && <p className="break-words">{book.publisher}</p>}
          </div>
        </aside>
        <div className="min-w-0 max-w-xl">
          <p className="text-xs text-muted">书籍详情</p>
          <h1 className="mt-2 break-words text-[26px] font-semibold leading-snug">{book.title}</h1>
          <p className="mt-3 text-sm leading-7 text-muted">
            打开正文，继续阅读。阅读位置保存在此设备。
          </p>
          <Link className="button-primary mt-5" to={`/read/${book.id}`}>
            开始阅读
          </Link>
          <Link className="button-secondary ml-3 mt-5" to={`/notebook?book=${book.id}`}>
            本书笔记
          </Link>
          <DownloadBook book={book} />
          {!online && (
            <div className="mt-5">
              <Notice>连接服务器后可以修改或删除书籍。</Notice>
            </div>
          )}
          <form
            className="mt-8 space-y-5"
            onSubmit={(event) => {
              event.preventDefault();
              save.mutate(revision);
            }}
          >
            <div>
              <label htmlFor="book-title" className="field-label">
                书名
              </label>
              <input
                id="book-title"
                className="input w-full"
                value={title}
                maxLength={1024}
                onChange={(event) => setTitle(event.target.value)}
                disabled={!online || save.isPending || remove.isPending}
                required
                aria-invalid={Boolean(fieldError)}
              />
            </div>
            <div>
              <label htmlFor="book-author" className="field-label">
                作者
              </label>
              <input
                id="book-author"
                className="input w-full"
                value={author}
                maxLength={1024}
                placeholder="未提供作者"
                onChange={(event) => setAuthor(event.target.value)}
                disabled={!online || save.isPending || remove.isPending}
              />
            </div>
            {fieldError && (
              <p role="alert" className="text-sm text-danger">
                {fieldError}
              </p>
            )}
            {save.error && !fieldError && (
              <Notice tone="error">
                {errorMessage(save.error)}
                {conflict && (
                  <div className="mt-3 text-ink">
                    <p>服务器书名：{book.title}</p>
                    <p>服务器作者：{book.author || '未提供'}</p>
                    <Button
                      type="button"
                      variant="secondary"
                      className="mt-3"
                      onClick={() => {
                        setRevision(book.revision);
                        save.mutate(book.revision);
                      }}
                      disabled={!online}
                    >
                      保留输入，基于新版重试
                    </Button>
                  </div>
                )}
              </Notice>
            )}
            {message && (
              <Notice>
                <span className="flex items-center gap-2">
                  <Check size={16} />
                  {message}
                </span>
              </Notice>
            )}
            <div className="flex flex-wrap gap-3">
              <Button
                type="submit"
                disabled={!online || save.isPending || !dirty || remove.isPending}
              >
                {save.isPending ? '正在保存…' : '保存修改'}
              </Button>
              {dirty && (
                <Button type="button" variant="secondary" onClick={reset} disabled={save.isPending}>
                  放弃修改
                </Button>
              )}
            </div>
          </form>
          <div className="mt-10 border-t border-line pt-7">
            <h2 className="text-sm font-medium">从书架删除</h2>
            <p className="mt-2 text-sm leading-7 text-muted">
              删除服务器上的 EPUB 和封面。已有笔记与阅读位置会保留，重新导入相同文件可以恢复关联。
            </p>
            {deleteRevision === null ? (
              <Button
                variant="secondary"
                className="mt-4 !text-danger"
                disabled={!online || dirty || save.isPending}
                onClick={() => setDeleteRevision(book.revision)}
              >
                <Trash2 size={15} />
                删除书籍
              </Button>
            ) : (
              <div className="mt-4 rounded-lg bg-danger/5 p-4">
                <p className="text-sm text-danger">确定从书架删除《{book.title}》？</p>
                <div className="mt-4 flex flex-wrap gap-3">
                  <Button
                    variant="danger"
                    disabled={!online || remove.isPending}
                    onClick={() => remove.mutate()}
                  >
                    {remove.isPending ? '正在删除…' : '确认删除'}
                  </Button>
                  <Button
                    variant="secondary"
                    disabled={remove.isPending}
                    onClick={() => {
                      setDeleteRevision(null);
                      remove.reset();
                    }}
                  >
                    保留书籍
                  </Button>
                </div>
              </div>
            )}
            {remove.error && (
              <div className="mt-3">
                <Notice tone="error">{errorMessage(remove.error)}</Notice>
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
