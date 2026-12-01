/// <reference lib="webworker" />
import { setCacheNameDetails, cacheNames } from 'workbox-core';
import { precache, addRoute, createHandlerBoundToURL, getCacheKeyForURL } from 'workbox-precaching';
import { registerRoute } from 'workbox-routing';
import { offlineManifest } from './manifest';

declare const __BUILD_ID__: string;
declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<string | { url: string; revision?: string | null; integrity?: string }>;
};
const manifest = offlineManifest(self.__WB_MANIFEST);
setCacheNameDetails({ prefix: 'cubereader', precache: 'shell', suffix: __BUILD_ID__ });
precache(manifest);
const shellHandler = createHandlerBoundToURL('index.html');
async function matchesIntegrity(
  response: Response,
  integrity: string | undefined,
): Promise<boolean> {
  if (response.status !== 200 || !integrity) return false;
  try {
    const hash = new Uint8Array(
      await crypto.subtle.digest('SHA-256', await response.arrayBuffer()),
    );
    return `sha256-${btoa(String.fromCharCode(...hash))}` === integrity;
  } catch {
    return false;
  }
}
async function completeCache(
  fonts: boolean,
  verifyBytes = false,
  signal?: AbortSignal,
): Promise<boolean> {
  const cache = await caches.open(cacheNames.precache);
  const entries = manifest.filter(
    (item) => item.url.replace(/^\//, '').startsWith('assets/fonts/') === fonts,
  );
  // Reading every font body at once creates a large transient allocation on iOS.
  const batchSize = verifyBytes ? 4 : 32;
  for (let offset = 0; offset < entries.length; offset += batchSize) {
    if (signal?.aborted) return false;
    const checks = await Promise.all(
      entries.slice(offset, offset + batchSize).map(async (item) => {
        const response = await cache.match(getCacheKeyForURL(item.url) ?? '');
        return (
          response?.status === 200 &&
          (!verifyBytes || (await matchesIntegrity(response, item.integrity)))
        );
      }),
    );
    if (checks.some((result) => !result)) return false;
    if (verifyBytes && offset + batchSize < entries.length)
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  return entries.length > 0 && !signal?.aborted;
}
let repairing: Promise<void> | null = null;
function repairCache(): Promise<void> {
  if (repairing) return repairing;
  repairing = (async () => {
    const cache = await caches.open(cacheNames.precache);
    const pending = manifest.filter(
      (entry): entry is (typeof manifest)[number] & { integrity: string } =>
        Boolean(entry.integrity),
    );
    let cursor = 0;
    const worker = async () => {
      while (cursor < pending.length) {
        const entry = pending[cursor++]!;
        const key = getCacheKeyForURL(entry.url);
        if (!key) continue;
        const cached = await cache.match(key);
        if (cached && (await matchesIntegrity(cached, entry.integrity))) continue;
        // SRI pins even index.html/icons to this worker's build; never mix in a newer shell.
        const response = await fetch(new URL(entry.url, self.location.origin), {
          cache: 'reload',
          credentials: 'same-origin',
          redirect: 'error',
          integrity: entry.integrity,
          signal: AbortSignal.timeout(20_000),
        });
        if (!(await matchesIntegrity(response.clone(), entry.integrity)))
          throw new Error('离线资源与当前版本不符');
        await cache.put(key, response);
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, pending.length) }, () => worker()));
  })().finally(() => {
    repairing = null;
  });
  return repairing;
}
registerRoute(
  ({ request, url }) =>
    request.mode === 'navigate' &&
    !url.pathname.startsWith('/api/') &&
    // Resource navigations must reach the precache route below, not the React shell.
    // Keep / and /index.html on the integrity-checked shell path.
    (url.pathname === '/' ||
      url.pathname === '/index.html' ||
      (!getCacheKeyForURL(url.href) && !/\.[^/]+$/.test(url.pathname))),
  async (context) => {
    try {
      if (await completeCache(false)) return await shellHandler(context);
      return await fetch(context.request);
    } catch {
      return new Response(
        '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,minimum-scale=1,maximum-scale=1,user-scalable=no"><title>CubeReader · 需要联网准备</title><style>body{background:#fff;color:#272b32;font:16px/1.8 system-ui;max-width:34em;margin:15vh auto;padding:24px}a{color:#1676c8}@media(prefers-color-scheme:dark){body{background:#000000;color:#e4e5e7}a{color:#43a7ef}}</style><body><h1>需要联网准备书架</h1><p>离线应用文件不完整。请联网后重新打开，现有书籍记录会保留。</p><a href="/">重新打开 CubeReader</a></body></html>',
        {
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy':
              "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
          },
        },
      );
    }
  },
);
addRoute();
self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

type Update = {
  id: string;
  participants: Set<string>;
  pending: Set<string>;
  timer: ReturnType<typeof setTimeout>;
};
let update: Update | null = null;
let activating = false;
const shellChecks = new Map<string, AbortController>();
const readyClients = new Set<string>();
async function broadcast(message: object, targets?: readonly Client[]): Promise<void> {
  const clients =
    targets ?? (await self.clients.matchAll({ type: 'window', includeUncontrolled: true }));
  for (const client of clients) client.postMessage(message);
}
async function blockUpdate(): Promise<void> {
  const requestId = update?.id;
  if (update) clearTimeout(update.timer);
  update = null;
  await broadcast({ type: 'UPDATE_BLOCKED', requestId });
}
async function pruneShells(): Promise<void> {
  const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  if (!clients.length || clients.some((client) => !readyClients.has(client.id))) return;
  const names = (await caches.keys()).filter((name) => name.startsWith('cubereader-shell-'));
  const previous = names.filter((name) => name !== cacheNames.precache).at(-1);
  await Promise.all(
    names
      .filter((name) => name !== cacheNames.precache && name !== previous)
      .map((name) => caches.delete(name)),
  );
}
self.addEventListener('message', (event) => {
  const data = event.data;
  const checkKey =
    data?.checkId && event.source && 'id' in event.source
      ? event.source.id + ':' + String(data.checkId)
      : null;
  if (data?.type === 'CANCEL_SHELL_CHECK' && checkKey) shellChecks.get(checkKey)?.abort();
  if (data?.type === 'CHECK_SHELL') {
    const abort = new AbortController();
    if (checkKey) shellChecks.set(checkKey, abort);
    event.waitUntil(
      (async () => {
        try {
          // Older pages omit verifyBytes; retain their full-integrity contract.
          const verifyBytes = data.verifyBytes !== false;
          const ready = await completeCache(false, verifyBytes, abort.signal);
          if (abort.signal.aborted) return;
          const fontsReady = await completeCache(true, verifyBytes, abort.signal);
          if (!abort.signal.aborted)
            event.ports[0]?.postMessage({ buildId: __BUILD_ID__, ready, fontsReady });
        } catch {
          if (!abort.signal.aborted)
            event.ports[0]?.postMessage({
              buildId: __BUILD_ID__,
              ready: false,
              fontsReady: false,
            });
        } finally {
          if (checkKey && shellChecks.get(checkKey) === abort) shellChecks.delete(checkKey);
        }
      })(),
    );
  }
  if (data?.type === 'REPAIR_SHELL')
    event.waitUntil(
      (async () => {
        if (data.buildId !== __BUILD_ID__) {
          event.ports[0]?.postMessage({
            ok: false,
            message: '应用版本已变化，请先更新应用后重试。',
          });
          return;
        }
        try {
          await repairCache();
          event.ports[0]?.postMessage({ ok: true });
        } catch {
          event.ports[0]?.postMessage({
            ok: false,
            message: '离线资源尚未准备完整，请检查连接、存储空间或应用更新后重试。',
          });
        }
      })(),
    );
  if (
    data?.type === 'DATABASE_READY' &&
    data.buildId === __BUILD_ID__ &&
    event.source &&
    'id' in event.source
  ) {
    readyClients.add(event.source.id);
    event.waitUntil(pruneShells());
  }
  if (data?.type === 'REQUEST_UPDATE')
    event.waitUntil(
      (async () => {
        if (update || activating) return;
        const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        if (!clients.length || update || activating) return;
        update = {
          id: String(data.requestId),
          participants: new Set(clients.map((client) => client.id)),
          pending: new Set(clients.map((client) => client.id)),
          timer: setTimeout(() => {
            void blockUpdate();
          }, 8000),
        };
        // Every page we prepare must have a vote in this same attempt.
        await broadcast({ type: 'PREPARE_UPDATE', requestId: update.id }, clients);
      })(),
    );
  if (data?.type === 'UPDATE_ACK')
    event.waitUntil(
      (async () => {
        if (
          !update ||
          data.requestId !== update.id ||
          !event.source ||
          !('id' in event.source) ||
          !update.pending.has(event.source.id)
        )
          return;
        if (data.ok !== true) {
          await blockUpdate();
          return;
        }
        const attempt = update;
        attempt.pending.delete(event.source.id);
        if (!attempt.pending.size) {
          const clients = await self.clients.matchAll({
            type: 'window',
            includeUncontrolled: true,
          });
          // The timeout or a later request can supersede this asynchronous check.
          if (update !== attempt) return;
          if (clients.some((client) => !attempt.participants.has(client.id))) {
            await blockUpdate();
            return;
          }
          clearTimeout(attempt.timer);
          update = null;
          activating = true;
          await self.skipWaiting();
        }
      })(),
    );
});
