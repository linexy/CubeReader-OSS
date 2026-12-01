import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, Outlet, useLocation } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { useShallow } from 'zustand/react/shallow';
import { BookOpen, LibraryBig, UserRound } from 'lucide-react';
import { Brand, Button, errorMessage, Notice } from '../components/ui';
import {
  coverRepository,
  database,
  downloadManager,
  libraryRepository,
  libraryService,
  syncService,
} from './services';
import { useUiStore } from '../stores/uiStore';
import {
  registerServiceWorker,
  requestAppUpdate,
  scheduleOfflineResourceVerification,
  verifyOfflineResources,
} from '../pwa/register';
import { exportDeviceRecords } from '../features/settings/exportDeviceRecords';
import { LibrarySearch } from '../features/library/LibrarySearch';
import { restoreAppChrome, setChromeColor } from '../pwa/chrome';
import { loginHref } from '../features/auth/navigation';
import { scheduleIdleTask } from './idle';
import { scheduleReaderPreload } from './readerRoute';

export type LibraryOutletContext = {
  libraryView: Awaited<ReturnType<typeof libraryRepository.libraryView>> | undefined;
};

const nav = [
  { to: '/?view=recent', label: '最近阅读', icon: BookOpen },
  { to: '/', label: '书架', icon: LibraryBig },
  { to: '/settings', label: '我的', icon: UserRound },
];
export function App() {
  const [ready, setReady] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const state = useUiStore(
    useShallow((s) => ({
      connection: s.connection,
      connectionMessage: s.connectionMessage,
      databaseError: s.databaseError,
      updateAvailable: s.updateAvailable,
      updatePreparing: s.updatePreparing,
      updateMessage: s.updateMessage,
    })),
  );
  const location = useLocation();
  const scrollContainer = useRef<HTMLDivElement>(null);
  const inReader = location.pathname.startsWith('/read/');
  const lastLibraryView = useRef<
    Awaited<ReturnType<typeof libraryRepository.libraryView>> | undefined
  >(undefined);
  // Keep the live shelf snapshot across route changes, but pause heavy bookFiles queries while reading.
  const liveLibraryView = useLiveQuery(
    () => (ready && !inReader ? libraryRepository.libraryView() : undefined),
    [ready, inReader],
  );
  if (liveLibraryView !== undefined) lastLibraryView.current = liveLibraryView;
  const libraryView = liveLibraryView ?? lastLibraryView.current;
  const outletContext = useMemo<LibraryOutletContext>(() => ({ libraryView }), [libraryView]);
  const hasLocalLibrary = useLiveQuery(
    async () =>
      ready ? Boolean((await database.syncMeta.get('main'))?.bootstrapComplete) : undefined,
    [ready],
  );
  const canMaintainDownloads =
    ready &&
    libraryView !== undefined &&
    !state.databaseError &&
    !state.updatePreparing &&
    !location.pathname.startsWith('/read/') &&
    location.pathname !== '/login';
  useEffect(() => {
    scrollContainer.current?.scrollTo(0, 0);
  }, [location.key]);
  const currentNav =
    location.pathname.startsWith('/settings') ||
    ['/notebook', '/downloads'].includes(location.pathname)
      ? '/settings'
      : location.pathname === '/' && new URLSearchParams(location.search).get('view') === 'recent'
        ? '/?view=recent'
        : '/';
  useEffect(() => {
    if (location.pathname.startsWith('/read/')) return;
    const scheme = window.matchMedia('(prefers-color-scheme: dark)');
    const updateThemeColor = () => {
      if (location.pathname === '/login') {
        setChromeColor('#f8f8fa', false);
      } else if (location.pathname === '/settings' && !scheme.matches) {
        const color = getComputedStyle(document.documentElement)
          .getPropertyValue('--color-personal-canvas')
          .trim();
        setChromeColor(color, false);
      } else restoreAppChrome();
    };
    updateThemeColor();
    scheme.addEventListener('change', updateThemeColor);
    return () => scheme.removeEventListener('change', updateThemeColor);
  }, [location.pathname]);
  useEffect(() => {
    let alive = true;
    void registerServiceWorker();
    void database
      .initialize()
      .then(() => {
        if (!alive) return;
        setReady(true);
        syncService.start();
        void libraryService.refresh();
        void verifyOfflineResources({ verifyBytes: false });
      })
      .catch((error) =>
        useUiStore.setState({
          databaseError:
            '本地数据无法打开：' + errorMessage(error) + '。请关闭旧页面后重试，现有数据会保留。',
        }),
      );
    const online = () => {
      void libraryService.refresh();
      void verifyOfflineResources({ verifyBytes: false });
    };
    const offline = () =>
      useUiStore.setState({
        connection: 'offline',
        connectionMessage: '当前已离线，正在显示此设备保存的书架',
      });
    const visible = () => {
      if (document.visibilityState === 'visible' && database.isOpen()) {
        void libraryService.refresh();
        void verifyOfflineResources({ verifyBytes: false });
      }
    };
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    document.addEventListener('visibilitychange', visible);
    return () => {
      alive = false;
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offline);
      document.removeEventListener('visibilitychange', visible);
      syncService.stop();
    };
  }, []);
  useEffect(() => {
    if (
      state.connection === 'offline' ||
      state.connection === 'auth-required' ||
      state.databaseError
    )
      downloadManager.cancelAll();
  }, [state.connection, state.databaseError]);
  useEffect(() => {
    let cancelPrune = () => {};
    let cancelResources = () => {};
    let cancelPreload = () => {};
    const maintain = () => {
      downloadManager.cancelScheduledVerification();
      cancelPrune();
      cancelResources();
      cancelPreload();
      if (!canMaintainDownloads || document.visibilityState !== 'visible') return;
      // The manager yields past the shelf's first paint and between changed EPUBs.
      downloadManager.scheduleVerification();
      cancelResources = scheduleOfflineResourceVerification();
      cancelPreload = scheduleReaderPreload();
      cancelPrune = scheduleIdleTask(() => {
        void coverRepository.prune().catch(() => {});
      }, 1000);
    };
    maintain();
    document.addEventListener('visibilitychange', maintain);
    return () => {
      document.removeEventListener('visibilitychange', maintain);
      downloadManager.cancelScheduledVerification();
      cancelPrune();
      cancelResources();
      cancelPreload();
    };
  }, [canMaintainDownloads]);
  if (
    ready &&
    !state.databaseError &&
    location.pathname !== '/login' &&
    state.connection === 'auth-required' &&
    hasLocalLibrary === false
  )
    return <Navigate to={loginHref(location.pathname + location.search + location.hash)} replace />;
  if (location.pathname === '/login' && !state.databaseError)
    return (
      <>
        <main id="main-content" className="login-screen" inert={state.updatePreparing}>
          {ready ? (
            <Outlet context={outletContext} />
          ) : (
            <p role="status" className="text-sm text-muted">
              正在打开书库…
            </p>
          )}
        </main>
        {state.updatePreparing && <UpdatePreparingNotice />}
      </>
    );
  if (location.pathname.startsWith('/read/') && ready && !state.databaseError)
    return (
      <>
        <main id="main-content" className="reader-main" inert={state.updatePreparing}>
          <Outlet context={outletContext} />
        </main>
        {state.updatePreparing && <UpdatePreparingNotice />}
      </>
    );
  return (
    <>
      <div
        className="app-shell"
        inert={state.updatePreparing}
        data-library={location.pathname === '/'}
        data-personal={location.pathname === '/settings'}
      >
        <a href="#main-content" className="skip-link">
          跳到主要内容
        </a>
        <div className="app-scroll" ref={scrollContainer}>
          <header className={`app-header ${location.pathname === '/' ? '' : 'hidden md:block'}`}>
            <div className="app-header-content shell-width flex min-h-[72px] items-center gap-7 md:min-h-[72px] md:gap-8">
              <Link
                to="/"
                aria-label="CubeReader 书架"
                className="hidden shrink-0 md:block [&>span>span:first-child]:size-8 [&_[lang=en]]:text-[19px]"
              >
                <Brand />
              </Link>
              {location.pathname === '/' && <LibrarySearch />}
              <nav
                aria-label="主导航"
                className="desktop-nav ml-auto hidden shrink-0 items-center gap-4 text-sm md:flex"
              >
                {nav.map(({ to, label, icon: Icon }) => (
                  <Link
                    key={to}
                    to={to}
                    aria-current={currentNav === to ? 'page' : undefined}
                    className={
                      'flex min-h-11 items-center gap-2 whitespace-nowrap ' +
                      (currentNav === to ? 'font-medium text-ink' : 'text-muted')
                    }
                  >
                    {to === '/settings' && <Icon size={19} strokeWidth={1.6} />}
                    {label}
                  </Link>
                ))}
              </nav>
            </div>
          </header>
          <main
            id="main-content"
            className="app-content shell-width pb-28 pt-3 md:pb-14 md:pt-[54px]"
          >
            {state.connectionMessage &&
              state.connection !== 'auth-required' &&
              location.pathname !== '/' && (
                <div className="mb-5">
                  <Notice>
                    {state.connectionMessage}
                    {(state.connection === 'error' || state.connection === 'offline') && (
                      <button
                        className="ml-3 min-h-11 text-accent underline underline-offset-4"
                        onClick={() => {
                          void libraryService.refresh();
                        }}
                      >
                        重试连接
                      </button>
                    )}
                  </Notice>
                </div>
              )}
            {state.updateAvailable && (
              <div className="mb-5">
                <Notice>
                  <div className="flex flex-wrap items-center gap-3">
                    <span>有更新，保存后重载。</span>
                    <Button
                      variant="secondary"
                      onClick={requestAppUpdate}
                      disabled={state.updatePreparing}
                    >
                      {state.updatePreparing ? '正在检查其他页面…' : '更新应用'}
                    </Button>
                  </div>
                  {state.updateMessage && <p className="mt-2">{state.updateMessage}</p>}
                </Notice>
              </div>
            )}
            {state.databaseError ? (
              <section>
                <h1 className="text-2xl font-semibold">本地数据需要检查</h1>
                <div className="mt-5">
                  <Notice tone="error">{state.databaseError}</Notice>
                </div>
                <div className="mt-5 flex flex-wrap gap-3">
                  <Button onClick={() => window.location.reload()}>重新打开</Button>
                  <Button
                    variant="secondary"
                    onClick={() => {
                      void exportDeviceRecords().catch((error) =>
                        setExportError(errorMessage(error)),
                      );
                    }}
                  >
                    导出可读取记录
                  </Button>
                </div>
                {exportError && (
                  <p role="alert" className="mt-4 text-sm text-danger">
                    {exportError}
                  </p>
                )}
              </section>
            ) : ready ? (
              <Outlet context={outletContext} />
            ) : (
              <p role="status" className="py-20 text-muted">
                正在打开你的书架…
              </p>
            )}
          </main>
        </div>
        <nav className="mobile-nav md:hidden" aria-label="移动导航">
          {nav.map(({ to, label, icon: Icon }) => (
            <Link
              key={to}
              to={to}
              aria-current={currentNav === to ? 'page' : undefined}
              className={
                'flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] ' +
                (currentNav === to ? 'font-medium text-accent' : 'text-muted')
              }
            >
              <Icon size={25} strokeWidth={currentNav === to ? 2 : 1.6} />
              {label}
            </Link>
          ))}
        </nav>
      </div>
      {state.updatePreparing && <UpdatePreparingNotice />}
    </>
  );
}

function UpdatePreparingNotice() {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-label="准备应用更新"
      className="m-auto rounded-lg border border-line bg-paper px-5 py-3 text-sm text-ink backdrop:bg-black/10"
      onCancel={(event) => event.preventDefault()}
    >
      <p role="status">正在准备更新…</p>
    </dialog>
  );
}
