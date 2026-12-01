import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { ReaderDatabase } from '../../apps/web/src/db/database';
import { LocalLibraryRepository } from '../../apps/web/src/db/repositories/LibraryRepository';
import { LibraryClientService } from '../../apps/web/src/api/LibraryClientService';
import { api, ApiError, ConnectionError } from '../../apps/web/src/api/client';
import { useUiStore } from '../../apps/web/src/stores/uiStore';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useUiStore.setState(useUiStore.getInitialState(), true);
});

it('does not let a late refresh failure replace an offline logout or clear its durable intent', async () => {
  vi.stubGlobal('navigator', { onLine: true });
  const db = new ReaderDatabase('connection-test-' + crypto.randomUUID());
  try {
    await db.initialize();
    const service = new LibraryClientService(new LocalLibraryRepository(db));
    let rejectStatus!: (error: unknown) => void;
    const status = vi.spyOn(api.auth, 'status').mockImplementation(
      () =>
        new Promise((_, reject) => {
          rejectStatus = reject;
        }),
    );
    vi.spyOn(api.auth, 'logout').mockRejectedValue(new ConnectionError());
    const refreshing = service.refresh();
    await vi.waitFor(() => expect(status).toHaveBeenCalledOnce());
    await service.logout();
    const expectedMessage = useUiStore.getState().connectionMessage;
    rejectStatus(new ApiError('Expired old request', 'AUTH_REQUIRED', 401, null, null));
    await refreshing;
    expect(useUiStore.getState().connection).toBe('offline');
    expect(useUiStore.getState().connectionMessage).toBe(expectedMessage);
    expect((await db.syncMeta.get('main'))?.pendingLogout).toBe(true);
  } finally {
    db.close();
    await db.delete();
  }
});
