import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type {
  Annotation,
  AnnotationValue,
  Book,
  BootstrapResponse,
  RecoveryItem,
} from '../../packages/shared/src';
import { ReaderDatabase } from '../../apps/web/src/db/database';
import {
  LocalLibraryRepository,
  annotationValue,
} from '../../apps/web/src/db/repositories/LibraryRepository';
import {
  LocalAnnotationService,
  type NewAnnotation,
} from '../../apps/web/src/local/LocalAnnotationService';
import { NotebookRepository } from '../../apps/web/src/db/repositories/NotebookRepository';
import { exportNotebook } from '../../apps/web/src/features/notebook/export';
import { anchorFingerprint, anchorInput } from '../../apps/web/src/reader/anchors';
import { ENGINE_VERSION, TRANSFORM_VERSION } from '../../apps/web/src/reader/engine/versions';
import { AnnotationController } from '../../apps/web/src/reader/AnnotationController';
import type { ReaderEngine } from '../../apps/web/src/reader/engine/ReaderEngine';
import type {
  ReaderAnchorInput,
  ReaderAnchorResult,
  ReaderAnnotation,
} from '../../apps/web/src/reader/engine/types';

let db: ReaderDatabase, service: LocalAnnotationService, library: LocalLibraryRepository;
let book: Book, snapshot: BootstrapResponse;
const originalCfi = 'epubcfi(/6/2!/4/2,/1:0,/1:8)';
const input = (): NewAnnotation => ({
  bookId: book.id,
  kind: 'highlight',
  color: '#e5b756',
  cfi: originalCfi,
  chapterHref: 'OPS/chapter.xhtml',
  quoteExact: '山间的文字 😀',
  quotePrefix: '清晨',
  quoteSuffix: '继续阅读',
  note: null,
});
beforeEach(async () => {
  db = new ReaderDatabase(`annotations-${randomUUID()}`);
  await db.initialize();
  service = new LocalAnnotationService(db);
  library = new LocalLibraryRepository(db);
  book = {
    id: randomUUID(),
    sha256: 'a'.repeat(64),
    title: '山间来信',
    author: '本地书样',
    language: 'zh-CN',
    identifier: null,
    publisher: null,
    fileSize: 4,
    hasCover: false,
    coverMediaType: null,
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
  };
  snapshot = {
    protocolVersion: 1,
    syncEpoch: randomUUID(),
    serverHeadSeq: 1,
    books: [book],
    annotations: [],
    readingStates: [],
    recoveryItems: [],
  };
  await library.installBootstrap(snapshot, await library.context());
});
afterEach(async () => {
  db.close();
  await db.delete();
});
async function canonical(): Promise<Annotation> {
  const value = {
    ...input(),
    id: randomUUID(),
    createdAt: 1,
    deletedAt: null,
    revision: 3,
    fieldRevisions: { kind: 1, color: 2, note: 3, deletedAt: 1 },
    originDeviceId: randomUUID(),
    clientUpdatedAt: 1,
    serverUpdatedAt: 1,
  } satisfies Annotation;
  await library.installBootstrap(
    { ...snapshot, annotations: [value], serverHeadSeq: 3 },
    await library.context(),
  );
  return value;
}
const queued = async () =>
  (await db.mutations.toArray()).find((intent) => intent.status === 'queued')!;

describe('annotation transactions', () => {
  it.each(['create', 'patch', 'quoted create'] as const)(
    'rejects an oversized UTF-8 %s before committing and retains the complete editor draft',
    async (operation) => {
      const value = await canonical();
      const note = operation === 'quoted create' ? '\u0000'.repeat(240_000) : '中'.repeat(750_000);
      const quoteExact = operation === 'quoted create' ? '引'.repeat(230_000) : value.quoteExact;
      const desired = { ...annotationValue(value), note, quoteExact };
      const source = { syncEpoch: snapshot.syncEpoch, bookSha256: book.sha256 };
      const draftId = randomUUID();
      await service.saveEditorDraft(
        draftId,
        { entityType: 'annotation', operation: 'create', value: desired },
        source,
      );
      const before = await db.annotations.toArray();
      const outcome = await (
        operation === 'patch'
          ? service.patch(value.id, { note }, { source, draftId })
          : service.create({ ...input(), note, quoteExact }, { source, draftId })
      ).then(
        () => 'saved',
        (error: Error) => error.message,
      );
      expect(outcome).toContain('内容过长');
      expect(await db.annotations.toArray()).toEqual(before);
      expect(await db.mutations.count()).toBe(0);
      expect((await db.localRecoveries.get(draftId))?.draft.value).toEqual(desired);
      await service.patch(value.id, { note: '缩短后保存' }, { source, draftId });
      expect((await db.annotations.get(value.id))?.effective?.note).toBe('缩短后保存');
      expect(await db.localRecoveries.get(draftId)).toBeUndefined();
    },
  );
  it('creates once, folds edits into the unsent create and atomically cancels an unsent deletion', async () => {
    const { value } = await service.create(input());
    const first = await queued();
    expect(first).toMatchObject({
      baseRevision: 0,
      expectedBefore: null,
      desired: { operation: 'create', value },
    });
    await service.patch(value.id, { note: '第一份想法', color: '#6c9ed8' });
    expect(await db.mutations.count()).toBe(1);
    expect(await queued()).toMatchObject({
      id: first.id,
      expectedBefore: null,
      desired: {
        operation: 'create',
        value: { note: '第一份想法', color: '#6c9ed8', cfi: originalCfi },
      },
    });
    await service.delete(value.id);
    expect(await db.annotations.count()).toBe(0);
    expect(await db.mutations.count()).toBe(0);
  });
  it('rolls back the queued intent when saving the annotation fails, and can retry without duplicates', async () => {
    const fail = () => {
      throw new DOMException('Disk full', 'QuotaExceededError');
    };
    db.annotations.hook('creating', fail);
    await expect(service.create(input())).rejects.toThrow('Disk full');
    expect(await db.annotations.count()).toBe(0);
    expect(await db.mutations.count()).toBe(0);
    db.annotations.hook('creating').unsubscribe(fail);
    await service.create(input());
    expect(await db.annotations.count()).toBe(1);
    expect(await db.mutations.count()).toBe(1);
  });
  it('retains an editor draft when saving the annotation fails', async () => {
    const value = await canonical(),
      draftId = randomUUID();
    const source = { syncEpoch: snapshot.syncEpoch, bookSha256: book.sha256 };
    await service.saveEditorDraft(
      draftId,
      {
        entityType: 'annotation',
        operation: 'patch',
        value: { ...annotationValue(value), note: '不能丢掉的草稿' },
        patch: { note: '不能丢掉的草稿' },
      },
      source,
      annotationValue(value),
    );
    const fail = () => {
      throw new DOMException('Disk full', 'QuotaExceededError');
    };
    db.annotations.hook('updating', fail);
    await expect(
      service.patch(value.id, { note: '不能丢掉的草稿' }, { draftId, source }),
    ).rejects.toThrow('Disk full');
    db.annotations.hook('updating').unsubscribe(fail);
    expect((await db.annotations.get(value.id))?.effective?.note).toBeNull();
    expect(await db.mutations.count()).toBe(0);
    expect((await db.localRecoveries.get(draftId))?.draft.value).toMatchObject({
      note: '不能丢掉的草稿',
    });
    expect((await db.localRecoveries.get(draftId))?.editorBasis).toEqual(annotationValue(value));
    await service.patch(value.id, { note: '不能丢掉的草稿' }, { draftId, source });
    expect(await db.localRecoveries.get(draftId)).toBeUndefined();
    expect((await db.annotations.get(value.id))?.effective?.note).toBe('不能丢掉的草稿');
  });
  it('coalesces rapid edits and sends only the fields the user changed', async () => {
    const value = await canonical();
    await service.patch(value.id, { color: '#6c9ed8' });
    const first = await queued();
    const incoming = {
      ...value,
      note: '另一处已保存的想法',
      revision: 4,
      fieldRevisions: { ...value.fieldRevisions, note: 4 },
    };
    await library.installBootstrap(
      { ...snapshot, annotations: [incoming], serverHeadSeq: 4 },
      await library.context(),
    );
    await Promise.all(
      Array.from({ length: 20 }, (_, i) => service.patch(value.id, { note: `连续编辑 ${i}` })),
    );
    const intent = await queued();
    expect(intent).toMatchObject({
      id: first.id,
      baseRevision: 3,
      queuedAt: first.queuedAt,
      expectedBefore: null,
      desired: { operation: 'patch', patch: { note: '连续编辑 19', color: '#6c9ed8' } },
    });
    if (intent.desired.entityType !== 'annotation') throw new Error('annotation expected');
    expect(Object.keys(intent.desired.patch!)).toEqual(['color', 'note']);
    expect(intent.desired.value.cfi).toBe(originalCfi);
    expect((await db.annotations.get(value.id))?.canonical).toEqual(incoming);
    await service.patch(value.id, { note: null });
    expect((await queued()).desired.value).toMatchObject({ note: null });
  });
  it('never rewrites an in-flight create when the user edits then deletes it', async () => {
    const { value } = await service.create(input()),
      first = await queued();
    const frozen = {
      mutationId: first.id,
      entityType: 'annotation' as const,
      entityId: value.id,
      bookId: book.id,
      operation: 'create' as const,
      baseRevision: 0,
      clientUpdatedAt: first.clientUpdatedAt,
      payload: { ...input(), createdAt: value.createdAt },
    };
    await db.mutations.update(first.id, {
      status: 'inflight',
      slotKey: `${snapshot.syncEpoch}:annotation:${value.id}:inflight`,
      frozen,
    });
    const before = await db.mutations.get(first.id);
    await service.patch(value.id, { note: '发送期间继续编辑' });
    const next = await queued();
    expect(next).toMatchObject({
      dependsOnMutationId: first.id,
      baseRevision: null,
      expectedBefore: null,
      desired: { operation: 'patch', patch: { note: '发送期间继续编辑' } },
    });
    await service.delete(value.id);
    expect(await db.mutations.get(first.id)).toEqual(before);
    expect(await queued()).toMatchObject({
      id: next.id,
      dependsOnMutationId: first.id,
      baseRevision: null,
      expectedBefore: null,
      desired: { operation: 'delete', value: { note: '发送期间继续编辑' } },
    });
    expect((await db.annotations.get(value.id))?.effective?.deletedAt).not.toBeNull();
    expect(await db.mutations.count()).toBe(2);
  });
  it('replaces an unsent patch with deletion while retaining the current note value', async () => {
    const value = await canonical();
    await service.patch(value.id, { color: '#6c9ed8' });
    const first = await queued();
    const incoming = {
      ...value,
      note: '新收到且已经看过的想法',
      revision: 4,
      fieldRevisions: { ...value.fieldRevisions, note: 4 },
    };
    await library.installBootstrap(
      { ...snapshot, annotations: [incoming], serverHeadSeq: 4 },
      await library.context(),
    );
    await service.delete(value.id);
    expect(await queued()).toMatchObject({
      id: first.id,
      baseRevision: 3,
      expectedBefore: null,
      desired: { operation: 'delete', value: { color: '#6c9ed8', note: incoming.note } },
    });
  });
  it('rejects edits to a deleted note without creating recovery copies', async () => {
    const value = await canonical();
    await service.delete(value.id);
    const deletion = await queued();
    await expect(
      service.patch(value.id, { note: '删除后的输入' }, { expected: annotationValue(value) }),
    ).rejects.toThrow('已删除');
    expect(await queued()).toEqual(deletion);
    expect((await db.annotations.get(value.id))?.effective?.deletedAt).not.toBeNull();
    expect(await db.localRecoveries.count()).toBe(0);
  });
  it('rejects another server history and stale editor identity without replacing local data', async () => {
    const value = await canonical();
    const before = await db.annotations.toArray();
    const nextEpoch = randomUUID();
    await expect(
      library.installBootstrap(
        { ...snapshot, syncEpoch: nextEpoch, annotations: [value] },
        await library.context(),
      ),
    ).rejects.toThrow('已暂停同步');
    await expect(
      service.patch(
        value.id,
        { note: '旧编辑器中的想法' },
        {
          source: { syncEpoch: nextEpoch, bookSha256: book.sha256 },
          expected: annotationValue(value),
        },
      ),
    ).rejects.toThrow('连接已变化');
    expect(await db.annotations.toArray()).toEqual(before);
    expect(await db.mutations.count()).toBe(0);
    expect(await db.localRecoveries.count()).toBe(0);
  });
  it('uses the last explicit editor save while keeping original anchors immutable', async () => {
    const value = await canonical();
    await service.patch(value.id, { note: '之前保存的想法', color: '#abcdef' });
    expect(
      (
        await service.patch(
          value.id,
          { note: '当前编辑器的保存' },
          { expected: annotationValue(value) },
        )
      ).status,
    ).toBe('saved');
    expect(await db.mutations.count()).toBe(1);
    expect((await db.annotations.get(value.id))?.effective).toMatchObject({
      note: '当前编辑器的保存',
      color: '#abcdef',
      cfi: value.cfi,
    });
    expect(await db.localRecoveries.count()).toBe(0);
    expect(() => service.patch(value.id, { cfi: 'epubcfi(/6/4)' } as never)).toThrow();
  });
  it('writes drafts without annotations or queue entries and preserves them through reopening', async () => {
    const id = randomUUID(),
      draftId = randomUUID();
    const value: AnnotationValue = {
      ...input(),
      id,
      createdAt: 1,
      deletedAt: null,
      note: '草稿 😀',
    };
    await service.saveEditorDraft(
      draftId,
      { entityType: 'annotation', operation: 'create', value },
      { syncEpoch: snapshot.syncEpoch, bookSha256: book.sha256 },
    );
    expect(await db.annotations.count()).toBe(0);
    expect(await db.mutations.count()).toBe(0);
    const name = db.name;
    db.close();
    db = new ReaderDatabase(name);
    await db.initialize();
    expect((await new NotebookRepository(db).view()).drafts[0]?.draft.value).toEqual(value);
  });
});

it.each(['deleted', 'closed'] as const)(
  'ignores a delayed anchor result after its annotation is %s',
  async (lifecycle) => {
    const { value } = await service.create(input());
    const session = { sessionId: randomUUID(), bookId: book.id };
    const abort = new AbortController();
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    let resolverSignal: AbortSignal | undefined;
    let finished = false;
    const setAnnotations = vi.fn(async (_models: readonly ReaderAnnotation[]) => {});
    const failed = vi.fn();
    const engine = {
      setAnnotations,
      getToc: () => [],
      getTtsChapters: () => [],
      readTtsChapter: async () => ({ index: 0, href: '', title: '', sentences: [], textLength: 0 }),
      findTtsSentence: () => -1,
      setTtsHighlight: () => {},
      getCurrentLocator: () => null,
      resolveAnchors: async function* (
        anchors: readonly ReaderAnchorInput[],
        options: { signal: AbortSignal },
      ): AsyncIterable<ReaderAnchorResult> {
        resolverSignal = options.signal;
        try {
          await pending;
          // Deliberately ignore cancellation to model an already completed engine task.
          yield {
            session,
            annotationId: anchors[0]!.annotationId,
            anchorFingerprint: await anchorFingerprint(anchors[0]!),
            engineVersion: ENGINE_VERSION,
            transformVersion: TRANSFORM_VERSION,
            status: 'resolved',
            resolvedCfi: originalCfi,
            chapterHref: input().chapterHref,
          };
        } finally {
          finished = true;
        }
      },
    } as unknown as ReaderEngine;
    const controller = new AnnotationController(
      db,
      engine,
      session,
      book.sha256,
      abort.signal,
      failed,
    );
    controller.start();
    try {
      await vi.waitFor(() => expect(resolverSignal).toBeDefined());
      if (lifecycle === 'deleted') await service.delete(value.id);
      else abort.abort();
      await vi.waitFor(() => expect(resolverSignal?.aborted).toBe(true));
      const before = await db.mutations.toArray();
      const painted = setAnnotations.mock.calls.length;
      release();
      await vi.waitFor(() => expect(finished).toBe(true));
      expect(await db.anchorResolutions.count()).toBe(0);
      expect(setAnnotations).toHaveBeenCalledTimes(painted);
      expect(setAnnotations.mock.calls.every(([models]) => models.length === 0)).toBe(true);
      expect(await db.mutations.toArray()).toEqual(before);
      expect(failed).not.toHaveBeenCalled();
    } finally {
      release();
      abort.abort();
      controller.close();
    }
  },
);

it('exports original anchors, notes and editor drafts without legacy conflict copies', async () => {
  const { value } = await service.create({
    ...input(),
    note: '<script>不可执行</script>\n真实想法 😀',
  });
  const fingerprint = await anchorFingerprint(anchorInput(value));
  await db.anchorResolutions.put({
    key: 'orphan',
    annotationId: value.id,
    bookId: book.id,
    bookSha256: book.sha256,
    anchorFingerprint: fingerprint,
    engineVersion: ENGINE_VERSION,
    transformVersion: TRANSFORM_VERSION,
    result: { status: 'orphaned', reason: 'ambiguous' },
    checkedAt: 10,
  });
  await service.saveEditorDraft(
    randomUUID(),
    {
      entityType: 'annotation',
      operation: 'patch',
      value: { ...value, note: '本地草稿' },
      patch: { note: '本地草稿' },
    },
    { syncEpoch: snapshot.syncEpoch, bookSha256: book.sha256 },
  );
  const recovery: RecoveryItem = {
    id: randomUUID(),
    sourceEpoch: snapshot.syncEpoch,
    sourceDeviceId: randomUUID(),
    sourceMutationId: null,
    entityId: value.id,
    bookId: book.id,
    bookSha256: book.sha256,
    reason: 'CONFLICT',
    draft: {
      entityType: 'annotation',
      operation: 'patch',
      value: { ...value, note: '服务器保留的冲突副本' },
      patch: { note: '服务器保留的冲突副本' },
    },
    canonical: null,
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    resolvedAt: null,
  };
  await db.recoveryItems.add(recovery);
  const view = await new NotebookRepository(db).view();
  const json = JSON.parse(exportNotebook(view, 'json', book.id));
  expect(json.annotations[0]).toMatchObject({
    cfi: originalCfi,
    quoteExact: value.quoteExact,
    note: value.note,
    anchorResolution: { result: { status: 'orphaned' } },
  });
  expect(json.drafts).toHaveLength(1);
  expect(json).not.toHaveProperty('recoveries');
  expect(await db.recoveryItems.get(recovery.id)).toEqual(recovery);
  const markdown = exportNotebook(view, 'markdown', book.id);
  expect(markdown).toContain('本地草稿');
  expect(markdown).not.toContain('服务器保留的冲突副本');
  expect(markdown).toContain('山间的文字 😀');
  expect(markdown).not.toContain('<script>');
  expect(markdown).toContain('&lt;script&gt;');
  expect(exportNotebook(view, 'json', randomUUID())).not.toContain('本地草稿');
});
