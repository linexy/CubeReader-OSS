// Minimal independent reproduction. It does not change CubeReader's CSP or cache policy.
import { webkit } from '@playwright/test';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';

const worker = `
self.addEventListener('install', e => e.waitUntil(self.skipWaiting()));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  if (e.request.mode === 'navigate')
    e.respondWith(new Response('<!doctype html><h1>worker response</h1>', { headers: { 'Content-Type': 'text/html' } }));
});
`;
const server = createServer((request, response) => {
  if (request.url === '/sw.js') {
    response.writeHead(200, {
      'Content-Type': 'application/javascript',
      'Cache-Control': 'no-store',
    });
    response.end(worker);
  } else {
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end('<!doctype html><h1>network response</h1>');
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
if (!address || typeof address === 'string') throw new Error('No listener');
const origin = 'http://127.0.0.1:' + address.port;
let stopped = false;
const stop = async () => {
  if (stopped) return;
  stopped = true;
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
};
const browser = await webkit.launch();
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(origin);
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller)
      await new Promise((resolve) =>
        navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }),
      );
  });
  await page.reload();
  assert.equal(await page.locator('h1').textContent(), 'worker response');
  const results = {
    browser: browser.version(),
    setOffline: '',
    inspectorRoute: '',
    stoppedServer: '',
  };
  await context.setOffline(true);
  try {
    await page.reload({ timeout: 5000 });
    results.setOffline = await page.locator('h1').innerText();
  } catch (error) {
    results.setOffline = String(error).split('\n')[0];
  }
  await context.setOffline(false);
  await page.goto(origin + '/online');
  await context.route('**/*', (route) => route.abort('internetdisconnected'));
  try {
    await page.reload({ timeout: 5000 });
    results.inspectorRoute = await page.locator('h1').innerText();
  } catch (error) {
    results.inspectorRoute = String(error).split('\n')[0];
  }
  await context.unrouteAll({ behavior: 'wait' });
  await page.goto(origin + '/before-stop');
  await stop();
  await page.goto(origin + '/server-stopped');
  results.stoppedServer = await page.locator('h1').innerText();
  assert.equal(results.stoppedServer, 'worker response');
  console.log(JSON.stringify(results, null, 2));
} finally {
  await browser.close();
  await stop();
}
