import { useLiveQuery } from 'dexie-react-hooks';
import { database } from '../../app/services';
import { useUiStore } from '../../stores/uiStore';

export function ReadingSyncStatus({ bookId }: { bookId: string }) {
  const connection = useUiStore((state) => state.connection);
  const syncState = useUiStore((state) => state.syncState);
  const status = useLiveQuery(async () => {
    const [pending, state] = await Promise.all([
      database.mutations.where('[entityType+entityId]').equals(['reading_state', bookId]).count(),
      database.readingStates.get(bookId),
    ]);
    return { pending, saved: !!state?.effective, confirmed: !!state?.canonical };
  }, [bookId]);
  return (
    <span>
      {status?.pending
        ? connection === 'online'
          ? '位置已保存到此设备，待同步'
          : '位置已保存到此设备，待联网同步'
        : status?.confirmed
          ? syncState === 'error'
            ? '上次位置已同步，连接待重试'
            : '位置已同步'
          : status?.saved
            ? '位置已保存到此设备'
            : '阅读已就绪'}
    </span>
  );
}
