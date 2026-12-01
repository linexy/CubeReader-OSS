export interface ResourceCheckResult {
  buildId: string;
  ready: boolean;
  fontsReady: boolean;
}

interface Check {
  promise: Promise<ResourceCheckResult | null>;
  consumers: number;
  settled: boolean;
  cancel: () => void;
}
// A presence check never waits behind the more expensive byte verification.
const checks = new WeakMap<ServiceWorker, Map<boolean, Check>>();

function startCheck(controller: ServiceWorker, verifyBytes: boolean): Check {
  let active = checks.get(controller);
  if (!active) {
    active = new Map();
    checks.set(controller, active);
  }
  const existing = active.get(verifyBytes);
  if (existing) return existing;
  const channel = new MessageChannel();
  const checkId = crypto.randomUUID();
  let resolve!: (result: ResourceCheckResult | null) => void;
  const check: Check = {
    promise: new Promise((done) => {
      resolve = done;
    }),
    consumers: 0,
    settled: false,
    cancel: () => {
      try {
        controller.postMessage({ type: 'CANCEL_SHELL_CHECK', checkId });
      } catch {
        // A replaced worker may already have stopped.
      }
      finish(null);
    },
  };
  active.set(verifyBytes, check);
  const finish = (result: ResourceCheckResult | null) => {
    if (check.settled) return;
    check.settled = true;
    clearTimeout(timer);
    channel.port1.close();
    if (active.get(verifyBytes) === check) active.delete(verifyBytes);
    resolve(result);
  };
  const timer = setTimeout(
    () => {
      try {
        controller.postMessage({ type: 'CANCEL_SHELL_CHECK', checkId });
      } catch {
        // The timeout still needs to resolve if the worker has gone away.
      }
      finish({ buildId: '', ready: false, fontsReady: false });
    },
    verifyBytes ? 30_000 : 5000,
  );
  channel.port1.onmessage = (event) =>
    finish({
      buildId: String(event.data?.buildId ?? ''),
      ready: event.data?.ready === true,
      fontsReady: event.data?.fontsReady === true,
    });
  try {
    controller.postMessage({ type: 'CHECK_SHELL', checkId, verifyBytes }, [channel.port2]);
  } catch {
    finish({ buildId: '', ready: false, fontsReady: false });
  }
  return check;
}

export function checkOfflineResources(
  controller: ServiceWorker,
  verifyBytes: boolean,
  signal?: AbortSignal,
): Promise<ResourceCheckResult | null> {
  if (signal?.aborted) return Promise.resolve(null);
  const check = startCheck(controller, verifyBytes);
  check.consumers++;
  return new Promise((resolve) => {
    let finished = false;
    const finish = (result: ResourceCheckResult | null) => {
      if (finished) return;
      finished = true;
      signal?.removeEventListener('abort', abort);
      check.consumers--;
      if (!check.consumers && !check.settled) check.cancel();
      resolve(result);
    };
    const abort = () => finish(null);
    signal?.addEventListener('abort', abort, { once: true });
    void check.promise.then(finish);
    if (signal?.aborted) abort();
  });
}

export function cancelOfflineResourceChecks(controller: ServiceWorker): void {
  for (const check of checks.get(controller)?.values() ?? []) check.cancel();
}
