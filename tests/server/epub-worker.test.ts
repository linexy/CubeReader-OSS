import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { readConfig, type Config } from '../../apps/server/src/config';
import { EpubService } from '../../apps/server/src/services/EpubService';
import { corruptCentralEntry, makeEpub } from '../helpers/epub';

let directory: string;
let config: Config;
let service: EpubService;
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'cubereader-epub-worker-'));
  config = readConfig({
    NODE_ENV: 'test',
    APP_ORIGIN: 'http://localhost:5173',
    DATA_DIR: directory,
  });
  service = new EpubService(config);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await service.close();
  await rm(directory, { recursive: true, force: true });
});
async function stage(title: string, bytes = makeEpub({ title })) {
  const folder = path.join(directory, title);
  await mkdir(folder);
  const file = path.join(folder, 'book.epub');
  await writeFile(file, bytes);
  return { file, folder };
}
const inspect = (book: Awaited<ReturnType<typeof stage>>, signal = new AbortController().signal) =>
  service.inspect(book.file, book.folder, signal);

it('isolates queued results and accepts a valid book after rejecting a corrupt archive', async () => {
  const release = service.prepare();
  const broken = await stage('broken', corruptCentralEntry(makeEpub(), 'OPS/chapter.xhtml', 'crc'));
  const valid = await stage('valid');
  const later = await stage('later');
  try {
    const results = Promise.allSettled([inspect(broken), inspect(valid)]);
    await expect(inspect(later)).rejects.toMatchObject({ code: 'UPLOAD_BUSY' });
    expect(await results).toMatchObject([
      { status: 'rejected', reason: { code: 'INVALID_EPUB' } },
      { status: 'fulfilled', value: { title: 'valid', hasCover: true } },
    ]);
    await expect(inspect(later)).resolves.toMatchObject({ title: 'later', hasCover: true });
  } finally {
    release();
  }
});

it('stops an in-flight parser on cancellation before its staging directory can be removed', async () => {
  const book = await stage('cancelled');
  const next = await stage('after-cancel');
  const controller = new AbortController();
  const reason = new DOMException('Cancelled import', 'AbortError');
  const post = Worker.prototype.postMessage;
  vi.spyOn(Worker.prototype, 'postMessage').mockImplementationOnce(function (
    this: Worker,
    message,
    transfer,
  ) {
    post.call(this, message, transfer);
    controller.abort(reason);
  });
  await expect(inspect(book, controller.signal)).rejects.toBe(reason);
  await rm(book.folder, { recursive: true });
  await expect(inspect(next)).resolves.toMatchObject({ title: 'after-cancel', hasCover: true });
});

it('replaces a timed-out parser and completes the next import', async () => {
  const book = await stage('timed-out');
  const next = await stage('after-timeout');
  config.validationTimeoutMs = 1;
  await expect(inspect(book)).rejects.toMatchObject({ code: 'EPUB_VALIDATION_TIMEOUT' });
  await rm(book.folder, { recursive: true });
  config.validationTimeoutMs = 15_000;
  await expect(inspect(next)).resolves.toMatchObject({ title: 'after-timeout', hasCover: true });
});
