import { useEffect, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowLeft, ArrowUpRight, RefreshCw } from 'lucide-react';
import { bookSourceRepository, deviceStorage, downloadManager } from '../../app/services';
import { Button, errorMessage, formatBytes, Notice } from '../../components/ui';
import { fileProblemMessage } from '../../offline/files';
import { isDownloadRunning } from '../../offline/DownloadManager';
import {
  offlineEnvironmentMessage,
  prepareOfflineResources,
  verifyOfflineResources,
} from '../../pwa/register';
import { useUiStore } from '../../stores/uiStore';
import { DownloadActions } from './DownloadActions';

const accessTimeFormatter = new Intl.DateTimeFormat('zh-CN', {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
const accessTime = (time: number) =>
  time > 0 && Number.isFinite(time) ? accessTimeFormatter.format(time) : '尚未打开';

export function DownloadsPage() {
  const inventory = useLiveQuery(() => bookSourceRepository.downloads());
  const storage = useSyncExternalStore(deviceStorage.subscribe, deviceStorage.getSnapshot);
  const activity = useSyncExternalStore(downloadManager.subscribe, downloadManager.getSnapshot);
  const shell = useUiStore((s) => s.shell);
  const fonts = useUiStore((s) => s.fonts);
  const offlineMessage = useUiStore((s) => s.offlineMessage);
  const offlineUnavailable = offlineEnvironmentMessage();
  const updatePreparing = useUiStore((s) => s.updatePreparing);
  const connection = useUiStore((s) => s.connection);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('access');
  const [checking, setChecking] = useState(false);
  const [persisting, setPersisting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void deviceStorage.refresh();
    void verifyOfflineResources({ verifyBytes: false });
  }, []);
  async function check(repair = false) {
    setChecking(true);
    setError(null);
    try {
      if (repair) await prepareOfflineResources();
      await Promise.all([
        deviceStorage.refresh(),
        downloadManager.verifyDownloads(),
        // prepareOfflineResources already finishes with a full integrity check.
        repair ? Promise.resolve() : verifyOfflineResources(),
      ]);
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setChecking(false);
    }
  }
  const files = inventory?.files ?? [];
  type Entry = (typeof files)[number] & { hasFile: boolean };
  const entries = new Map<string, Entry>(
    files.map((file) => [file.bookId, { ...file, hasFile: true }]),
  );
  for (const [bookId, task] of activity.tasks) {
    if (!entries.has(bookId))
      entries.set(bookId, {
        bookId,
        book: task.book,
        title: task.book.title,
        size: task.book.fileSize,
        downloadedAt: 0,
        lastAccessedAt: 0,
        problem: null,
        hasFile: false,
      });
  }
  const needle = query.trim().toLocaleLowerCase();
  const visible = [...entries.values()]
    .filter((entry) =>
      `${entry.title} ${entry.book?.author ?? ''}`.toLocaleLowerCase().includes(needle),
    )
    .sort((a, b) => {
      const running =
        Number(isDownloadRunning(activity.tasks.get(b.bookId))) -
        Number(isDownloadRunning(activity.tasks.get(a.bookId)));
      return (
        running ||
        (sort === 'size'
          ? b.size - a.size
          : sort === 'download'
            ? b.downloadedAt - a.downloadedAt
            : b.lastAccessedAt - a.lastAccessedAt) ||
        a.title.localeCompare(b.title, 'zh-CN')
      );
    });
  const ready = shell === 'ready' && fonts === 'ready' && inventory?.meta?.bootstrapComplete;
  const complete = files.filter((file) => !file.problem).length;
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  return (
    <div className="mx-auto max-w-3xl">
      <Link to="/settings" className="back-link">
        <ArrowLeft size={16} />
        返回我的
      </Link>
      <div className="mt-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-[26px] font-semibold">下载与离线</h1>
          <p className="mt-2 text-sm leading-7 text-muted">将要读的书留在此设备，随时继续阅读。</p>
        </div>
        <Link to="/" className="button-secondary">
          去书架选书
          <ArrowUpRight size={15} />
        </Link>
      </div>
      <div className="mt-8 grid gap-y-7 border-b border-line pb-7 md:grid-cols-2 md:gap-x-10">
        <section
          aria-labelledby="offline-heading"
          className="border-b border-line pb-7 md:border-0 md:pb-0"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="offline-heading" className="text-base font-semibold">
              离线准备
            </h2>
            <Button
              variant="secondary"
              disabled={checking || activity.checking || updatePreparing}
              onClick={() => {
                void check();
              }}
            >
              <RefreshCw size={15} />
              {checking || activity.checking ? '正在检查…' : '重新检查'}
            </Button>
          </div>
          <dl className="mt-4 grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-3 text-sm">
            <dt className="text-muted">应用离线启动</dt>
            <dd>
              {shell === 'ready' ? '已准备好' : shell === 'preparing' ? '正在准备' : '暂不可用'}
            </dd>
            <dt className="text-muted">内置阅读字体</dt>
            <dd>
              {fonts === 'ready' ? '已缓存' : fonts === 'preparing' ? '正在准备' : '可用系统字体'}
            </dd>
            <dt className="text-muted">本机书架</dt>
            <dd>{inventory?.meta?.bootstrapComplete ? '已保存' : '需要连接服务器'}</dd>
          </dl>
          <p role="status" className="mt-4 text-sm leading-7 text-muted">
            {offlineMessage ??
              (ready
                ? '已准备好，下载完成的书可以断网重开。'
                : shell === 'ready' && inventory?.meta?.bootstrapComplete
                  ? '已下载的书可用系统字体阅读。内置字体尚未准备好。'
                  : '联网打开一次应用并完成下载后，才能断网重开。')}
          </p>
          {!offlineUnavailable && (shell !== 'ready' || fonts !== 'ready') && (
            <Button
              className="mt-4"
              variant="secondary"
              disabled={checking || updatePreparing || connection === 'offline'}
              onClick={() => {
                void check(true);
              }}
            >
              准备离线资源
            </Button>
          )}
          {(error || activity.checkError) && (
            <div className="mt-4">
              <Notice tone="error">{error ?? activity.checkError}</Notice>
            </div>
          )}
        </section>
        <section aria-labelledby="storage-heading">
          <h2 id="storage-heading" className="flex min-h-11 items-center text-base font-semibold">
            设备空间
          </h2>
          <dl className="mt-4 grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-3 text-sm">
            <dt className="text-muted">本地 EPUB</dt>
            <dd className="tabular-nums">{formatBytes(totalBytes)}</dd>
            <dt className="text-muted">本站已用空间</dt>
            <dd className="tabular-nums">
              {storage.usage === null ? '浏览器未提供' : formatBytes(storage.usage)}
            </dd>
            <dt className="text-muted">本站可用空间</dt>
            <dd className="tabular-nums">
              {storage.available === null ? '浏览器未提供' : `约 ${formatBytes(storage.available)}`}
            </dd>
            <dt className="text-muted">持久存储</dt>
            <dd>
              {storage.persistence === 'granted'
                ? '已获准'
                : storage.persistence === 'best-effort'
                  ? '浏览器可能回收'
                  : storage.persistence === 'unsupported'
                    ? '浏览器不支持'
                    : '尚未确认'}
            </dd>
          </dl>
          <p className="mt-4 text-sm leading-7 text-muted">
            容量为浏览器估算。删除本地下载可释放空间，笔记和阅读位置会保留。
          </p>
          {storage.checked &&
            storage.persistence !== 'granted' &&
            storage.persistence !== 'unsupported' && (
              <Button
                className="mt-4"
                variant="secondary"
                disabled={persisting}
                onClick={() => {
                  setPersisting(true);
                  void deviceStorage.requestPersistence().finally(() => setPersisting(false));
                }}
              >
                {persisting ? '正在申请…' : '申请持久存储'}
              </Button>
            )}
        </section>
      </div>
      <section aria-labelledby="downloads-heading" className="pt-7">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="downloads-heading" className="text-base font-semibold">
            此设备的下载
          </h2>
          <p className="text-sm tabular-nums text-muted">
            {inventory ? `完整下载 ${complete} 本` : '正在读取…'}
          </p>
        </div>
        {entries.size > 0 && (
          <div className="mt-5 flex flex-wrap gap-3">
            <input
              type="search"
              aria-label="搜索下载"
              placeholder="搜索书名或作者"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="input w-full flex-1 basis-40"
            />
            <select
              aria-label="下载排序"
              value={sort}
              onChange={(event) => setSort(event.target.value)}
              className="input max-w-full"
            >
              <option value="access">最近访问</option>
              <option value="size">文件从大到小</option>
              <option value="download">最近下载</option>
            </select>
          </div>
        )}
        {inventory && !visible.length && (
          <div className="py-10">
            <p className="font-medium">{needle ? '没有找到相关下载' : '还没有下载的书'}</p>
            <p className="mt-2 text-sm leading-7 text-muted">
              {needle
                ? '试试其他书名或作者。'
                : '在书籍详情中选择“下载到设备”，完成后会出现在这里。'}
            </p>
          </div>
        )}
        <ul className="mt-2 divide-y divide-line">
          {visible.map((entry) => {
            const activeBook = entry.book?.deletedAt === null ? entry.book : null;
            return (
              <li
                key={entry.bookId}
                data-testid="download-entry"
                className="grid min-w-0 gap-4 py-6 sm:grid-cols-[minmax(0,1fr)_minmax(220px,280px)] sm:gap-8"
              >
                <div className="min-w-0">
                  <h3 className="break-words text-base font-medium [overflow-wrap:anywhere]">
                    {activeBook ? (
                      <Link to={`/books/${entry.bookId}`} className="inline-block min-h-11 py-2">
                        {entry.title}
                      </Link>
                    ) : (
                      entry.title
                    )}
                  </h3>
                  {entry.book?.author && (
                    <p className="mt-1 break-words text-sm text-muted">{entry.book.author}</p>
                  )}
                  <p className="mt-2 text-sm tabular-nums text-muted">{formatBytes(entry.size)}</p>
                  {entry.hasFile && (
                    <p className="mt-1 text-xs text-muted">
                      最近访问：{accessTime(entry.lastAccessedAt)}
                    </p>
                  )}
                  {entry.problem ? (
                    <p className="mt-3 text-sm text-danger">{fileProblemMessage[entry.problem]}</p>
                  ) : (
                    entry.hasFile && (
                      <p className="mt-3 text-sm text-muted">
                        {activity.checking
                          ? '正在检查本地文件'
                          : ready && !activity.checkError
                            ? '可离线阅读'
                            : 'EPUB 已下载'}
                      </p>
                    )
                  )}
                  {activeBook && entry.hasFile && !entry.problem && (
                    <Link
                      to={`/read/${entry.bookId}`}
                      className="mt-1 inline-flex min-h-11 items-center text-sm text-accent"
                    >
                      开始阅读
                      <ArrowUpRight size={14} className="ml-1" />
                    </Link>
                  )}
                </div>
                <div className="sm:pt-2">
                  <DownloadActions
                    book={activeBook}
                    bookId={entry.bookId}
                    downloaded={entry.hasFile && !entry.problem}
                    hasFile={entry.hasFile}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
