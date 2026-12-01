import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { useMutation } from '@tanstack/react-query';
import { Download, LogOut, RefreshCw } from 'lucide-react';
import { downloadManager, libraryRepository, libraryService } from '../../app/services';
import { Button, errorMessage, Notice } from '../../components/ui';
import { useUiStore } from '../../stores/uiStore';
import { loginHref } from '../auth/navigation';
import { exportDeviceRecords } from './exportDeviceRecords';

declare const __APP_VERSION__: string;

export function DevicePage() {
  const navigate = useNavigate();
  const summary = useLiveQuery(() => libraryRepository.deviceSummary());
  const auth = useUiStore((s) => s.auth);
  const connection = useUiStore((s) => s.connection);
  const shell = useUiStore((s) => s.shell);
  const fonts = useUiStore((s) => s.fonts);
  const offlineMessage = useUiStore((s) => s.offlineMessage);
  const syncState = useUiStore((s) => s.syncState);
  const syncMessage = useUiStore((s) => s.syncMessage);
  const lastSyncedAt = useUiStore((s) => s.lastSyncedAt);
  const [exportError, setExportError] = useState<string | null>(null);
  const refresh = useMutation({ mutationFn: () => libraryService.refresh() });
  const logout = useMutation({
    mutationFn: () => libraryService.logout(),
    onSuccess: () => navigate(loginHref('/'), { replace: true }),
  });
  return (
    <div className="mx-auto max-w-2xl">
      <h1 className="text-[26px] font-semibold">设备与连接</h1>
      <section className="mt-9 border-b border-line pb-8">
        <h2 className="text-base font-semibold">我的笔记</h2>
        <p className="mb-4 mt-2 text-sm leading-7 text-muted">
          查看此设备的划线、想法和未提交草稿，或导出全部笔记。
        </p>
        <Link to="/notebook" className="button-secondary">
          打开笔记本
        </Link>
      </section>
      <section className="mt-9 border-b border-line pb-8">
        <h2 className="text-base font-semibold">服务器连接</h2>
        <p className="mb-5 mt-2 text-sm leading-7 text-muted">
          {auth?.enabled === false
            ? '当前书库由部署者关闭了密码认证。'
            : connection === 'auth-required'
              ? '使用部署时设置的密码登录。'
              : connection === 'online'
                ? '书架已连接到服务器。'
                : '可以重试连接；此设备已保存的记录不会被清除。'}
        </p>
        {connection === 'auth-required' ? (
          <Link to={loginHref('/settings/device')} className="button-primary">
            登录书库
          </Link>
        ) : (
          <Button variant="secondary" onClick={() => refresh.mutate()} disabled={refresh.isPending}>
            <RefreshCw size={15} />
            {refresh.isPending ? '正在同步…' : '立即同步'}
          </Button>
        )}
        <p role="status" className="mt-3 text-sm leading-7 text-muted">
          {syncMessage ??
            (syncState === 'syncing'
              ? '正在同步笔记与阅读位置…'
              : summary?.pending
                ? `已保存到此设备，${summary.pending} 条记录待同步`
                : lastSyncedAt
                  ? '笔记与阅读位置已同步'
                  : '此设备的记录会在联网后同步')}
        </p>
        {summary?.meta?.pendingLogout && (
          <div className="mt-4">
            <Notice>已暂停联网，服务器会话待退出。恢复连接后会先完成退出。</Notice>
          </div>
        )}
      </section>
      <section className="border-b border-line py-8">
        <h2 className="text-base font-semibold">此设备</h2>
        <dl className="mt-5 grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-3 text-sm">
          <dt className="text-muted">已保存的书籍信息</dt>
          <dd className="tabular-nums">{summary?.books ?? 0} 本</dd>
          <dt className="text-muted">已下载的 EPUB</dt>
          <dd className="tabular-nums">{summary?.downloads ?? 0} 本</dd>
          <dt className="text-muted">离线启动</dt>
          <dd>
            {shell === 'ready' ? '已准备好' : shell === 'preparing' ? '正在准备' : '暂不可用'}
          </dd>
          <dt className="text-muted">待同步记录</dt>
          <dd className="tabular-nums">{summary?.pending ?? 0} 条</dd>
          <dt className="text-muted">内置阅读字体</dt>
          <dd>
            {fonts === 'ready'
              ? '已缓存，可离线使用'
              : fonts === 'preparing'
                ? '正在准备字体'
                : '缓存未就绪，可用系统字体'}
          </dd>
          <dt className="text-muted">未提交的笔记草稿</dt>
          <dd className="tabular-nums">{summary?.drafts ?? 0} 条</dd>
        </dl>
        {offlineMessage && (
          <p role="status" className="mt-4 text-sm leading-7 text-muted">
            {offlineMessage}
          </p>
        )}
        <p className="mt-5 text-sm leading-7 text-muted">
          离线启动准备好后，已下载的 EPUB
          可断网重开。内置字体的缓存状态单独显示，浏览器仍可能回收设备存储。
        </p>
        <Link to="/downloads" className="button-secondary mt-5 mr-3">
          管理下载
        </Link>
        <Button
          variant="secondary"
          className="mt-5"
          onClick={() => {
            setExportError(null);
            void exportDeviceRecords().catch((error) => setExportError(errorMessage(error)));
          }}
        >
          <Download size={15} />
          导出此设备记录
        </Button>
        {exportError && (
          <div className="mt-4">
            <Notice tone="error">{exportError}</Notice>
          </div>
        )}
      </section>
      {auth?.enabled && auth.authenticated && (
        <section className="border-b border-line py-8">
          <h2 className="text-base font-semibold">退出登录</h2>
          <p className="mt-2 text-sm leading-7 text-muted">
            只退出服务器会话，保留此设备的书架、下载和草稿。本地内容未加密，其他使用此浏览器的人仍可查看。
          </p>
          <Button
            variant="secondary"
            className="mt-5"
            onClick={() => {
              downloadManager.cancelAll();
              logout.mutate();
            }}
            disabled={logout.isPending}
          >
            <LogOut size={15} />
            {logout.isPending ? '正在退出…' : '退出登录'}
          </Button>
        </section>
      )}
      <p className="mt-8 text-xs text-muted">CubeReader {__APP_VERSION__} · 书库</p>
    </div>
  );
}
