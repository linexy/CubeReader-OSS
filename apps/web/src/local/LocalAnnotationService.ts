import {
  AnnotationPatchSchema,
  AnnotationValueSchema,
  type AnnotationPatch,
  type AnnotationValue,
  type LocalIntent,
  type RecoveryDraft,
} from '@cubereader/shared';
import type { ReaderDatabase } from '../db/database';
import { annotationValue } from '../db/repositories/LibraryRepository';
import type { LocalAnnotationRecord } from '../db/schema';
import { assertSyncableIntent } from '../sync/payload';

export type NewAnnotation = Omit<AnnotationValue, 'id' | 'createdAt' | 'deletedAt'>;
export interface AnnotationSource {
  syncEpoch: string;
  bookSha256: string;
}
export interface AnnotationCommitOptions {
  source?: AnnotationSource;
  /** Original editor value, used to identify a note that is no longer in the local view. */
  expected?: AnnotationValue;
  draftId?: string;
}
export interface AnnotationCommitResult {
  status: 'saved';
  value: AnnotationValue;
}
const fields = ['kind', 'color', 'note'] as const;

/** User annotations and their queued changes commit together; rendering never writes here. */
export class LocalAnnotationService {
  constructor(private readonly db: ReaderDatabase) {}

  create(input: NewAnnotation, options: AnnotationCommitOptions = {}) {
    const value = AnnotationValueSchema.parse({
      ...input,
      id: crypto.randomUUID(),
      createdAt: Date.now(),
      deletedAt: null,
    });
    return this.commit('create', value.id, value, null, options);
  }

  patch(id: string, input: AnnotationPatch, options: AnnotationCommitOptions = {}) {
    return this.commit('patch', id, null, AnnotationPatchSchema.parse(input), options);
  }

  delete(id: string, options: AnnotationCommitOptions = {}) {
    return this.commit('delete', id, null, null, options);
  }

  private commit(
    operation: 'create' | 'patch' | 'delete',
    id: string,
    created: AnnotationValue | null,
    patch: AnnotationPatch | null,
    options: AnnotationCommitOptions,
  ): Promise<AnnotationCommitResult> {
    return this.db.transaction(
      'rw',
      [
        this.db.books,
        this.db.annotations,
        this.db.mutations,
        this.db.syncMeta,
        this.db.localRecoveries,
        this.db.device,
        this.db.anchorResolutions,
      ],
      async () => {
        const meta = await this.db.syncMeta.get('main');
        if (!meta?.syncEpoch || !meta.bootstrapComplete)
          throw new Error('请先完成书库初始化，再保存笔记');
        if (meta.mode === 'upgrade_required') throw new Error('请更新应用后继续保存笔记');
        const record = await this.db.annotations.get(id);
        const before = created ?? record?.effective ?? options.expected;
        if (!before || before.id !== id) throw new Error('这条笔记已不存在，未提交文字仍可复制');
        const book = await this.db.books.get(before.bookId);
        const source = options.source ?? {
          syncEpoch: meta.syncEpoch,
          bookSha256: book?.sha256 ?? '',
        };
        if (!source.bookSha256) throw new Error('无法确认笔记所属书籍，请先导出草稿');
        const now = Date.now();
        const basis = before;
        const value = AnnotationValueSchema.parse(
          operation === 'delete'
            ? { ...basis, deletedAt: now }
            : operation === 'patch'
              ? { ...basis, ...patch }
              : before,
        );
        const desired: RecoveryDraft = {
          entityType: 'annotation',
          operation,
          value,
          ...(operation === 'patch' ? { patch: patch! } : {}),
        };
        if (source.syncEpoch !== meta.syncEpoch || meta.mode === 'reconciling')
          throw new Error('书库连接已变化，请稍后重新打开笔记；输入草稿已保留');
        const existing = await this.db.mutations
          .where('[entityType+entityId]')
          .equals(['annotation', id])
          .toArray();
        const queued = existing.find((intent) => intent.status === 'queued');
        const inflight = existing.find((intent) => intent.status === 'inflight');
        if (
          operation === 'delete' &&
          queued?.syncIssue &&
          !inflight &&
          (book?.deletedAt !== null || record?.canonical?.deletedAt != null)
        ) {
          // Only an explicit user deletion may discard isolated text after a remote tombstone.
          await this.db.mutations.delete(queued.id);
          if (!record?.canonical) await this.db.annotations.delete(id);
          else {
            const canonical = annotationValue(record.canonical);
            const deletedAt = canonical.deletedAt ?? now;
            await this.db.annotations.put({
              ...record,
              effective: { ...canonical, deletedAt },
              deletedAt,
              ...(canonical.deletedAt === null ? { localDeletedAt: now } : {}),
            });
          }
          await this.db.anchorResolutions.where('annotationId').equals(id).delete();
          await this.removeEditorDraft(options.draftId);
          return { status: 'saved', value };
        }
        if (!book || book.deletedAt !== null || book.sha256 !== source.bookSha256)
          throw new Error('这本书已移除或文件已变化，无法保存笔记');
        if (
          operation !== 'create' &&
          (!record?.effective ||
            before.deletedAt !== null ||
            (queued?.syncIssue && record.canonical?.deletedAt != null))
        )
          throw new Error('这条笔记已删除，无法保存修改；此设备未同步内容仍保留，可复制或删除');
        if (
          operation === 'delete' &&
          queued?.desired.operation === 'create' &&
          !inflight &&
          !record?.canonical
        ) {
          await this.db.mutations.delete(queued.id);
          await this.db.annotations.delete(id);
          await this.db.anchorResolutions.where('annotationId').equals(id).delete();
          await this.removeEditorDraft(options.draftId);
          return { status: 'saved', value };
        }

        const changes: AnnotationPatch = {};
        for (const field of fields) {
          if (patch && Object.hasOwn(patch, field) && before[field] !== patch[field])
            Object.assign(changes, { [field]: patch[field] });
        }
        if (operation === 'patch' && !Object.keys(changes).length) {
          await this.removeEditorDraft(options.draftId);
          return { status: 'saved', value: annotationValue(before) };
        }
        const effective = AnnotationValueSchema.parse({
          ...before,
          ...changes,
          deletedAt: operation === 'delete' ? now : null,
        });
        let next: RecoveryDraft = { ...desired, value: effective };
        if (operation === 'patch') {
          if (queued?.desired.operation === 'create') {
            next = { entityType: 'annotation', operation: 'create', value: effective };
          } else {
            const previousPatch =
              queued?.desired.entityType === 'annotation' && queued.desired.operation === 'patch'
                ? (queued.desired.patch ?? {})
                : {};
            next = {
              entityType: 'annotation',
              operation: 'patch',
              value: effective,
              patch: { ...previousPatch, ...changes },
            };
          }
        }
        const intent: LocalIntent = {
          id: queued?.id ?? crypto.randomUUID(),
          entityType: 'annotation',
          entityId: id,
          bookId: before.bookId,
          bookSha256: source.bookSha256,
          syncEpoch: meta.syncEpoch,
          status: 'queued',
          slotKey: `${meta.syncEpoch}:annotation:${id}:queued`,
          baseRevision: queued
            ? queued.baseRevision
            : inflight
              ? null
              : (record?.canonical?.revision ?? 0),
          dependsOnMutationId: queued ? queued.dependsOnMutationId : (inflight?.id ?? null),
          expectedBefore: null,
          desired: next,
          clientUpdatedAt: now,
          queuedAt: queued?.queuedAt ?? now,
          frozen: null,
        };
        const device = await this.db.device.toCollection().first();
        if (!device) throw new Error('此设备尚未初始化');
        assertSyncableIntent(intent, device.id);
        await this.db.mutations.put(intent);
        const updated: LocalAnnotationRecord = {
          id,
          bookId: before.bookId,
          canonical: record?.canonical ?? null,
          effective,
          deletedAt: effective.deletedAt,
        };
        await this.db.annotations.put(updated);
        await this.removeEditorDraft(options.draftId);
        return { status: 'saved', value: effective };
      },
    );
  }

  /** Unsubmitted editor drafts stay on this device and never enter synchronization. */
  saveEditorDraft(
    id: string,
    draft: RecoveryDraft,
    source: AnnotationSource,
    editorBasis?: AnnotationValue,
  ) {
    if (draft.entityType !== 'annotation') throw new Error('无效笔记草稿');
    const value = AnnotationValueSchema.parse(draft.value);
    const basis = editorBasis ? AnnotationValueSchema.parse(editorBasis) : undefined;
    if (basis && (basis.id !== value.id || basis.bookId !== value.bookId))
      throw new Error('草稿与原笔记不匹配');
    return this.db.transaction('rw', [this.db.localRecoveries, this.db.device], async () => {
      const device = await this.db.device.toCollection().first();
      if (!device) throw new Error('此设备尚未初始化');
      const old = await this.db.localRecoveries.get(id);
      if (old && old.reason !== 'EDITOR_DRAFT') throw new Error('草稿标识已被使用');
      await this.db.localRecoveries.put({
        id,
        dedupeKey: `editor:${id}`,
        sourceEpoch: source.syncEpoch,
        sourceDeviceId: device.id,
        sourceMutationId: null,
        entityId: value.id,
        bookId: value.bookId,
        bookSha256: source.bookSha256,
        reason: 'EDITOR_DRAFT',
        draft: { ...draft, value },
        ...(basis
          ? { editorBasis: basis }
          : old?.editorBasis
            ? { editorBasis: old.editorBasis }
            : {}),
        createdAt: old?.createdAt ?? Date.now(),
        serverId: null,
        uploadStatus: 'local_only',
      });
    });
  }

  private async removeEditorDraft(id?: string) {
    if (id && (await this.db.localRecoveries.get(id))?.reason === 'EDITOR_DRAFT')
      await this.db.localRecoveries.delete(id);
  }
}
