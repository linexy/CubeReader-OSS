import { webkit } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
const server = createServer((_req, res) => res.end('<!doctype html><title>Blob probe</title>'));
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const profile = await mkdtemp(path.join(tmpdir(), 'cubereader-blob-'));
async function probe(context) {
  const page = await context.newPage();
  await page.goto(origin);
  return page.evaluate(async () => {
    const req = indexedDB.open('blob-probe');
    req.onupgradeneeded = () => req.result.createObjectStore('files');
    const db = await new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const tx = db.transaction('files', 'readwrite');
    tx.objectStore('files').put(new Blob(['hello']), 'book');
    return new Promise((resolve) => {
      tx.oncomplete = () => {
        db.close();
        resolve('stored');
      };
      tx.onabort = () => {
        const result = String(tx.error);
        db.close();
        resolve(result);
      };
    });
  });
}
const browser = await webkit.launch();
try {
  const ephemeral = await browser.newContext();
  console.log(JSON.stringify({ browser: browser.version(), ephemeral: await probe(ephemeral) }));
  await ephemeral.close();
  const persistent = await webkit.launchPersistentContext(profile);
  try {
    console.log(JSON.stringify({ persistent: await probe(persistent) }));
  } finally {
    await persistent.close();
  }
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  await rm(profile, { recursive: true, force: true });
}
