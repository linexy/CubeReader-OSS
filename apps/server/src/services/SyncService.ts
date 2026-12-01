import { createHash } from 'node:crypto';
import {
  canonicalJson,
  SyncRequestSchema,
  SyncResponseSchema,
  type Annotation,
  type ErrorCode,
  type MutationResult,
  type SyncMutation,
  type SyncRequest,
  type SyncResponse,
} from '@cubereader/shared';
import { SyncRepository } from '../repositories/SyncRepository';
import { AppError } from '../utils/errors';

export const contentHash = (value: unknown) =>
  createHash('sha256').update(canonicalJson(value)).digest('hex');
const fields = ['kind', 'color', 'note'] as const;

export class SyncService {
  constructor(readonly repository: SyncRepository) {}
  sync(input: SyncRequest): SyncResponse {
    const request = SyncRequestSchema.parse(input);
    const repo = this.repository;
    return repo.transaction(() => {
      repo.library.assertEpoch(request.syncEpoch);
      const meta = repo.library.metadata();
      if (request.lastServerSeq < meta.epochStartSeq || request.lastServerSeq > meta.serverHeadSeq)
        throw new AppError(
          'SYNC_CURSOR_INVALID',
          409,
          '同步位置已失效，请检查服务器后重试；此设备记录已保留',
        );
      const now = Date.now();
      repo.registerDevice(request.deviceId, now);
      const results = request.mutations.map((mutation) => this.apply(request, mutation, now));
      const head = repo.library.metadata().serverHeadSeq;
      const page = repo.changes(
        request.syncEpoch,
        request.lastServerSeq,
        head,
        (request.limit ?? 200) + 1,
      );
      const hasMore = page.length > (request.limit ?? 200);
      const changes = page.slice(0, request.limit ?? 200);
      return SyncResponseSchema.parse({
        protocolVersion: 1,
        syncEpoch: request.syncEpoch,
        mutationResults: results,
        changes,
        nextServerSeq: changes.at(-1)?.seq ?? request.lastServerSeq,
        serverHeadSeq: head,
        hasMore,
      });
    });
  }
  private apply(request: SyncRequest, mutation: SyncMutation, now: number): MutationResult {
    const repo = this.repository;
    const hash = contentHash({
      syncEpoch: request.syncEpoch,
      deviceId: request.deviceId,
      mutation,
    });
    const old = repo.receipt(request.syncEpoch, mutation.mutationId);
    const result: MutationResult = {
      mutationId: mutation.mutationId,
      entityType: mutation.entityType,
      entityId: mutation.entityId,
      status: 'noop',
      duplicate: false,
      appliedRevision: null,
      resultSeq: null,
      authoritative: repo.current(mutation.entityType, mutation.entityId),
      recovery: null,
    };
    if (old) {
      if (old.deviceId !== request.deviceId || old.payloadHash !== hash)
        return { ...result, status: 'rejected', reason: 'MUTATION_ID_REUSE' };
      return {
        ...result,
        status: old.status === 'conflict' ? 'rejected' : (old.status as MutationResult['status']),
        duplicate: true,
        appliedRevision: old.appliedRevision,
        resultSeq: old.resultSeq,
        ...(old.reasonCode ? { reason: old.reasonCode } : {}),
      };
    }
    const bookId = mutation.entityType === 'reading_state' ? mutation.entityId : mutation.bookId;
    const book = repo.library.byId(bookId);
    const current = result.authoritative;
    let reason: ErrorCode | null = null;
    if (mutation.entityType === 'annotation' && current && 'id' in current) {
      if (current.bookId !== bookId) {
        reason = 'SYNC_INVALID_MUTATION';
      }
    }
    if (!reason && !book) reason = 'BOOK_NOT_FOUND';
    if (!reason && book?.deletedAt !== null) reason = 'BOOK_DELETED';
    if (reason) result.status = 'rejected';
    else if (mutation.entityType === 'reading_state') {
      const finishedAt =
        current && 'finishedAt' in current ? current.finishedAt : mutation.payload.finishedAt;
      const value = {
        bookId,
        ...mutation.payload,
        ...(finishedAt !== undefined ? { finishedAt } : {}),
      };
      const same =
        current &&
        Object.entries(value).every(([key, v]) => current[key as keyof typeof current] === v);
      if (!same) {
        const state = {
          ...value,
          revision: (current?.revision ?? 0) + 1,
          originDeviceId: request.deviceId,
          clientUpdatedAt: mutation.clientUpdatedAt,
          serverUpdatedAt: now,
        };
        result.status = 'applied';
        result.appliedRevision = state.revision;
        result.resultSeq = repo.saveReading(state);
        result.authoritative = state;
      }
    } else {
      const annotation = current as Annotation | null;
      if (mutation.operation === 'create') {
        if (annotation) {
          result.status = 'rejected';
          reason = 'ANNOTATION_ID_EXISTS';
        } else {
          const value: Annotation = {
            ...mutation.payload,
            id: mutation.entityId,
            bookId,
            deletedAt: null,
            revision: 1,
            fieldRevisions: { kind: 1, color: 1, note: 1, deletedAt: 1 },
            originDeviceId: request.deviceId,
            clientUpdatedAt: mutation.clientUpdatedAt,
            serverUpdatedAt: now,
          };
          result.status = 'applied';
          result.appliedRevision = 1;
          result.resultSeq = repo.saveAnnotation(value);
          result.authoritative = value;
        }
      } else if (!annotation) {
        result.status = 'rejected';
        reason = 'SYNC_INVALID_MUTATION';
      } else if (mutation.operation === 'delete') {
        if (annotation.deletedAt !== null) result.status = 'noop';
        else {
          const revision = annotation.revision + 1;
          const value = {
            ...annotation,
            deletedAt: now,
            revision,
            fieldRevisions: { ...annotation.fieldRevisions, deletedAt: revision },
            originDeviceId: request.deviceId,
            clientUpdatedAt: mutation.clientUpdatedAt,
            serverUpdatedAt: now,
          };
          result.status = 'applied';
          result.appliedRevision = revision;
          result.resultSeq = repo.saveAnnotation(value);
          result.authoritative = value;
        }
      } else if (annotation.deletedAt !== null) {
        result.status = 'rejected';
        reason = 'ANNOTATION_DELETED';
      } else {
        const changed = fields.filter(
          (key) =>
            Object.hasOwn(mutation.payload, key) && mutation.payload[key] !== annotation[key],
        );
        if (changed.length) {
          const revision = annotation.revision + 1;
          const fieldRevisions = { ...annotation.fieldRevisions };
          for (const key of changed) fieldRevisions[key] = revision;
          const value = {
            ...annotation,
            ...mutation.payload,
            revision,
            fieldRevisions,
            originDeviceId: request.deviceId,
            clientUpdatedAt: mutation.clientUpdatedAt,
            serverUpdatedAt: now,
          };
          result.status = 'applied';
          result.appliedRevision = revision;
          result.resultSeq = repo.saveAnnotation(value);
          result.authoritative = value;
        }
      }
    }
    if (result.status === 'noop') result.appliedRevision = current?.revision ?? null;
    if (reason) result.reason = reason;
    repo.saveReceipt({
      syncEpoch: request.syncEpoch,
      mutationId: mutation.mutationId,
      deviceId: request.deviceId,
      entityType: mutation.entityType,
      entityId: mutation.entityId,
      payloadHash: hash,
      status: result.status,
      appliedRevision: result.appliedRevision,
      resultSeq: result.resultSeq,
      recoveryId: null,
      reasonCode: reason,
      createdAt: now,
    });
    return result;
  }
}
