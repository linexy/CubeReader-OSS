import { useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import type { Book } from '@cubereader/shared';
import { database, downloadManager } from '../../app/services';
import { fileProblem, fileProblemMessage, hasCompleteDownload } from '../../offline/files';
import { useUiStore } from '../../stores/uiStore';
import { DownloadActions } from '../downloads/DownloadActions';
export function DownloadBook({ book }: { book: Book }) {
  const file = useLiveQuery(() => database.bookFiles.get(book.id), [book.id]);
  const meta = useLiveQuery(() => database.syncMeta.get('main'));
  const check = useSyncExternalStore(downloadManager.subscribe, downloadManager.getSnapshot);
  const shell = useUiStore((s) => s.shell);
  const fonts = useUiStore((s) => s.fonts);
  const downloaded = hasCompleteDownload(book, file);
  const problem = file ? fileProblem(book, file) : null;
  const ready =
    downloaded &&
    meta?.bootstrapComplete &&
    shell === 'ready' &&
    fonts === 'ready' &&
    !check.checking &&
    !check.checkError;
  return (
    <div className="mt-5 space-y-3">
      {downloaded && (
        <p className="text-sm leading-7 text-muted">
          {check.checking
            ? '正在检查本地文件'
            : ready
              ? '可离线阅读'
              : 'EPUB 已下载到此设备，离线环境尚未全部就绪。'}
        </p>
      )}
      {problem && (
        <p role="status" className="text-sm text-danger">
          {fileProblemMessage[problem]}
        </p>
      )}
      <DownloadActions book={book} downloaded={downloaded} hasFile={!!file} />
      <Link to="/downloads" className="inline-flex min-h-11 items-center text-sm text-accent">
        管理下载
      </Link>
    </div>
  );
}
