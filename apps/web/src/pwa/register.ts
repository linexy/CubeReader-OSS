/// <reference types="vite/client" />
import { useUiStore } from '../stores/uiStore';
import {
  canApplyUpdate,
  isAppUpdatePreparing,
  setAppUpdatePreparing,
  setPendingWork,
} from './pendingWork';
import { database } from '../app/services';
import { scheduleIdleTask } from '../app/idle';
import { cancelOfflineResourceChecks, checkOfflineResources } from './resourceCheck';

declare const __BUILD_ID__: string;
let registration: ServiceWorkerRegistration | undefined;
let approvedUpdate = false;
let reloadRequired = false;
let resourceEpoch = 0;
let registering: Promise<void> | null = null;
let listenersInstalled = false;
const verifiedControllers = new WeakSet<ServiceWorker>();
const integrityResults = new WeakMap<ServiceWorker, { ready: boolean; fontsReady: boolean }>();
type Preparation = {
  requestId: string;
  source: MessageEventSource | null;
  timer: ReturnType<typeof setTimeout> | null;
};
let preparation: Preparation | null = null;
const updateBlockedMessage = '请先保存编辑，完成或取消上传和下载，并关闭未响应的页面后再更新。';

function releasePreparation(message: string): void {
  if (preparation?.timer) clearTimeout(preparation.timer);
  preparation = null;
  approvedUpdate = false;
  setAppUpdatePreparing(false);
  useUiStore.setState({ updatePreparing: false, updateMessage: message });
}

function reloadApprovedPage(): void {
  // A timer or an already accepted navigation may have queued work after the ACK.
  if (!approvedUpdate || !canApplyUpdate() || !database.isOpen()) {
    releasePreparation(updateBlockedMessage);
    useUiStore.setState({ updateAvailable: true });
    return;
  }
  approvedUpdate = false;
  location.reload();
  // Keep the timer/input gate until unload. If beforeunload is cancelled, the
  // timeout releases the page and requestAppUpdate can retry the safe reload.
}

function prepareUpdate(requestId: string, source: MessageEventSource | null, reload = false): void {
  if (preparation?.requestId === requestId && preparation.source === source) return;
  if (preparation?.timer) clearTimeout(preparation.timer);
  const attempt: Preparation = { requestId, source, timer: null };
  preparation = attempt;
  approvedUpdate = false;
  // This gate is synchronous; React's inert render alone leaves an input window.
  setAppUpdatePreparing(true);
  useUiStore.setState({ updatePreparing: true, updateMessage: null });
  attempt.timer = setTimeout(() => {
    if (preparation === attempt) releasePreparation('更新准备超时，请稍后重试。');
  }, 12_000);
  const acknowledge = (ok: boolean) => source?.postMessage({ type: 'UPDATE_ACK', requestId, ok });
  void (async () => {
    let ok = canApplyUpdate() && database.isOpen();
    if (ok) await database.transaction('r', database.syncMeta, () => database.syncMeta.get('main'));
    // A blocked/expired request must never become an approval when its old read completes.
    if (preparation !== attempt) return;
    ok = ok && canApplyUpdate() && database.isOpen();
    approvedUpdate = ok;
    acknowledge(ok);
    if (!ok) releasePreparation(updateBlockedMessage);
    else if (reload) reloadApprovedPage();
  })().catch(() => {
    if (preparation !== attempt) return;
    releasePreparation(updateBlockedMessage);
    try {
      acknowledge(false);
    } catch {
      // The waiting worker may have stopped; the page is already usable again.
    }
  });
}

export function offlineEnvironmentMessage(): string | null {
  if (!globalThis.isSecureContext)
    return '当前地址不是安全连接。请使用 HTTPS 并信任证书后开启离线启动和字体缓存。';
  if (!import.meta.env.PROD) return '开发模式不启用离线缓存，请使用生产构建预览。';
  if (!('serviceWorker' in navigator))
    return '当前浏览器不支持离线启动和字体缓存，请使用支持此功能的浏览器。';
  return null;
}
function unavailable(message: string): void {
  useUiStore.setState({ shell: 'unavailable', fonts: 'unavailable', offlineMessage: message });
}
function installListeners(): void {
  if (listenersInstalled) return;
  listenersInstalled = true;
  let observedController = navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('message', (event) => {
    if (event.data?.type === 'PREPARE_UPDATE')
      prepareUpdate(String(event.data.requestId), event.source);
    if (event.data?.type === 'UPDATE_BLOCKED') {
      if (event.data.requestId && preparation?.requestId !== event.data.requestId) return;
      releasePreparation(updateBlockedMessage);
    }
  });
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    const controller = navigator.serviceWorker.controller;
    if (controller === observedController) return;
    if (observedController) {
      cancelOfflineResourceChecks(observedController);
      reloadRequired = true;
      useUiStore.setState({ updateAvailable: true });
    }
    observedController = controller;
    resourceEpoch++;
    if (approvedUpdate) reloadApprovedPage();
    else {
      if (preparation) releasePreparation(updateBlockedMessage);
      void verifyOfflineResources({ verifyBytes: false });
    }
  });
}

/** serviceWorker.ready never rejects when precaching fails. Observe the install itself. */
function waitForController(target: ServiceWorkerRegistration): Promise<void> {
  if (navigator.serviceWorker.controller) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const workers = new Set<ServiceWorker>();
    const finish = (error?: Error) => {
      clearTimeout(timer);
      navigator.serviceWorker.removeEventListener('controllerchange', check);
      target.removeEventListener('updatefound', observe);
      for (const worker of workers) worker.removeEventListener('statechange', check);
      if (error) reject(error);
      else resolve();
    };
    const check = () => {
      if (navigator.serviceWorker.controller) finish();
      else if (!target.active && [...workers].some((worker) => worker.state === 'redundant'))
        finish(new Error('离线资源安装失败，请检查连接后重新准备。'));
    };
    const observe = () => {
      const worker = target.installing ?? target.waiting;
      if (worker && !workers.has(worker)) {
        workers.add(worker);
        worker.addEventListener('statechange', check);
      }
      check();
    };
    const timer = setTimeout(
      () => finish(new Error('离线资源准备超时，请检查连接后重新准备。')),
      30_000,
    );
    navigator.serviceWorker.addEventListener('controllerchange', check);
    target.addEventListener('updatefound', observe);
    observe();
  });
}

export function registerServiceWorker(): Promise<void> {
  const issue = offlineEnvironmentMessage();
  if (issue) {
    unavailable(issue);
    return Promise.resolve();
  }
  if (registering) return registering;
  registering = register().finally(() => {
    registering = null;
  });
  return registering;
}

const observedRegistrations = new WeakSet<ServiceWorkerRegistration>();

async function register(): Promise<void> {
  installListeners();
  useUiStore.setState({ shell: 'preparing', fonts: 'preparing', offlineMessage: null });
  try {
    registration = await navigator.serviceWorker.register('/sw.js');
    const notifyWaiting = () => {
      if (registration?.waiting && navigator.serviceWorker.controller)
        useUiStore.setState({ updateAvailable: true });
    };
    notifyWaiting();
    if (!observedRegistrations.has(registration)) {
      observedRegistrations.add(registration);
      registration.addEventListener('updatefound', () =>
        registration?.installing?.addEventListener('statechange', notifyWaiting),
      );
    }
    await waitForController(registration);
    await verifyOfflineResources({ verifyBytes: false });
  } catch (error) {
    unavailable(
      error instanceof Error && error.message.startsWith('离线资源')
        ? error.message
        : '离线服务未能启动，请检查 HTTPS 证书和连接后重新准备。',
    );
  }
}
export async function verifyOfflineResources(
  options: { verifyBytes?: boolean; automatic?: boolean; signal?: AbortSignal } = {},
): Promise<void> {
  const { verifyBytes = true, automatic = false, signal } = options;
  const epoch = resourceEpoch;
  const issue = offlineEnvironmentMessage();
  if (issue) {
    unavailable(issue);
    return;
  }
  const controller = navigator.serviceWorker.controller;
  if (!controller) {
    if (registering) useUiStore.setState({ shell: 'preparing', fonts: 'preparing' });
    else
      unavailable(useUiStore.getState().offlineMessage ?? '离线服务尚未启用，请重新准备离线资源。');
    return;
  }
  if (automatic && verifyBytes && verifiedControllers.has(controller)) return;
  const result = await checkOfflineResources(controller, verifyBytes, signal);
  if (!result || epoch !== resourceEpoch || controller !== navigator.serviceWorker.controller)
    return;
  const current = result.buildId === __BUILD_ID__;
  if (verifyBytes && current) {
    integrityResults.set(controller, result);
    if (result.ready && result.fontsReady) verifiedControllers.add(controller);
  }
  // A later presence-only check must not erase a known integrity failure.
  const integrity = integrityResults.get(controller);
  const ready = current && result.ready && integrity?.ready !== false;
  const fontsReady = current && result.fontsReady && integrity?.fontsReady !== false;
  if (!ready || !fontsReady) verifiedControllers.delete(controller);
  useUiStore.setState({
    shell: ready ? 'ready' : 'unavailable',
    fonts: fontsReady ? 'ready' : 'unavailable',
    offlineMessage:
      ready && fontsReady
        ? null
        : ready
          ? '内置字体缓存未就绪，可使用系统字体，或重新准备离线资源。'
          : '离线资源不完整或版本已变化，请检查连接、更新应用后重新准备。',
  });
  if (ready && database.isOpen())
    controller.postMessage({ type: 'DATABASE_READY', buildId: __BUILD_ID__ });
}

export function scheduleOfflineResourceVerification(): () => void {
  const abort = new AbortController();
  const cancel = scheduleIdleTask(() => {
    if (isAppUpdatePreparing()) return;
    void verifyOfflineResources({ automatic: true, signal: abort.signal });
  }, 2000);
  return () => {
    cancel();
    abort.abort();
  };
}
export async function prepareOfflineResources(): Promise<void> {
  const issue = offlineEnvironmentMessage();
  if (issue) {
    unavailable(issue);
    throw new Error(issue);
  }
  if (!navigator.serviceWorker.controller) await registerServiceWorker();
  if (!navigator.serviceWorker.controller)
    throw new Error(useUiStore.getState().offlineMessage ?? '离线服务尚未启用，请重新准备。');
  const controller = navigator.serviceWorker.controller;
  resourceEpoch++;
  cancelOfflineResourceChecks(controller);
  verifiedControllers.delete(controller);
  integrityResults.delete(controller);
  setPendingWork('offline-resources', true);
  try {
    const channel = new MessageChannel();
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        channel.port1.close();
        reject(new Error('准备离线资源超时，请检查连接后重试。'));
      }, 120_000);
      channel.port1.onmessage = (event) => {
        clearTimeout(timer);
        channel.port1.close();
        if (event.data?.ok) resolve();
        else reject(new Error(event.data?.message ?? '离线资源准备未完成'));
      };
      controller.postMessage({ type: 'REPAIR_SHELL', buildId: __BUILD_ID__ }, [channel.port2]);
    });
  } finally {
    setPendingWork('offline-resources', false);
    await verifyOfflineResources();
    void registration?.update().catch(() => {});
  }
}
export function requestAppUpdate(): void {
  if (isAppUpdatePreparing()) return;
  useUiStore.setState({ updateMessage: null });
  if (registration?.waiting)
    registration.waiting.postMessage({ type: 'REQUEST_UPDATE', requestId: crypto.randomUUID() });
  else if (reloadRequired) prepareUpdate(crypto.randomUUID(), null, true);
  else {
    useUiStore.setState({ updateAvailable: false });
    void registration?.update().catch(() => {});
  }
}
