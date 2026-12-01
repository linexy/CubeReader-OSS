import { useCallback, useEffect, useRef } from 'react';
import { database } from '../../app/services';
import { isAppUpdatePreparing, setPendingWork } from '../../pwa/pendingWork';
import { ReadingClock, recordReadingTime } from '../../local/ReadingTime';

/** Return a stable callback for genuine reader actions, including actions inside EPUB frames. */
export function useReadingTime(bookId: string, active: boolean) {
  const activity = useRef<(() => void) | null>(null);
  const markActivity = useCallback(() => activity.current?.(), []);
  useEffect(() => {
    if (!active) return;
    let pageHidden = false;
    const eligible = () =>
      !pageHidden && document.visibilityState === 'visible' && document.hasFocus();
    let clock = eligible() ? new ReadingClock(performance.now(), Date.now()) : null;
    const flush = () => {
      const span = clock?.flush(performance.now(), Date.now());
      if (!isAppUpdatePreparing() && span) {
        const pendingKey = 'reading-time:' + crypto.randomUUID();
        setPendingWork(pendingKey, true);
        void recordReadingTime(database, bookId, span)
          .catch(() => {
            // Reading must remain available if device storage is temporarily full.
          })
          .finally(() => {
            setPendingWork(pendingKey, false);
          });
      }
    };
    const refresh = () => {
      flush();
      if (!eligible()) clock = null;
      else clock ??= new ReadingClock(performance.now(), Date.now());
    };
    activity.current = () => {
      refresh();
      clock?.activity(performance.now());
    };
    const hide = () => {
      pageHidden = true;
      refresh();
    };
    const show = () => {
      pageHidden = false;
      refresh();
    };
    const timer = window.setInterval(refresh, 10_000);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('blur', refresh);
    window.addEventListener('focus', refresh);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', show);
    return () => {
      activity.current = null;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('blur', refresh);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', show);
      flush();
    };
  }, [bookId, active]);
  return markActivity;
}
