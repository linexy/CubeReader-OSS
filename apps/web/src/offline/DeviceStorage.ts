export interface StorageSnapshot {
  checked: boolean;
  usage: number | null;
  quota: number | null;
  available: number | null;
  persistence: 'granted' | 'best-effort' | 'unsupported' | 'unknown';
}

export class DownloadSpaceError extends Error {
  constructor(
    readonly required: number,
    readonly available: number | null,
  ) {
    super('设备空间不足，请先删除部分本地下载后重试。笔记和阅读位置会保留。');
    this.name = 'DownloadSpaceError';
  }
}

export function isQuotaError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  if ('name' in error && error.name === 'QuotaExceededError') return true;
  if ('inner' in error && error.inner !== error && isQuotaError(error.inner)) return true;
  return 'cause' in error && error.cause !== error && isQuotaError(error.cause);
}

const finiteBytes = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

export class DeviceStorage {
  private snapshot: StorageSnapshot = {
    checked: false,
    usage: null,
    quota: null,
    available: null,
    persistence: 'unknown',
  };
  private listeners = new Set<() => void>();
  private refreshing: Promise<StorageSnapshot> | null = null;
  private requested = false;
  getSnapshot = (): StorageSnapshot => this.snapshot;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private publish(snapshot: StorageSnapshot) {
    this.snapshot = snapshot;
    this.listeners.forEach((listener) => listener());
  }
  refresh(): Promise<StorageSnapshot> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = this.read().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }
  private async read(): Promise<StorageSnapshot> {
    const storage = navigator.storage;
    const [estimate, persisted] = await Promise.allSettled([
      Promise.resolve().then(() => storage?.estimate?.()),
      Promise.resolve().then(() => storage?.persisted?.()),
    ]);
    const values = estimate.status === 'fulfilled' ? estimate.value : undefined;
    const usage = finiteBytes(values?.usage);
    const quota = finiteBytes(values?.quota);
    const persistence =
      persisted.status === 'fulfilled' && persisted.value === true
        ? 'granted'
        : !storage?.persist
          ? 'unsupported'
          : persisted.status === 'fulfilled' && persisted.value === false
            ? 'best-effort'
            : 'unknown';
    this.publish({
      checked: true,
      usage,
      quota,
      available: usage !== null && quota !== null ? Math.max(0, quota - usage) : null,
      persistence,
    });
    return this.snapshot;
  }
  async requestPersistence(): Promise<void> {
    this.requested = true;
    let granted = false;
    try {
      granted = (await navigator.storage?.persist?.()) === true;
    } catch {
      // Private windows and unsupported policies may reject; actual writes remain authoritative.
    }
    await this.refresh();
    if (granted) this.publish({ ...this.snapshot, persistence: 'granted' });
  }
  async prepareDownload(fileSize: number, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    // Permission prompts can remain unanswered indefinitely (notably in Firefox).
    // Persistence is optional protection, never a gate for downloading or cancelling.
    if (!this.requested) void this.requestPersistence();
    const estimate = await this.refresh();
    signal.throwIfAborted();
    const required = 2 * fileSize + 20 * 1024 * 1024;
    if (estimate.available !== null && estimate.available < required)
      throw new DownloadSpaceError(required, estimate.available);
  }
}
