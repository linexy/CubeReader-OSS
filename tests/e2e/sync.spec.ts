import { expect, type Page } from '@playwright/test';
import { test } from '../helpers/isolatedTest';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  login,
  upload,
  open,
  waitForReader,
  showReaderControls,
  saved,
  localActions,
} from '../helpers/reader';
import type {} from '../helpers/sync-harness';
import { newNote, createNote } from '../helpers/sync';

async function harness(page: Page, names: string[]) {
  const manifest = JSON.parse(
    await readFile('apps/web/dist/.vite/manifest.json', 'utf8'),
  ) as Record<string, { src?: string; file: string }>;
  const entry = Object.values(manifest).find((value) => value.src?.endsWith('sync-harness.ts'));
  if (!entry) throw new Error('Build the reader-test entry first');
  await page.addScriptTag({ type: 'module', url: '/' + entry.file });
  await expect.poll(() => page.evaluate(() => !!window.syncHarness)).toBe(true);
  for (const name of names) await page.evaluate((name) => window.syncHarness.init(name), name);
}
async function setup(page: Page) {
  await login(page);
  await upload(page);
  const bookId = new URL(page.url()).pathname.split('/').at(-1)!;
  const a = 'm7-a-' + randomUUID(),
    b = 'm7-b-' + randomUUID();
  await harness(page, [a, b]);
  return { bookId, a, b };
}
const state = (page: Page, name: string) =>
  page.evaluate((name) => window.syncHarness.state(name), name);
const flush = (page: Page, name: string) =>
  page.evaluate((name) => window.syncHarness.flush(name), name);
const progress = (page: Page, name: string, bookId: string, value: number) =>
  page.evaluate(({ name, bookId, value }) => window.syncHarness.progress(name, bookId, value), {
    name,
    bookId,
    value,
  });

test('sequential device stores receive the latest saved progress, including backward rereading', async ({
  page,
}) => {
  const { bookId, a, b } = await setup(page);
  await progress(page, a, bookId, 0.75);
  await flush(page, a);
  await flush(page, b);
  expect(
    (await state(page, b)).reading.find((row) => row.bookId === bookId)?.effective?.progress,
  ).toBe(0.75);
  await progress(page, b, bookId, 0.2);
  await flush(page, b);
  await flush(page, a);
  expect(
    (await state(page, a)).reading.find((row) => row.bookId === bookId)?.canonical?.progress,
  ).toBe(0.2);
  expect((await state(page, a)).recoveries).toEqual([]);
});

test('saved notes and style reach another device, followed by deletion', async ({ page }) => {
  const { bookId, a, b } = await setup(page);
  const input = newNote({ id: bookId });
  const { id: _id, deletedAt: _deletedAt, createdAt: _createdAt, ...value } = input;
  const created = await page.evaluate(({ a, value }) => window.syncHarness.create(a, value), {
    a,
    value,
  });
  const id = created.value.id;
  await flush(page, a);
  await flush(page, b);
  await page.evaluate(
    ({ b, id }) => window.syncHarness.patch(b, id, { note: '手机上接着写的完整想法。' }),
    { b, id },
  );
  await flush(page, b);
  await flush(page, a);
  await page.evaluate(
    ({ a, id }) => window.syncHarness.patch(a, id, { color: '#abcdef', kind: 'wavy' }),
    { a, id },
  );
  await flush(page, a);
  await flush(page, b);
  expect((await state(page, b)).annotations.find((row) => row.id === id)?.canonical).toMatchObject({
    color: '#abcdef',
    kind: 'wavy',
    note: '手机上接着写的完整想法。',
  });
  await page.evaluate(({ b, id }) => window.syncHarness.delete(b, id), { b, id });
  await flush(page, b);
  await flush(page, a);
  const result = await state(page, a);
  expect(result.annotations.find((row) => row.id === id)?.effective?.deletedAt).not.toBeNull();
  expect(result.intents).toEqual([]);
  expect(result.recoveries).toEqual([]);
});

test('a successful request with a lost response retries the same frozen mutation after reopening', async ({
  page,
}) => {
  const { bookId, a } = await setup(page);
  await progress(page, a, bookId, 0.5);
  const sent = await page.evaluate((name) => window.syncHarness.sendWithoutAck(name), a);
  const frozen = (await state(page, a)).intents[0]!.frozen;
  expect(sent).toEqual([frozen]);
  await page.evaluate((name) => window.syncHarness.close(name), a);
  await page.reload();
  await harness(page, [a]);
  expect((await state(page, a)).intents[0]?.frozen).toEqual(frozen);
  await flush(page, a);
  const result = await state(page, a);
  expect(result.intents).toEqual([]);
  expect(result.reading.find((row) => row.bookId === bookId)?.canonical?.revision).toBe(1);
});

test('closing a page inside a local or ACK transaction preserves the committed database boundary', async ({
  page,
  context,
}) => {
  test.setTimeout(75_000);
  const { bookId, a } = await setup(page);
  const url = page.url();
  await page.evaluate(({ a, bookId }) => window.syncHarness.interruptCommit(a, bookId), {
    a,
    bookId,
  });
  await page.close();
  let reopened = await context.newPage();
  await reopened.goto(url);
  await harness(reopened, [a]);
  expect((await state(reopened, a)).reading.find((row) => row.bookId === bookId)).toBeUndefined();
  expect((await state(reopened, a)).intents).toEqual([]);
  await progress(reopened, a, bookId, 0.4);
  await reopened.evaluate((name) => window.syncHarness.interruptAck(name), a);
  await reopened.close();
  reopened = await context.newPage();
  await reopened.goto(url);
  await harness(reopened, [a]);
  const before = await state(reopened, a);
  expect(before.intents[0]?.status).toBe('inflight');
  expect(before.reading.find((row) => row.bookId === bookId)?.canonical).toBeNull();
  // The prior page is gone. Explicitly expire its test lease instead of waiting 15 seconds.
  await reopened.evaluate((name) => window.syncHarness.takeLease(name), a);
  await flush(reopened, a);
  expect((await state(reopened, a)).intents).toEqual([]);
  expect(
    (await state(reopened, a)).reading.find((row) => row.bookId === bookId)?.canonical?.revision,
  ).toBe(1);
});

for (const webLocks of [true, false])
  test(`two live tabs serialize sends and keep unique entity slots (${webLocks ? 'Web Locks' : 'lease fallback'})`, async ({
    page,
    context,
  }) => {
    if (!webLocks)
      await context.addInitScript(() =>
        Object.defineProperty(navigator, 'locks', { value: undefined }),
      );
    const { bookId, a } = await setup(page);
    const second = await context.newPage();
    await second.goto(page.url());
    await harness(second, [a]);
    const requests: string[] = [];
    for (const tab of [page, second])
      tab.on('request', (request) => {
        if (!request.url().endsWith('/api/v1/sync')) return;
        const body = request.postDataJSON() as { mutations: { mutationId: string }[] };
        requests.push(...body.mutations.map((value) => value.mutationId));
      });
    await Promise.all([progress(page, a, bookId, 0.4), progress(second, a, bookId, 0.5)]);
    expect((await state(page, a)).intents).toHaveLength(1);
    await Promise.all([flush(page, a), flush(second, a)]);
    expect((await state(page, a)).intents).toEqual([]);
    expect(requests).toHaveLength(1);
    await second.close();
  });

test('restoring reading progress creates no new reading action and manual sync is available', async ({
  page,
}, info) => {
  await login(page);
  await upload(page);
  const bookId = new URL(page.url()).pathname.split('/').at(-1)!;
  await open(page);
  await page.getByRole('button', { name: '目录', exact: true }).click();
  await page.getByRole('button', { name: '第二章', exact: true }).click();
  await saved(page);
  await expect
    .poll(
      async () =>
        (await localActions(page)).find((item) => item.entityId === bookId)?.desired.value
          .chapterHref,
    )
    .toBe('OPS/second.xhtml');
  const before = await localActions(page);
  await page.goto('/settings/device');
  await expect(page.getByText('笔记与阅读位置已同步', { exact: true })).toBeVisible();
  const synchronized = page.waitForResponse(
    (response) => response.url().endsWith('/api/v1/sync') && response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: '立即同步', exact: true }).click();
  expect((await synchronized).ok()).toBe(true);
  await expect(page.getByRole('button', { name: '立即同步', exact: true })).toBeEnabled();
  await expect(page.getByText('笔记与阅读位置已同步', { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 320, height: 812 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({
    path: 'output/playwright/m7-simple-sync-320-' + info.project.name + '.png',
    fullPage: true,
  });
  await expect(page.getByRole('link', { name: /可找回/ })).toHaveCount(0);
  await page.goto('/read/' + bookId);
  await waitForReader(page);
  expect(await localActions(page)).toEqual(before);
  await showReaderControls(page);
  await page.getByRole('button', { name: '笔记', exact: true }).click();
  await expect(
    page.getByRole('complementary', { name: '本书笔记' }).getByText('位置已同步', { exact: true }),
  ).toBeVisible();
});

test('offline notebook edits upload on reconnect and appear in a separate browser profile', async ({
  page,
  context,
  browser,
}) => {
  test.setTimeout(75_000);
  await login(page);
  await upload(page);
  const bookId = new URL(page.url()).pathname.split('/').at(-1)!;
  const origin = new URL(page.url()).origin;
  const bootstrap = (await (await page.request.get(origin + '/api/v1/bootstrap')).json()).data;
  const note = newNote({ id: bookId });
  const seeded = await page.request.post(origin + '/api/v1/sync', {
    headers: { Origin: origin },
    data: {
      protocolVersion: 1,
      syncEpoch: bootstrap.syncEpoch,
      deviceId: randomUUID(),
      lastServerSeq: bootstrap.serverHeadSeq,
      mutations: [createNote(note)],
    },
  });
  expect(seeded.ok()).toBe(true);
  await page.goto('/notebook?manage=true&book=' + bookId);
  // A document replacement may wait for an interrupted sender's 15-second lease.
  await expect(page.getByTestId('notebook-entry')).toContainText(note.note!, { timeout: 30_000 });
  await context.setOffline(true);
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  await page.getByLabel('想法', { exact: true }).fill('断网时写下的想法，联网后自动同步。');
  await page.getByRole('button', { name: '保存笔记', exact: true }).click();
  await expect(page.getByTestId('notebook-entry')).toContainText('断网时写下的想法');
  await context.setOffline(false);
  await expect
    .poll(
      async () => {
        const snapshot = (await (await page.request.get(origin + '/api/v1/bootstrap')).json()).data;
        return snapshot.annotations.find((item: { id: string }) => item.id === note.id)?.note;
      },
      { timeout: 30_000 },
    )
    .toBe('断网时写下的想法，联网后自动同步。');
  const secondContext = await browser.newContext({ baseURL: origin, ignoreHTTPSErrors: true });
  try {
    const second = await secondContext.newPage();
    await login(second);
    await second.goto('/notebook?manage=true&book=' + bookId);
    await expect(second.getByTestId('notebook-entry')).toContainText('断网时写下的想法');
    await second.getByRole('button', { name: '编辑', exact: true }).click();
    await second.getByLabel('想法', { exact: true }).fill('另一台设备上继续完善的想法。');
    await second.getByRole('button', { name: '保存笔记', exact: true }).click();
    await expect
      .poll(async () => {
        const snapshot = (await (await page.request.get(origin + '/api/v1/bootstrap')).json()).data;
        return snapshot.annotations.find((item: { id: string }) => item.id === note.id)?.note;
      })
      .toBe('另一台设备上继续完善的想法。');
    await page.reload();
    await expect(page.getByTestId('notebook-entry')).toContainText('另一台设备上继续完善的想法。', {
      timeout: 30_000,
    });
    await expect(page.getByRole('button', { name: '草稿 0', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /可找回/ })).toHaveCount(0);
  } finally {
    await secondContext.close();
  }
});

test('reading time accumulates across device stores and remains stable after reconnects', async ({
  page,
}) => {
  const { bookId, a, b } = await setup(page);
  const ids: string[] = await page.evaluate(
    async ({ bookId, a, b }) => [
      await window.syncHarness.recordTime(a, bookId, 10_000),
      await window.syncHarness.recordTime(b, bookId, 20_000),
    ],
    { bookId, a, b },
  );
  await flush(page, a);
  await flush(page, b);
  await flush(page, a);
  for (const name of [a, b]) {
    const rows = (await state(page, name)).readingTime.filter((row) => ids.includes(row.id));
    expect(rows).toHaveLength(2);
    expect(rows.reduce((sum, row) => sum + row.durationMs, 0)).toBe(30_000);
  }
  await page.evaluate(async (name) => {
    await window.syncHarness.close(name);
    await window.syncHarness.init(name);
  }, a);
  await flush(page, a);
  await flush(page, b);
  const rows = (await state(page, b)).readingTime.filter((row) => ids.includes(row.id));
  expect(rows.reduce((sum, row) => sum + row.durationMs, 0)).toBe(30_000);
});
