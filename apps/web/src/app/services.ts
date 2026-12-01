import { ReaderDatabase } from '../db/database';
import { LocalLibraryRepository } from '../db/repositories/LibraryRepository';
import { CoverRepository } from '../db/repositories/CoverRepository';
import { LibraryClientService } from '../api/LibraryClientService';
import { useUiStore } from '../stores/uiStore';
import { ApiError, ConnectionError } from '../api/client';
import { BookSourceRepository } from '../reader/BookSourceRepository';
import { DeviceStorage } from '../offline/DeviceStorage';
import { DownloadManager } from '../offline/DownloadManager';
import { setPendingWork } from '../pwa/pendingWork';
import { SyncClientService } from '../sync/SyncClientService';

export const database = new ReaderDatabase('ReaderLocalDB', (message) =>
  useUiStore.setState({ databaseError: message }),
);
export const libraryRepository = new LocalLibraryRepository(database);
export const coverRepository = new CoverRepository(database);
export const syncService = new SyncClientService(database, {
  status: (syncState, syncMessage) => useUiStore.setState({ syncState, syncMessage }),
  connected: () =>
    useUiStore.setState({
      connection: 'online',
      connectionMessage: null,
      lastSyncedAt: Date.now(),
    }),
  failed: (error) => {
    if (
      error instanceof ConnectionError ||
      (error instanceof ApiError && error.code === 'AUTH_REQUIRED')
    )
      libraryService.report(error);
  },
  canSend: () =>
    navigator.onLine &&
    !useUiStore.getState().updatePreparing &&
    !useUiStore.getState().databaseError,
});
export const libraryService = new LibraryClientService(libraryRepository, syncService);
export const bookSourceRepository = new BookSourceRepository(database);
export const deviceStorage = new DeviceStorage();
export const downloadManager = new DownloadManager(bookSourceRepository, deviceStorage, {
  canStart: () => {
    const state = useUiStore.getState();
    return state.connection === 'online' && !state.updatePreparing && !state.databaseError;
  },
  pending: setPendingWork,
  reportError: (error) => {
    if (
      error instanceof ConnectionError ||
      (error instanceof ApiError && error.code === 'AUTH_REQUIRED')
    )
      libraryService.report(error);
  },
});
