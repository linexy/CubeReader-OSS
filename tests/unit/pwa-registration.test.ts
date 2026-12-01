import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const database = vi.hoisted(() => ({
  isOpen: vi.fn(() => false),
  syncMeta: { get: vi.fn() },
  transaction: vi.fn(),
}));
vi.mock('../../apps/web/src/app/services', () => ({ database }));

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('PROD', true);
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('__BUILD_ID__', 'registration-test');
  database.isOpen.mockReset().mockReturnValue(false);
  database.syncMeta.get.mockReset().mockResolvedValue({});
  database.transaction.mockReset().mockImplementation((_mode, _table, operation) => operation());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function modules() {
  const registration = await import('../../apps/web/src/pwa/register');
  const { useUiStore } = await import('../../apps/web/src/stores/uiStore');
  const pending = await import('../../apps/web/src/pwa/pendingWork');
  return { ...registration, ...pending, state: useUiStore.getState };
}

function installingWorker() {
  const worker = Object.assign(new EventTarget(), { state: 'installing' });
  const registration = Object.assign(new EventTarget(), {
    installing: worker,
    waiting: null,
    active: null,
  });
  const serviceWorker = Object.assign(new EventTarget(), {
    controller: null,
    register: vi.fn().mockResolvedValue(registration),
    // This promise never rejects, even when a worker's install fails in a browser.
    ready: new Promise(() => {}),
  });
  vi.stubGlobal('navigator', { serviceWorker });
  return { worker, serviceWorker };
}

it('reports HTTP as unavailable instead of preparing, including on a later recheck', async () => {
  vi.stubGlobal('isSecureContext', false);
  const { serviceWorker } = installingWorker();
  const { registerServiceWorker, verifyOfflineResources, state } = await modules();
  void registerServiceWorker();
  await verifyOfflineResources();
  expect(state()).toMatchObject({ shell: 'unavailable', fonts: 'unavailable' });
  expect(state()).toHaveProperty('offlineMessage', expect.stringContaining('HTTPS'));
  expect(serviceWorker.register).not.toHaveBeenCalled();
});

it('reports a browser without service workers as unavailable on a direct recheck', async () => {
  vi.stubGlobal('navigator', {});
  const { verifyOfflineResources, state } = await modules();
  await verifyOfflineResources();
  expect(state()).toMatchObject({ shell: 'unavailable', fonts: 'unavailable' });
  expect(state()).toHaveProperty('offlineMessage', expect.stringContaining('不支持'));
});

it('explains that the development server does not prepare offline resources', async () => {
  installingWorker();
  vi.stubEnv('PROD', false);
  const { registerServiceWorker, verifyOfflineResources, state } = await modules();
  await registerServiceWorker();
  await verifyOfflineResources();
  expect(state()).toMatchObject({ shell: 'unavailable', fonts: 'unavailable' });
  expect(state()).toHaveProperty('offlineMessage', expect.stringContaining('开发'));
});

it('finishes a failed first install when the worker becomes redundant', async () => {
  const { worker, serviceWorker } = installingWorker();
  const { registerServiceWorker, verifyOfflineResources, state } = await modules();
  const pending = registerServiceWorker();
  await vi.waitFor(() => expect(serviceWorker.register).toHaveBeenCalledOnce());
  worker.state = 'redundant';
  worker.dispatchEvent(new Event('statechange'));
  await vi.waitFor(() => expect(state().shell).toBe('unavailable'));
  await pending;
  expect(state()).toHaveProperty('offlineMessage', expect.stringContaining('安装失败'));
  await verifyOfflineResources();
  expect(state().shell).toBe('unavailable');
});

it('stops waiting for a worker that never takes control', async () => {
  vi.useFakeTimers();
  installingWorker();
  const { registerServiceWorker, state } = await modules();
  const pending = registerServiceWorker();
  await vi.advanceTimersByTimeAsync(30_001);
  expect(state()).toMatchObject({ shell: 'unavailable', fonts: 'unavailable' });
  expect(state()).toHaveProperty('offlineMessage', expect.stringContaining('超时'));
  await pending;
});

it('marks both resources ready only after the controlling worker verifies this build', async () => {
  const controller = {
    postMessage: (_message: unknown, ports: MessagePort[]) => {
      ports[0]!.postMessage({ buildId: 'registration-test', ready: true, fontsReady: true });
      ports[0]!.close();
    },
  };
  vi.stubGlobal('navigator', { serviceWorker: { controller } });
  const { verifyOfflineResources, state } = await modules();
  await verifyOfflineResources();
  expect(state()).toMatchObject({ shell: 'ready', fonts: 'ready' });
});

function controlledWorker() {
  const controller = {
    postMessage: vi.fn((message: { type: string }, ports?: MessagePort[]) => {
      if (message.type !== 'CHECK_SHELL') return;
      ports?.[0]?.postMessage({ buildId: 'registration-test', ready: true, fontsReady: true });
      ports?.[0]?.close();
    }),
  };
  const waiting = { postMessage: vi.fn() };
  const registration = Object.assign(new EventTarget(), {
    installing: null,
    waiting: waiting as typeof waiting | null,
    active: controller,
  });
  const serviceWorker = Object.assign(new EventTarget(), {
    controller,
    register: vi.fn().mockResolvedValue(registration),
  });
  vi.stubGlobal('navigator', { serviceWorker });
  const reload = vi.fn();
  vi.stubGlobal('location', { reload });
  const message = (data: object) =>
    serviceWorker.dispatchEvent(Object.assign(new Event('message'), { data, source: waiting }));
  return { controller, waiting, registration, serviceWorker, reload, message };
}

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

it('uses a presence check at startup and coalesces simultaneous checks of the same kind', async () => {
  const { controller } = controlledWorker();
  const { registerServiceWorker, verifyOfflineResources } = await modules();
  await registerServiceWorker();
  expect(controller.postMessage.mock.calls[0]?.[0]).toMatchObject({
    type: 'CHECK_SHELL',
    verifyBytes: false,
  });
  controller.postMessage.mockClear();
  await Promise.all([
    verifyOfflineResources({ verifyBytes: false }),
    verifyOfflineResources({ verifyBytes: false }),
    verifyOfflineResources({ verifyBytes: false }),
  ]);
  expect(controller.postMessage).toHaveBeenCalledTimes(1);
});

it('keeps lightweight checks responsive during a full check and retains a detected corrupt cache', async () => {
  const { controller } = controlledWorker();
  const { verifyOfflineResources, state } = await modules();
  let fullPort: MessagePort | undefined;
  controller.postMessage.mockImplementation((message, ports) => {
    if (message.type !== 'CHECK_SHELL') return;
    if ((message as { verifyBytes?: boolean }).verifyBytes !== false) fullPort = ports?.[0];
    else {
      ports?.[0]?.postMessage({ buildId: 'registration-test', ready: true, fontsReady: true });
      ports?.[0]?.close();
    }
  });
  const full = verifyOfflineResources();
  await verifyOfflineResources({ verifyBytes: false });
  expect(state().fonts).toBe('ready');
  expect(controller.postMessage).toHaveBeenCalledTimes(2);
  fullPort?.postMessage({ buildId: 'registration-test', ready: true, fontsReady: false });
  fullPort?.close();
  await full;
  expect(state().fonts).toBe('unavailable');
  await verifyOfflineResources({ verifyBytes: false });
  expect(state().fonts).toBe('unavailable');
  // A real byte verification, such as after repair, can clear the corruption result.
  const repaired = verifyOfflineResources();
  fullPort?.postMessage({ buildId: 'registration-test', ready: true, fontsReady: true });
  fullPort?.close();
  await repaired;
  expect(state().fonts).toBe('ready');
});

it('runs full automatic verification once per controller but always honors a manual recheck', async () => {
  const { controller, serviceWorker } = controlledWorker();
  const { verifyOfflineResources } = await modules();
  await verifyOfflineResources({ automatic: true });
  await verifyOfflineResources({ automatic: true });
  expect(controller.postMessage).toHaveBeenCalledTimes(1);
  await verifyOfflineResources();
  expect(controller.postMessage).toHaveBeenCalledTimes(2);
  const next = { postMessage: vi.fn(controller.postMessage.getMockImplementation()!) };
  serviceWorker.controller = next;
  await verifyOfflineResources({ automatic: true });
  expect(next.postMessage).toHaveBeenCalledTimes(1);
});

it('cancels idle verification before it starts and cancels an active check after leaving the shelf', async () => {
  vi.useFakeTimers();
  const { controller } = controlledWorker();
  const idleCallbacks = new Map<number, IdleRequestCallback>();
  vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) => {
    idleCallbacks.set(1, callback);
    return 1;
  });
  vi.stubGlobal('cancelIdleCallback', (id: number) => idleCallbacks.delete(id));
  const { scheduleOfflineResourceVerification } = await modules();
  const cancel = scheduleOfflineResourceVerification();
  await vi.advanceTimersByTimeAsync(2000);
  expect(idleCallbacks.size).toBe(1);
  cancel();
  expect(idleCallbacks.size).toBe(0);
  expect(controller.postMessage).not.toHaveBeenCalled();
  // A later return to the shelf schedules a fresh check; leaving aborts the worker job.
  controller.postMessage.mockImplementation(() => {});
  const cancelRunning = scheduleOfflineResourceVerification();
  await vi.advanceTimersByTimeAsync(2000);
  idleCallbacks.get(1)!({ didTimeout: false, timeRemaining: () => 50 });
  expect(controller.postMessage.mock.calls[0]?.[0]).toMatchObject({
    type: 'CHECK_SHELL',
    verifyBytes: true,
  });
  cancelRunning();
  expect(controller.postMessage.mock.calls.at(-1)?.[0]).toMatchObject({
    type: 'CANCEL_SHELL_CHECK',
  });
});

it('freezes input synchronously and rechecks pending writes after the database barrier', async () => {
  const { message, waiting } = controlledWorker();
  const { registerServiceWorker, setPendingWork, isAppUpdatePreparing, state } = await modules();
  await registerServiceWorker();
  database.isOpen.mockReturnValue(true);
  const barrier = deferred();
  database.transaction.mockReturnValue(barrier.promise);
  message({ type: 'PREPARE_UPDATE', requestId: 'late-save' });
  expect(isAppUpdatePreparing()).toBe(true);
  setPendingWork('late-progress', true);
  barrier.resolve();
  await vi.waitFor(() =>
    expect(waiting.postMessage).toHaveBeenCalledWith({
      type: 'UPDATE_ACK',
      requestId: 'late-save',
      ok: false,
    }),
  );
  expect(state().updatePreparing).toBe(false);
  expect(isAppUpdatePreparing()).toBe(false);
});

it('does not let an expired database preparation approve or reload a later update', async () => {
  const { message, waiting, serviceWorker, reload } = controlledWorker();
  const { registerServiceWorker, state, isAppUpdatePreparing } = await modules();
  await registerServiceWorker();
  database.isOpen.mockReturnValue(true);
  const oldBarrier = deferred();
  database.transaction.mockReturnValueOnce(oldBarrier.promise);
  message({ type: 'PREPARE_UPDATE', requestId: 'expired' });
  message({ type: 'UPDATE_BLOCKED', requestId: 'expired' });
  oldBarrier.resolve();
  await vi.waitFor(() => expect(state().updatePreparing).toBe(false));
  await Promise.resolve();
  expect(waiting.postMessage).not.toHaveBeenCalledWith({
    type: 'UPDATE_ACK',
    requestId: 'expired',
    ok: true,
  });
  serviceWorker.dispatchEvent(new Event('controllerchange'));
  expect(reload).not.toHaveBeenCalled();
  expect(isAppUpdatePreparing()).toBe(false);
});

it('unfreezes every page when the preparation transaction fails', async () => {
  const { message, waiting } = controlledWorker();
  const { registerServiceWorker, state, isAppUpdatePreparing } = await modules();
  await registerServiceWorker();
  database.isOpen.mockReturnValue(true);
  database.transaction.mockRejectedValueOnce(new Error('closed'));
  message({ type: 'PREPARE_UPDATE', requestId: 'closed-db' });
  await vi.waitFor(() =>
    expect(waiting.postMessage).toHaveBeenCalledWith({
      type: 'UPDATE_ACK',
      requestId: 'closed-db',
      ok: false,
    }),
  );
  expect(state().updatePreparing).toBe(false);
  expect(isAppUpdatePreparing()).toBe(false);
});

it('refuses a stale approval at controllerchange and can safely reload after saving', async () => {
  const { message, waiting, registration, serviceWorker, reload } = controlledWorker();
  const { registerServiceWorker, requestAppUpdate, setPendingWork, state } = await modules();
  await registerServiceWorker();
  database.isOpen.mockReturnValue(true);
  message({ type: 'PREPARE_UPDATE', requestId: 'approved' });
  await vi.waitFor(() =>
    expect(waiting.postMessage).toHaveBeenCalledWith({
      type: 'UPDATE_ACK',
      requestId: 'approved',
      ok: true,
    }),
  );
  setPendingWork('late-draft', true);
  registration.waiting = null;
  serviceWorker.controller = { ...serviceWorker.controller };
  serviceWorker.dispatchEvent(new Event('controllerchange'));
  expect(reload).not.toHaveBeenCalled();
  expect(state()).toMatchObject({ updatePreparing: false, updateAvailable: true });
  setPendingWork('late-draft', false);
  requestAppUpdate();
  await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
});

it('releases a successful preparation if the waiting worker never activates', async () => {
  vi.useFakeTimers();
  const { message, waiting } = controlledWorker();
  const { registerServiceWorker, state, isAppUpdatePreparing } = await modules();
  const registered = registerServiceWorker();
  await vi.advanceTimersByTimeAsync(0);
  await registered;
  database.isOpen.mockReturnValue(true);
  message({ type: 'PREPARE_UPDATE', requestId: 'missing-worker' });
  await vi.advanceTimersByTimeAsync(0);
  expect(waiting.postMessage).toHaveBeenCalledWith({
    type: 'UPDATE_ACK',
    requestId: 'missing-worker',
    ok: true,
  });
  await vi.advanceTimersByTimeAsync(15_000);
  expect(state().updatePreparing).toBe(false);
  expect(isAppUpdatePreparing()).toBe(false);
});
