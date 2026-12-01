/** Defer optional work past the visible page, with a cancellable idle callback. */
export function scheduleIdleTask(task: () => void, delayMs = 1500): () => void {
  let cancelled = false;
  let idle: number | undefined;
  const run = () => {
    if (!cancelled) task();
  };
  const timer = setTimeout(() => {
    if (typeof requestIdleCallback === 'function')
      idle = requestIdleCallback(run, { timeout: 1500 });
    else run();
  }, delayMs);
  return () => {
    cancelled = true;
    clearTimeout(timer);
    if (idle !== undefined) cancelIdleCallback(idle);
  };
}
