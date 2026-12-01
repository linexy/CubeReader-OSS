import { scheduleIdleTask } from './idle';

type ReaderPageModule = typeof import('../features/reader/ReaderPage');
let loading: Promise<ReaderPageModule> | undefined;

export function loadReaderRoute(): Promise<ReaderPageModule> {
  loading ??= import('../features/reader/ReaderPage').catch((error: unknown) => {
    loading = undefined;
    throw error;
  });
  return loading;
}

/** Warm the reader after the shelf is visible; a failed prefetch remains retryable. */
export function scheduleReaderPreload(): () => void {
  return scheduleIdleTask(() => {
    void loadReaderRoute().catch(() => {});
  });
}
