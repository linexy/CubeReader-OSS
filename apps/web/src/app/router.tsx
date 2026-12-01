import { createBrowserRouter, Link } from 'react-router-dom';
import { App } from './App';
import { LibraryPage } from '../features/library/LibraryPage';
import { loadReaderRoute } from './readerRoute';

export const router = createBrowserRouter([
  {
    element: <App />,
    errorElement: (
      <div className="mx-auto max-w-lg px-6 py-20">
        <h1 className="font-serif text-3xl">页面暂时无法打开</h1>
        <p className="mt-4 text-muted">本地记录会保留。请重新打开书架。</p>
        <a href="/" className="button-primary mt-5 inline-flex">
          返回书架
        </a>
      </div>
    ),
    children: [
      {
        path: '/login',
        lazy: async () => ({ Component: (await import('../features/auth/LoginPage')).LoginPage }),
      },
      { path: '/', element: <LibraryPage /> },
      {
        path: '/books/:id',
        lazy: async () => ({
          Component: (await import('../features/library/BookDetailPage')).BookDetailPage,
        }),
      },
      {
        path: '/read/:id',
        lazy: async () => ({ Component: (await loadReaderRoute()).ReaderPage }),
      },
      {
        path: '/settings/device',
        lazy: async () => ({
          Component: (await import('../features/settings/DevicePage')).DevicePage,
        }),
      },
      {
        path: '/settings',
        lazy: async () => ({
          Component: (await import('../features/settings/SettingsPage')).SettingsPage,
        }),
      },
      {
        path: '/notebook',
        lazy: async () => ({
          Component: (await import('../features/notebook/NotebookPage')).NotebookPage,
        }),
      },
      {
        path: '/downloads',
        lazy: async () => ({
          Component: (await import('../features/downloads/DownloadsPage')).DownloadsPage,
        }),
      },
      {
        path: '*',
        element: (
          <>
            <p className="text-sm text-muted">404</p>
            <h1 className="mt-3 font-serif text-3xl">这一页不在书架里</h1>
            <Link to="/" className="button-primary mt-6 inline-flex">
              返回书架
            </Link>
          </>
        ),
      },
    ],
  },
]);
