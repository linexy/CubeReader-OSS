import { useEffect } from 'react';

interface VisibilitySource {
  readonly visibilityState: DocumentVisibilityState;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

interface ScreenWakeLockSentinel {
  readonly released: boolean;
  release(): Promise<void>;
}

interface ScreenWakeLockApi {
  request(type: 'screen'): Promise<ScreenWakeLockSentinel>;
}

/** Keeps a wake lock scoped to one visible reader screen. */
export class ScreenWakeLockController {
  private active = false;
  private acquireWhenSettled = false;
  private pending: Promise<void> | null = null;
  private sentinel: ScreenWakeLockSentinel | null = null;

  constructor(
    private readonly visibility: VisibilitySource,
    private readonly wakeLock: ScreenWakeLockApi | undefined,
  ) {}

  start() {
    if (this.active) return;
    this.active = true;
    this.visibility.addEventListener('visibilitychange', this.visibilityChanged);
    void this.acquire();
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.acquireWhenSettled = false;
    this.visibility.removeEventListener('visibilitychange', this.visibilityChanged);
    this.releaseCurrent();
  }

  private readonly visibilityChanged = () => {
    if (this.visibility.visibilityState === 'visible') {
      if (this.pending) this.acquireWhenSettled = true;
      else void this.acquire();
    } else {
      this.acquireWhenSettled = false;
      this.releaseCurrent();
    }
  };

  private async acquire() {
    if (
      !this.active ||
      !this.wakeLock ||
      this.visibility.visibilityState !== 'visible' ||
      (this.sentinel && !this.sentinel.released) ||
      this.pending
    )
      return;
    this.sentinel = null;
    const request = this.wakeLock
      .request('screen')
      .then((sentinel) => {
        if (!this.active || this.visibility.visibilityState !== 'visible') {
          void sentinel.release().catch(() => undefined);
          return;
        }
        this.sentinel = sentinel;
      })
      .catch(() => {
        // Unsupported devices, insecure origins, and OS power policies must not block reading.
      })
      .finally(() => {
        if (this.pending !== request) return;
        this.pending = null;
        if (this.acquireWhenSettled) {
          this.acquireWhenSettled = false;
          void this.acquire();
        }
      });
    this.pending = request;
    await request;
  }

  private releaseCurrent() {
    const sentinel = this.sentinel;
    this.sentinel = null;
    if (sentinel && !sentinel.released) void sentinel.release().catch(() => undefined);
  }
}

export function useScreenWakeLock() {
  useEffect(() => {
    const wakeLock = 'wakeLock' in navigator ? navigator.wakeLock : undefined;
    const controller = new ScreenWakeLockController(document, wakeLock);
    controller.start();
    return () => controller.stop();
  }, []);
}
