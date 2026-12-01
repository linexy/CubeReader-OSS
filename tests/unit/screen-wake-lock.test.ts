import { describe, expect, it, vi } from 'vitest';
import { ScreenWakeLockController } from '../../apps/web/src/features/reader/useScreenWakeLock';

class VisibilitySource extends EventTarget {
  visibilityState: DocumentVisibilityState = 'visible';

  change(state: DocumentVisibilityState) {
    this.visibilityState = state;
    this.dispatchEvent(new Event('visibilitychange'));
  }
}

function sentinel() {
  let released = false;
  const release = vi.fn(async () => {
    released = true;
  });
  return {
    get released() {
      return released;
    },
    release,
  };
}

describe('reader screen wake lock', () => {
  it('holds the screen awake only while the reader is visible', async () => {
    const visibility = new VisibilitySource();
    const first = sentinel();
    const second = sentinel();
    const request = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const controller = new ScreenWakeLockController(visibility, { request });

    controller.start();
    await vi.waitFor(() => expect(request).toHaveBeenCalledWith('screen'));

    visibility.change('hidden');
    await vi.waitFor(() => expect(first.release).toHaveBeenCalledOnce());
    visibility.change('visible');
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));

    controller.stop();
    await vi.waitFor(() => expect(second.release).toHaveBeenCalledOnce());
    visibility.change('hidden');
    visibility.change('visible');
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('waits for a hidden reader to return to the foreground', async () => {
    const visibility = new VisibilitySource();
    visibility.visibilityState = 'hidden';
    const request = vi.fn().mockResolvedValue(sentinel());
    const controller = new ScreenWakeLockController(visibility, { request });

    controller.start();
    expect(request).not.toHaveBeenCalled();
    visibility.change('visible');
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    controller.stop();
  });

  it('releases a late wake lock after the reader has closed', async () => {
    const visibility = new VisibilitySource();
    let resolve!: (value: ReturnType<typeof sentinel>) => void;
    const request = vi.fn(
      () =>
        new Promise<ReturnType<typeof sentinel>>((done) => {
          resolve = done;
        }),
    );
    const controller = new ScreenWakeLockController(visibility, { request });

    controller.start();
    controller.stop();
    const late = sentinel();
    resolve(late);
    await vi.waitFor(() => expect(late.release).toHaveBeenCalledOnce());
  });

  it('silently degrades when wake locks are unavailable or denied', async () => {
    const visibility = new VisibilitySource();
    const unsupported = new ScreenWakeLockController(visibility, undefined);
    unsupported.start();
    unsupported.stop();

    const request = vi.fn().mockRejectedValue(new DOMException('denied', 'NotAllowedError'));
    const denied = new ScreenWakeLockController(visibility, { request });
    denied.start();
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    denied.stop();
  });
});
