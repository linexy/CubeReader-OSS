import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createApplication } from '../../apps/server/src/app';
import { readConfig } from '../../apps/server/src/config';
import {
  BookSchema,
  SyncResponseSchema,
  type Annotation,
  type AnnotationValue,
  type Book,
  type SyncMutation,
  type SyncRequest,
  type ReadingStateValue,
} from '../../packages/shared/src';
import { makeEpub } from './epub';

export async function syncFixture() {
  const directory = await mkdtemp(path.join(tmpdir(), 'cubereader-sync-'));
  const origin = 'http://localhost:5173';
  const application = await createApplication(
    readConfig({ NODE_ENV: 'test', APP_ORIGIN: origin, DATA_DIR: directory, LOG_LEVEL: 'silent' }),
    { maintenanceTimer: false },
  );
  const json = (url: string, body: unknown, method = 'POST') =>
    application.app.request('/api/v1' + url, {
      method,
      headers: {
        Origin: origin,
        'Content-Type': 'application/json',
        'X-Sync-Epoch': application.repository.metadata().syncEpoch,
      },
      body: JSON.stringify(body),
    });
  const upload = async () => {
    const form = new FormData();
    form.set(
      'file',
      new File([Uint8Array.from(makeEpub()).buffer], 'sync.epub', { type: 'application/epub+zip' }),
    );
    const response = await application.app.request('/api/v1/books', {
      method: 'POST',
      headers: { Origin: origin, 'X-Sync-Epoch': application.repository.metadata().syncEpoch },
      body: form,
    });
    const { data } = await response.json();
    return BookSchema.parse(data);
  };
  const book = await upload();
  const epoch = application.repository.metadata().syncEpoch;
  const deviceA = randomUUID(),
    deviceB = randomUUID();
  const request = (
    mutations: SyncMutation[] = [],
    options: Partial<SyncRequest> = {},
  ): SyncRequest => ({
    protocolVersion: 1,
    syncEpoch: epoch,
    deviceId: deviceA,
    lastServerSeq: 0,
    mutations,
    ...options,
  });
  const sync = async (mutations: SyncMutation[] = [], options: Partial<SyncRequest> = {}) => {
    const response = await json('/sync', request(mutations, options));
    const value = await response.json();
    if (!response.ok) throw new Error(JSON.stringify(value));
    return SyncResponseSchema.parse(value.data);
  };
  return {
    ...application,
    directory,
    origin,
    book,
    epoch,
    deviceA,
    deviceB,
    request,
    json,
    upload,
    send: sync,
    async dispose() {
      await application.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
export type SyncFixture = Awaited<ReturnType<typeof syncFixture>>;
export const location = (book: Pick<Book, 'id'>, progress: number): ReadingStateValue => ({
  bookId: book.id,
  cfi: `epubcfi(/6/2!/4/2:${Math.round(progress * 100)})`,
  chapterHref: 'chapter.xhtml',
  sectionIndex: 0,
  progress,
});
export function progressMutation(
  book: Pick<Book, 'id'>,
  progress: number,
  baseRevision = 0,
): Extract<SyncMutation, { entityType: 'reading_state' }> {
  const { bookId: _bookId, ...payload } = location(book, progress);
  return {
    entityType: 'reading_state',
    entityId: book.id,
    operation: 'upsert',
    payload,
    mutationId: randomUUID(),
    baseRevision,
    clientUpdatedAt: Date.now(),
  };
}
export function newNote(book: Pick<Book, 'id'>): AnnotationValue {
  return {
    id: randomUUID(),
    bookId: book.id,
    kind: 'highlight',
    color: '#ffe46b',
    note: '原始想法',
    cfi: 'epubcfi(/6/2!/4/2:0,/1:0,/1:5)',
    chapterHref: 'chapter.xhtml',
    quoteExact: '山间来信',
    quotePrefix: null,
    quoteSuffix: null,
    createdAt: 100,
    deletedAt: null,
  };
}
export function createNote(value: AnnotationValue): SyncMutation {
  const { id, bookId, deletedAt: _deletedAt, ...payload } = value;
  return {
    entityType: 'annotation',
    entityId: id,
    bookId,
    operation: 'create',
    payload,
    mutationId: randomUUID(),
    baseRevision: 0,
    clientUpdatedAt: 100,
  };
}
export function patchNote(
  value: Annotation | AnnotationValue,
  patch: { note?: string | null; color?: string; kind?: 'highlight' | 'underline' | 'wavy' },
  baseRevision = 'revision' in value ? value.revision : 1,
): SyncMutation {
  return {
    entityType: 'annotation',
    entityId: value.id,
    bookId: value.bookId,
    operation: 'patch',
    payload: patch,
    mutationId: randomUUID(),
    baseRevision,
    clientUpdatedAt: 100,
  };
}
export function deleteNote(value: AnnotationValue, baseRevision = 1): SyncMutation {
  return {
    entityType: 'annotation',
    entityId: value.id,
    bookId: value.bookId,
    operation: 'delete',
    mutationId: randomUUID(),
    baseRevision,
    clientUpdatedAt: 100,
  };
}
