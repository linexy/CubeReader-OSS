import type { ReaderDatabase } from '../db/database';
import type { SyncLease } from '../db/schema';
import { StaleResponseError } from '../db/repositories/LibraryRepository';

export interface LeaseGuard {
  token: SyncLease;
  signal: AbortSignal;
  assert(): Promise<void>;
}
const duration = 15_000;

/** Web Locks serialize capable browsers; the durable lease fences every database commit. */
export class SyncLeaseManager {
  readonly ownerId = crypto.randomUUID();
  constructor(readonly db: ReaderDatabase) {}
  async run<T>(work: (guard: LeaseGuard) => Promise<T>, wait = false): Promise<T | undefined> {
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    if (locks)
      return locks.request(`cubereader-sync:${this.db.name}`, { ifAvailable: !wait }, (lock) =>
        lock ? this.withLease(work, wait) : undefined,
      );
    return this.withLease(work, wait);
  }
  private acquire(): Promise<SyncLease | null> {
    return this.db.transaction('rw', this.db.syncLease, async () => {
      const previous = await this.db.syncLease.get('main');
      const now = Date.now();
      if (previous && previous.expiresAt > now && previous.renewedAt <= now + 1000) return null;
      const next: SyncLease = {
        key: 'main',
        ownerId: this.ownerId,
        generation: (previous?.generation ?? 0) + 1,
        renewedAt: now,
        expiresAt: now + duration,
      };
      await this.db.syncLease.put(next);
      return next;
    });
  }
  private async withLease<T>(
    work: (guard: LeaseGuard) => Promise<T>,
    wait: boolean,
  ): Promise<T | undefined> {
    const deadline = performance.now() + 30_000;
    let token = await this.acquire();
    while (!token) {
      if (!wait) return;
      if (performance.now() >= deadline) throw new Error('其他页面仍在同步，请稍后重试');
      await new Promise((resolve) => setTimeout(resolve, 200));
      token = await this.acquire();
    }
    const acquired = token;
    const abort = new AbortController();
    const startWall = Date.now(),
      startMono = performance.now();
    const clockValid = () =>
      Math.abs(Date.now() - startWall - (performance.now() - startMono)) < 5000;
    const assert = async () => {
      const current = await this.db.syncLease.get('main');
      if (
        abort.signal.aborted ||
        !clockValid() ||
        !current ||
        current.ownerId !== acquired.ownerId ||
        current.generation !== acquired.generation ||
        current.expiresAt <= Date.now() ||
        current.renewedAt > Date.now() + 1000
      )
        throw new StaleResponseError();
    };
    let renewing = Promise.resolve();
    const timer = setInterval(() => {
      renewing = renewing
        .then(() =>
          this.db.transaction('rw', this.db.syncLease, async () => {
            await assert();
            const now = Date.now();
            await this.db.syncLease.update('main', { renewedAt: now, expiresAt: now + duration });
          }),
        )
        .catch(() => {
          abort.abort();
        });
    }, 4000);
    try {
      return await work({ token: acquired, signal: abort.signal, assert });
    } finally {
      clearInterval(timer);
      await renewing;
      abort.abort();
      if (this.db.isOpen()) {
        await this.db
          .transaction('rw', this.db.syncLease, async () => {
            const current = await this.db.syncLease.get('main');
            if (current?.ownerId === acquired.ownerId && current.generation === acquired.generation)
              await this.db.syncLease.update('main', { expiresAt: 0 });
          })
          .catch(() => {});
      }
    }
  }
}
