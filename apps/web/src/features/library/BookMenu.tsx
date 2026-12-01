import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { BookOpen, Download, Pencil, Trash2, X } from 'lucide-react';
import { TitleSchema, type Book } from '@cubereader/shared';
import { downloadManager, libraryService } from '../../app/services';
import { Button, errorMessage } from '../../components/ui';
import { useUiStore } from '../../stores/uiStore';
import { DownloadBook } from '../reader/DownloadBook';
import { setPendingWork } from '../../pwa/pendingWork';
import { downloadStatus, isDownloadRunning } from '../../offline/DownloadManager';

export function BookMenu({
  book,
  downloaded,
  children,
}: {
  book: Book;
  downloaded: boolean;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const origin = useRef({ x: 0, y: 0 });
  const held = useRef(false);
  const [mode, setMode] = useState<'menu' | 'title' | 'download' | 'delete'>('menu');
  const [title, setTitle] = useState(book.title);
  const [revision, setRevision] = useState(book.revision);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const online = useUiStore((s) => s.connection === 'online' && !s.updatePreparing);
  const downloads = useSyncExternalStore(downloadManager.subscribe, downloadManager.getSnapshot);
  const task = downloads.tasks.get(book.id);
  const downloading = isDownloadRunning(task);
  useEffect(() => {
    setRevision(book.revision);
  }, [book.revision]);
  useEffect(() => {
    if (downloading && mode === 'download') dialog.current?.close();
  }, [downloading, mode]);
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => () => cancel(), []);
  useEffect(() => {
    setPendingWork(`book-menu:${book.id}`, pending);
    return () => setPendingWork(`book-menu:${book.id}`, false);
  }, [book.id, pending]);
  const open = () => {
    cancel();
    setMode('menu');
    setError('');
    if (!dialog.current?.open) dialog.current?.showModal();
    dialog.current?.focus({ preventScroll: true });
  };
  return (
    <>
      <div className="relative">
        <div
          className="book-context-target"
          onContextMenu={(e) => {
            e.preventDefault();
            open();
          }}
          onKeyDown={(e) => {
            held.current = false;
            if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
              e.preventDefault();
              open();
            }
          }}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            held.current = false;
            origin.current = { x: e.clientX, y: e.clientY };
            timer.current = setTimeout(() => {
              held.current = true;
              open();
            }, 500);
          }}
          onPointerMove={(e) => {
            if (Math.hypot(e.clientX - origin.current.x, e.clientY - origin.current.y) > 10)
              cancel();
          }}
          onPointerUp={cancel}
          onPointerCancel={cancel}
          onPointerLeave={cancel}
          onClickCapture={(e) => {
            if (held.current) {
              e.preventDefault();
              e.stopPropagation();
              held.current = false;
            }
          }}
        >
          {children}
        </div>
        {downloading && (
          <button
            className="shelf-import-cancel"
            aria-label="取消下载"
            disabled={task?.status === 'cancelling'}
            onClick={() => downloadManager.cancel(book.id)}
          >
            <span>
              <X size={13} />
            </span>
          </button>
        )}
      </div>
      {downloading && task && (
        <div className="shelf-import-status" role="status">
          <svg
            viewBox="0 0 20 20"
            className={task.status === 'downloading' ? '' : 'shelf-import-spinner'}
            role="progressbar"
            aria-label="下载进度"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={task.status === 'downloading' ? task.progress : undefined}
          >
            <circle
              cx="10"
              cy="10"
              r="8"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              opacity=".25"
            />
            <circle
              cx="10"
              cy="10"
              r="8"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              pathLength="100"
              strokeDasharray={`${task.status === 'downloading' ? task.progress : 28} 100`}
              transform="rotate(-90 10 10)"
            />
          </svg>
          <span>{downloadStatus(task)}</span>
        </div>
      )}
      {task?.status === 'failed' && (
        <div className="mt-1 text-[11px] text-danger">
          <p role="alert">{task.error ?? '下载未完成'}</p>
          <button
            className="min-h-11 underline underline-offset-4 active:opacity-60"
            disabled={!online}
            onClick={() => downloadManager.start(book)}
          >
            重试下载
          </button>
        </div>
      )}
      <dialog
        ref={dialog}
        className="book-menu"
        tabIndex={-1}
        aria-label="书籍菜单"
        onClose={() => {
          held.current = false;
        }}
        onCancel={(e) => {
          if (pending) e.preventDefault();
        }}
        onClick={(e) => {
          if (e.target === dialog.current && !pending) dialog.current.close();
        }}
      >
        {mode === 'menu' ? (
          <div className="book-menu-actions">
            <button
              onClick={() => {
                setTitle(book.title);
                setRevision(book.revision);
                setMode('title');
              }}
            >
              <Pencil size={19} />
              编辑书名
            </button>
            <Link to={`/notebook?book=${book.id}&from=shelf`}>
              <BookOpen size={19} />
              查看笔记
            </Link>
            <button
              disabled={!downloaded && !online}
              onClick={() => {
                if (!downloaded && !downloading) {
                  downloadManager.start(book);
                  dialog.current?.close();
                } else setMode('download');
              }}
            >
              <Download size={19} />
              离线缓存
            </button>
            <button
              className="text-danger"
              onClick={() => {
                setRevision(book.revision);
                setError('');
                setMode('delete');
              }}
            >
              <Trash2 size={19} />
              删除
            </button>
          </div>
        ) : mode === 'download' ? (
          <DownloadBook book={book} />
        ) : mode === 'delete' ? (
          <div>
            {error && (
              <p role="alert" className="px-4 pb-3 text-sm text-danger">
                {error}
              </p>
            )}
            <div className="book-delete-actions">
              <button
                className="text-danger"
                disabled={pending || !online}
                title={!online ? '连接服务器后可删除书籍' : undefined}
                onClick={() => {
                  if (pending || !online) return;
                  setPending(true);
                  setError('');
                  void libraryService
                    .delete(book.id, revision)
                    .then(() => dialog.current?.close())
                    .catch((e) => setError(errorMessage(e)))
                    .finally(() => setPending(false));
                }}
              >
                {pending ? '正在删除…' : '删除'}
              </button>
              <button
                disabled={pending}
                onClick={() => {
                  setError('');
                  dialog.current?.close();
                }}
              >
                取消
              </button>
            </div>
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const parsed = TitleSchema.safeParse(title);
              if (!parsed.success) {
                setError(parsed.error.issues[0]?.message ?? '请输入书名');
                return;
              }
              setPending(true);
              setError('');
              void libraryService
                .update(book.id, {
                  baseRevision: revision,
                  title: parsed.data,
                  author: book.author,
                })
                .then(() => dialog.current?.close())
                .catch((e) => setError(errorMessage(e)))
                .finally(() => setPending(false));
            }}
          >
            <label className="field-label" htmlFor={`rename-${book.id}`}>
              书名
            </label>
            <input
              autoFocus
              id={`rename-${book.id}`}
              className="input w-full"
              value={title}
              maxLength={1024}
              required
              disabled={pending || !online}
              onChange={(e) => setTitle(e.target.value)}
            />
            {!online && <p className="mt-3 text-sm text-muted">连接服务器后可编辑书名</p>}
            {error && (
              <p role="alert" className="mt-3 text-sm text-danger">
                {error}
              </p>
            )}
            <div className="mt-5 flex gap-3">
              <Button disabled={pending || !online} type="submit">
                {pending ? '正在保存…' : '保存'}
              </Button>
              <Button
                variant="secondary"
                type="button"
                disabled={pending}
                onClick={() => setMode('menu')}
              >
                返回
              </Button>
            </div>
          </form>
        )}
      </dialog>
    </>
  );
}
