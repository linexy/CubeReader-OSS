import { useState, useSyncExternalStore } from 'react';
import type { Book } from '@cubereader/shared';
import { Link, useLocation } from 'react-router-dom';
import { Button, errorMessage } from '../../components/ui';
import { downloadManager } from '../../app/services';
import { downloadStatus, isDownloadRunning } from '../../offline/DownloadManager';
import { useUiStore } from '../../stores/uiStore';
import { loginHref } from '../auth/navigation';

export function DownloadActions({
  book,
  bookId = book?.id ?? '',
  downloaded,
  hasFile,
}: {
  book: Book | null;
  bookId?: string;
  downloaded: boolean;
  hasFile: boolean;
}) {
  const location = useLocation();
  const state = useSyncExternalStore(downloadManager.subscribe, downloadManager.getSnapshot);
  const task = state.tasks.get(bookId);
  const removing = state.removing.has(bookId);
  const connection = useUiStore((s) => s.connection);
  const canDownload = useUiStore(
    (s) => s.connection === 'online' && !s.updatePreparing && !s.databaseError,
  );
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = isDownloadRunning(task);
  async function remove() {
    setError(null);
    try {
      await downloadManager.removeDownload(bookId);
      setConfirm(false);
    } catch (error) {
      setError(errorMessage(error));
    }
  }
  return (
    <div className="min-w-0 space-y-3">
      {task && (
        <div className="space-y-2">
          <p role="status" className="text-sm text-muted">
            {downloadStatus(task)}
          </p>
          {task.status === 'downloading' && (
            <progress
              aria-label="下载进度"
              value={task.progress}
              max={100}
              className="block h-1.5 w-full max-w-64 accent-action"
            />
          )}
        </div>
      )}
      {confirm ? (
        <div role="group" aria-label="删除此设备下载" className="space-y-3">
          <p className="text-sm leading-7 text-muted">
            只移除此设备的 EPUB，笔记和阅读位置会保留。
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="danger"
              disabled={removing}
              onClick={() => {
                void remove();
              }}
            >
              {removing ? '正在删除…' : '确认删除本地下载'}
            </Button>
            <Button variant="secondary" disabled={removing} onClick={() => setConfirm(false)}>
              取消
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {running ? (
            <Button
              variant="secondary"
              disabled={task?.status === 'cancelling'}
              onClick={() => downloadManager.cancel(bookId)}
            >
              取消下载
            </Button>
          ) : book?.deletedAt === null && (!downloaded || task?.status === 'failed') ? (
            <Button
              variant="secondary"
              disabled={!canDownload || removing}
              title={!canDownload ? '连接服务器后下载' : undefined}
              onClick={() => {
                setError(null);
                downloadManager.start(book);
              }}
            >
              {task?.status === 'failed' ? '重试下载' : hasFile ? '重新下载' : '下载到设备'}
            </Button>
          ) : null}
          {hasFile && !running && (
            <Button variant="secondary" disabled={removing} onClick={() => setConfirm(true)}>
              删除本地下载
            </Button>
          )}
          {!running && !hasFile && task && (
            <Button variant="secondary" onClick={() => downloadManager.dismiss(bookId)}>
              移除任务
            </Button>
          )}
        </div>
      )}
      {(task?.error || error) && (
        <p role="alert" className="text-sm leading-7 text-danger">
          {error ?? task?.error}
          {connection === 'auth-required' && (
            <Link
              className="ml-2 inline-block min-h-11 text-accent underline underline-offset-4"
              to={loginHref(location.pathname + location.search + location.hash)}
            >
              前往登录
            </Link>
          )}
        </p>
      )}
    </div>
  );
}
