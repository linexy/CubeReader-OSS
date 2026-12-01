import { syncReadingTime } from './ReadingTimeSync';
import { type ReadingTimeRequest, type ReadingTimeResponse } from '@cubereader/shared';
import { liveQuery, type Subscription } from 'dexie';
import { type SyncRequest, type SyncResponse, type BootstrapResponse } from '@cubereader/shared';
import type { ReaderDatabase } from '../db/database';
import { StaleResponseError, SyncHistoryError } from '../db/repositories/LibraryRepository';
import { api, ApiError, ConnectionError } from '../api/client';
import { canApplyUpdate, isAppUpdatePreparing } from '../pwa/pendingWork';
import { LocalSyncRepository } from './SyncRepository';
import { SyncLeaseManager, type LeaseGuard } from './SyncLease';

export interface SyncTransport {
  readingTime?(request: ReadingTimeRequest, signal: AbortSignal): Promise<ReadingTimeResponse>;
  bootstrap(): Promise<BootstrapResponse>;
  sync(request: SyncRequest, signal: AbortSignal): Promise<SyncResponse>;
}
const transport: SyncTransport = {
  readingTime: async (request, signal) => (await api.readingTime(request, signal)).data,
  bootstrap: async () => (await api.bootstrap()).data,
  sync: async (request, signal) => (await api.sync(request, signal)).data,
};
export interface SyncCallbacks {
  status(state: 'idle' | 'syncing' | 'paused' | 'error', message: string | null): void;
  connected(): void;
  failed(error: unknown): void;
  canSend(): boolean;
  canBootstrap?(): boolean;
}
class LocalSavePendingError extends Error {
  constructor() {
    super('请先保存或复制尚未落盘的内容，再重新连接书库');
  }
}

/** Scheduling owns no editable entities; all durable work is delegated to Dexie transactions. */
export class SyncClientService {
  readonly repository: LocalSyncRepository;
  readonly leases: SyncLeaseManager;
  private running: Promise<void> | null = null;
  private subscription: Subscription | null = null;
  private periodic: ReturnType<typeof setInterval> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private annotationTimer: ReturnType<typeof setTimeout> | null = null;
  private progressTimer: ReturnType<typeof setTimeout> | null = null;
  private timerAt = Infinity;
  private authenticated = false;
  private activityGeneration = 0;
  private attempt = 0;
  private firstAnnotationAt: number | null = null;
  private lastAnnotationSignature = '';
  private lastIsolatedIds = new Set<string>();
  constructor(
    readonly db: ReaderDatabase,
    private readonly callbacks: SyncCallbacks,
    private readonly network: SyncTransport = transport,
  ) {
    this.repository = new LocalSyncRepository(db);
    this.leases = new SyncLeaseManager(db);
  }
  start(): void {
    if (this.subscription) return;
    this.subscription = liveQuery(async () => ({
      intents: await this.db.mutations.toArray(),
    })).subscribe({
      next: (value) => {
        const isolatedIds = new Set(
          value.intents.filter((intent) => intent.syncIssue).map((intent) => intent.id),
        );
        if ([...this.lastIsolatedIds].some((id) => !isolatedIds.has(id))) this.schedule(0);
        this.lastIsolatedIds = isolatedIds;
        const annotations = value.intents.filter(
          (i) => i.entityType === 'annotation' && i.status === 'queued' && !i.syncIssue,
        );
        const signature = JSON.stringify(annotations);
        const now = performance.now();
        if (signature !== this.lastAnnotationSignature) {
          this.lastAnnotationSignature = signature;
          if (this.annotationTimer) clearTimeout(this.annotationTimer);
          this.annotationTimer = null;
          if (annotations.length) {
            this.firstAnnotationAt ??= now;
            this.annotationTimer = setTimeout(
              () => {
                this.annotationTimer = null;
                this.firstAnnotationAt = null;
                this.schedule(0);
              },
              Math.min(1000, Math.max(0, this.firstAnnotationAt + 3000 - now)),
            );
          } else this.firstAnnotationAt = null;
        }
        if (value.intents.some((i) => i.entityType === 'reading_state' && i.status === 'queued')) {
          this.progressTimer ??= setTimeout(() => {
            this.progressTimer = null;
            this.schedule(0);
          }, 5000);
        } else {
          if (this.progressTimer) clearTimeout(this.progressTimer);
          this.progressTimer = null;
        }
      },
      error: (error) => this.callbacks.failed(error),
    });
    this.periodic = setInterval(() => this.schedule(0), 60_000);
  }
  stop(): void {
    this.pause();
    this.subscription?.unsubscribe();
    this.subscription = null;
    if (this.periodic) clearInterval(this.periodic);
    this.periodic = null;
  }
  pause(): void {
    this.authenticated = false;
    this.activityGeneration++;
    if (this.timer) clearTimeout(this.timer);
    if (this.annotationTimer) clearTimeout(this.annotationTimer);
    if (this.progressTimer) clearTimeout(this.progressTimer);
    this.annotationTimer = null;
    this.progressTimer = null;
    this.firstAnnotationAt = null;
    this.lastAnnotationSignature = '';
    this.lastIsolatedIds.clear();
    this.timer = null;
    this.timerAt = Infinity;
    this.callbacks.status('paused', '已保存到此设备，待联网或登录后同步');
  }
  async connect(): Promise<void> {
    this.authenticated = true;
    this.attempt = 0;
    if (this.running) await this.running.catch(() => {});
    if (!this.authenticated) return;
    return this.flush();
  }
  private schedule(delay: number): void {
    if (!this.authenticated) return;
    const at = performance.now() + delay;
    if (this.timer && this.timerAt <= at) return;
    if (this.timer) clearTimeout(this.timer);
    this.timerAt = at;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.timerAt = Infinity;
      if (this.running) {
        this.schedule(1000);
        return;
      }
      void this.flush().catch(() => {
        /* Failure is surfaced once by flush. */
      });
    }, delay);
  }
  flush(): Promise<void> {
    if (this.running) return this.running;
    if (!this.authenticated || !this.callbacks.canSend()) return Promise.resolve();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.timerAt = Infinity;
    const generation = this.activityGeneration;
    this.running = this.run(generation)
      .catch(async (error) => {
        if (generation !== this.activityGeneration) return;
        if (error instanceof StaleResponseError) {
          this.schedule(1000);
          return;
        }
        if (error instanceof SyncHistoryError) this.pause();
        else if (error instanceof ApiError && error.code === 'AUTH_REQUIRED') this.pause();
        else if (error instanceof ApiError && error.code === 'SYNC_PROTOCOL_UNSUPPORTED') {
          this.pause();
        } else if (
          error instanceof ConnectionError ||
          error instanceof LocalSavePendingError ||
          (error instanceof ApiError && error.status >= 500)
        )
          this.schedule(
            Math.min(60_000, 1000 * 2 ** Math.min(this.attempt++, 6)) *
              (0.85 + Math.random() * 0.3),
          );
        this.callbacks.status(
          'error',
          error instanceof Error ? error.message : '同步失败，本机内容已保留',
        );
        this.callbacks.failed(error);
        throw error;
      })
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }
  private async run(generation: number): Promise<void> {
    this.callbacks.status('syncing', null);
    const completed = await this.leases.run(async (guard) => {
      let meta = await this.db.syncMeta.get('main');
      if (!meta || meta.pendingLogout || !this.authenticated) throw new StaleResponseError();
      if (!meta.bootstrapComplete || meta.mode === 'upgrade_required')
        await this.bootstrap(guard, generation);
      else if (meta.mode === 'reconciling') throw new SyncHistoryError();
      let pullOnly = false;
      let rejected = false;
      for (let page = 0; page < 1000; page++) {
        this.assertActive(generation);
        const batch = await this.repository.prepare(guard, pullOnly);
        let response: SyncResponse;
        try {
          await guard.assert();
          response = await this.network.sync(batch.request, guard.signal);
        } catch (error) {
          if (error instanceof ApiError && error.code === 'SYNC_PROTOCOL_UNSUPPORTED')
            await this.db.transaction('rw', [this.db.syncMeta, this.db.syncLease], async () => {
              await guard.assert();
              const current = await this.db.syncMeta.get('main');
              if (
                current?.generation !== batch.context.generation ||
                current.syncEpoch !== batch.context.syncEpoch ||
                current.pendingLogout
              )
                throw new StaleResponseError();
              await this.db.syncMeta.update('main', { mode: 'upgrade_required' });
            });
          if (
            error instanceof ApiError &&
            ['SYNC_EPOCH_MISMATCH', 'SYNC_CURSOR_INVALID'].includes(error.code)
          )
            throw new SyncHistoryError();
          throw error;
        }

        this.assertActive(generation);
        await this.repository.apply(batch, response, guard);
        if (response.mutationResults.some((result) => result.status === 'rejected'))
          rejected = true;
        if (response.hasMore) {
          pullOnly = true;
          continue;
        }
        if (response.mutationResults.length < batch.request.mutations.length) {
          this.schedule(1000);
          break;
        }
        if (await this.repository.hasSendableMutations()) {
          pullOnly = false;
          continue;
        }
        break;
      }
      meta = await this.db.syncMeta.get('main');
      if (
        !this.authenticated ||
        generation !== this.activityGeneration ||
        meta?.mode !== 'ready' ||
        meta.pendingLogout
      )
        throw new StaleResponseError();
      if (this.network.readingTime)
        await syncReadingTime(this.db, this.network.readingTime.bind(this.network), guard, () =>
          this.assertActive(generation),
        );
      this.attempt = 0;
      this.callbacks.connected();
      if (rejected)
        this.callbacks.status(
          'error',
          '部分修改未能同步，书库已按服务器状态更新；请检查相关书籍或笔记。',
        );
      else this.callbacks.status('idle', await this.repository.issueMessage());
      return true;
    }, true);
    if (!completed) {
      this.schedule(1000);
      this.callbacks.status('paused', '其他页面正在同步');
    }
  }
  private assertSaved(): void {
    if (!(this.callbacks.canBootstrap?.() ?? canApplyUpdate())) throw new LocalSavePendingError();
  }
  private assertActive(generation: number): void {
    if (
      !this.authenticated ||
      generation !== this.activityGeneration ||
      !this.callbacks.canSend() ||
      isAppUpdatePreparing()
    )
      throw new StaleResponseError();
  }
  private async bootstrap(guard: LeaseGuard, generation: number): Promise<void> {
    await guard.assert();
    const context = await this.repository.library.context();
    this.assertActive(generation);
    const snapshot = await this.network.bootstrap();
    const assertCurrent = async () => {
      await guard.assert();
      const meta = await this.db.syncMeta.get('main');
      this.assertActive(generation);
      this.assertSaved();
      if (meta?.pendingLogout) throw new StaleResponseError();
    };
    // A compatible snapshot clears the protocol pause together with its merge, or not at all.
    await this.db.transaction('rw', this.db.tables, async () => {
      await this.repository.library.installBootstrap(snapshot, context, assertCurrent);
      await assertCurrent();
      if ((await this.db.syncMeta.get('main'))?.mode === 'upgrade_required')
        throw new SyncHistoryError();
    });
  }
}
