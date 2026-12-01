import { create } from 'zustand';
import type { AuthStatus } from '@cubereader/shared';

export interface UiState {
  librarySearch: string;
  connection: 'checking' | 'online' | 'offline' | 'auth-required' | 'error';
  connectionMessage: string | null;
  auth: AuthStatus | null;
  databaseError: string | null;
  shell: 'preparing' | 'ready' | 'unavailable';
  fonts: 'preparing' | 'ready' | 'unavailable';
  offlineMessage: string | null;
  updateAvailable: boolean;
  updatePreparing: boolean;
  updateMessage: string | null;
  syncState: 'idle' | 'syncing' | 'paused' | 'error';
  syncMessage: string | null;
  lastSyncedAt: number | null;
}
export const useUiStore = create<UiState>(() => ({
  librarySearch: '',
  connection: 'checking',
  connectionMessage: null,
  auth: null,
  databaseError: null,
  shell: 'preparing',
  fonts: 'preparing',
  offlineMessage: null,
  updateAvailable: false,
  updatePreparing: false,
  updateMessage: null,
  syncState: 'idle',
  syncMessage: null,
  lastSyncedAt: null,
}));
