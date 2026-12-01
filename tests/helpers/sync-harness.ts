/** Real-browser persistence/fault harness; emitted only by the reader-test build. */
import type { AnnotationPatch, AnnotationValue } from '../../packages/shared/src';
import { ReaderDatabase } from '../../apps/web/src/db/database';
import { LocalLibraryRepository } from '../../apps/web/src/db/repositories/LibraryRepository';
import { LocalAnnotationService } from '../../apps/web/src/local/LocalAnnotationService';
import { LocalReadingService } from '../../apps/web/src/local/LocalReadingService';
import { LocalSyncRepository } from '../../apps/web/src/sync/SyncRepository';
import { SyncLeaseManager } from '../../apps/web/src/sync/SyncLease';
import { SyncClientService } from '../../apps/web/src/sync/SyncClientService';
import { api } from '../../apps/web/src/api/client';

const clients = new Map<
  string,
  {
    db: ReaderDatabase;
    repo: LocalSyncRepository;
    leases: SyncLeaseManager;
    service: SyncClientService;
  }
>();
function client(name: string) {
  const value = clients.get(name);
  if (!value) throw new Error('Initialize the test client first');
  return value;
}
const syncHarness = {
  async init(name: string) {
    if (clients.has(name)) return;
    const db = new ReaderDatabase(name);
    await db.initialize();
    const library = new LocalLibraryRepository(db);
    if (!(await db.syncMeta.get('main'))?.bootstrapComplete)
      await library.installBootstrap((await api.bootstrap()).data, await library.context());
    clients.set(name, {
      db,
      repo: new LocalSyncRepository(db),
      leases: new SyncLeaseManager(db),
      service: new SyncClientService(db, {
        status: () => {},
        connected: () => {},
        failed: () => {},
        canSend: () => true,
        canBootstrap: () => true,
      }),
    });
  },
  async state(name: string) {
    const { db } = client(name);
    return db.transaction('r', db.tables, async () => ({
      meta: await db.syncMeta.get('main'),
      device: await db.device.toCollection().first(),
      reading: await db.readingStates.toArray(),
      readingTime: await db.readingTime.toArray(),
      annotations: await db.annotations.toArray(),
      intents: await db.mutations.toArray(),
      recoveries: await db.recoveryItems.toArray(),
      local: await db.localRecoveries.toArray(),
    }));
  },
  flush: (name: string) => client(name).service.connect(),
  async recordTime(name: string, bookId: string, durationMs: number) {
    const id = crypto.randomUUID();
    await client(name).db.readingTime.add({ id, bookId, durationMs, startedAt: Date.now() });
    return id;
  },
  progress(name: string, bookId: string, progress: number) {
    return new LocalReadingService(client(name).db).commitUserProgress({
      bookId,
      locator: {
        cfi: `epubcfi(/6/2!/4/2:${Math.round(progress * 100)})`,
        chapterHref: 'chapter.xhtml',
        sectionIndex: 0,
        progress,
      },
    });
  },
  create(name: string, value: Omit<AnnotationValue, 'id' | 'createdAt' | 'deletedAt'>) {
    return new LocalAnnotationService(client(name).db).create(value);
  },
  patch(name: string, id: string, patch: AnnotationPatch) {
    return new LocalAnnotationService(client(name).db).patch(id, patch);
  },
  delete: (name: string, id: string) => new LocalAnnotationService(client(name).db).delete(id),
  async sendWithoutAck(name: string) {
    const { leases, repo } = client(name);
    return leases.run(async (guard) => {
      const batch = await repo.prepare(guard);
      await api.sync(batch.request, guard.signal);
      return batch.request.mutations;
    });
  },
  async close(name: string) {
    const value = client(name);
    value.service.stop();
    value.db.close();
    clients.delete(name);
  },
  async interruptCommit(name: string, bookId: string) {
    const { db } = client(name);
    let entered!: () => void;
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    void db
      .transaction('rw', db.tables, async () => {
        await syncHarness.progress(name, bookId, 0.99);
        entered();
        await ReaderDatabase.waitFor(new Promise<void>(() => {}), 60_000);
      })
      .catch(() => {});
    return ready;
  },
  async interruptAck(name: string) {
    const { db, repo, leases } = client(name);
    let entered!: () => void;
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    void leases
      .run(async (guard) => {
        const batch = await repo.prepare(guard);
        const { data: response } = await api.sync(batch.request, guard.signal);
        const original = db.syncMeta.put.bind(db.syncMeta);
        db.syncMeta.put = (item, key) =>
          original(item, key).then((result) => {
            entered();
            return ReaderDatabase.waitFor(new Promise<void>(() => {}), 60_000).then(() => result);
          });
        await repo.apply(batch, response, guard);
      })
      .catch(() => {});
    return ready;
  },
  async takeLease(name: string) {
    const { db } = client(name);
    await db.transaction('rw', db.syncLease, async () => {
      const current = await db.syncLease.get('main');
      await db.syncLease.put({
        key: 'main',
        ownerId: crypto.randomUUID(),
        generation: (current?.generation ?? 0) + 1,
        renewedAt: Date.now(),
        expiresAt: 0,
      });
    });
  },
};
window.syncHarness = syncHarness;
declare global {
  interface Window {
    syncHarness: typeof syncHarness;
  }
}
