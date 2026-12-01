import {
  SYNC_REQUEST_MAX_BYTES,
  SyncResponseSchema,
  type Annotation,
  type LocalIntent,
  type ReadingState,
  type SyncMutation,
  type SyncRequest,
  type SyncResponse,
} from '@cubereader/shared';
import type { ReaderDatabase } from '../db/database';
import {
  annotationValue,
  LocalLibraryRepository,
  newest,
  readingValue,
  projectReadingValue,
  StaleResponseError,
  type RequestContext,
} from '../db/repositories/LibraryRepository';
import type { LeaseGuard } from './SyncLease';
import { equal, freezeIntent } from './intents';
import { isolatedAnnotationMessage, syncRequestBytes } from './payload';

export interface SyncBatch {
  request: SyncRequest;
  context: RequestContext;
  /** Local cursor fence; a legacy frozen request may need a smaller wire cursor to fit. */
  expectedLocalSeq: number;
}

export class LocalSyncRepository {
  readonly library: LocalLibraryRepository;
  constructor(readonly db: ReaderDatabase) {
    this.library = new LocalLibraryRepository(db);
  }
  private async current(intent: Pick<LocalIntent, 'entityType' | 'entityId'>) {
    return intent.entityType === 'reading_state'
      ? ((await this.db.readingStates.get(intent.entityId))?.canonical ?? null)
      : ((await this.db.annotations.get(intent.entityId))?.canonical ?? null);
  }
  async prepare(guard: LeaseGuard, pullOnly = false): Promise<SyncBatch> {
    return this.db.transaction(
      'rw',
      [
        this.db.syncMeta,
        this.db.syncLease,
        this.db.device,
        this.db.books,
        this.db.readingStates,
        this.db.annotations,
        this.db.mutations,
      ],
      async () => {
        await guard.assert();
        const meta = await this.db.syncMeta.get('main');
        const device = await this.db.device.toCollection().first();
        if (
          !device ||
          !meta?.syncEpoch ||
          !meta.bootstrapComplete ||
          meta.mode !== 'ready' ||
          meta.pendingLogout
        )
          throw new StaleResponseError();
        const request: SyncRequest = {
          protocolVersion: 1,
          syncEpoch: meta.syncEpoch,
          deviceId: device.id,
          lastServerSeq: meta.lastServerSeq,
          mutations: [],
        };
        let envelopeBytes = syncRequestBytes(request);
        let requestBytes = envelopeBytes;
        if (!pullOnly) {
          const intents = await this.db.mutations.orderBy('queuedAt').toArray();
          const inflight = new Set(
            intents
              .filter((i) => i.status === 'inflight')
              .map((i) => `${i.entityType}:${i.entityId}`),
          );
          const candidates = [
            ...intents.filter((i) => i.status === 'inflight'),
            ...intents.filter(
              (i) => i.status === 'queued' && !inflight.has(`${i.entityType}:${i.entityId}`),
            ),
          ];
          for (const intent of candidates) {
            if (request.mutations.length >= 100) break;
            if (intent.syncEpoch !== meta.syncEpoch)
              throw new Error('本机队列属于旧书库，请重新连接后同步');
            // An unsent oversized edit stays readable/editable locally. Other records can proceed.
            if (intent.syncIssue && intent.status === 'queued') continue;
            let frozen: SyncMutation;
            if (intent.status === 'inflight') {
              if (!intent.frozen) throw new Error('同步队列缺少原始请求，已暂停发送');
              frozen = intent.frozen;
            } else {
              const book = await this.db.books.get(intent.bookId);
              if (book && book.sha256 !== intent.bookSha256)
                throw new Error('待同步记录的书籍文件已变化，请检查书架后重试');
              const current = await this.current(intent);
              const revision = intent.desired.operation === 'create' ? 0 : (current?.revision ?? 0);
              frozen = freezeIntent(intent, revision);
            }
            let standaloneBytes = syncRequestBytes({ ...request, mutations: [frozen] });
            if (standaloneBytes > SYNC_REQUEST_MAX_BYTES && intent.status === 'inflight') {
              if (request.mutations.length) break;
              const digits =
                String(request.lastServerSeq).length - (standaloneBytes - SYNC_REQUEST_MAX_BYTES);
              if (digits > 0) {
                // Keep frozen payloads byte-for-byte. The largest shorter cursor is at least the
                // cursor where this same request originally fit, so it remains valid in this epoch.
                request.lastServerSeq = Number('9'.repeat(digits));
                envelopeBytes = syncRequestBytes(request);
                requestBytes = envelopeBytes;
                standaloneBytes = syncRequestBytes({ ...request, mutations: [frozen] });
              }
            }
            if (standaloneBytes > SYNC_REQUEST_MAX_BYTES) {
              await this.db.mutations.update(intent.id, {
                syncIssue: { code: 'payload_too_large', bytes: standaloneBytes },
              });
              continue;
            }
            const bytes =
              requestBytes + standaloneBytes - envelopeBytes + (request.mutations.length ? 1 : 0);
            if (bytes > SYNC_REQUEST_MAX_BYTES) break;
            if (intent.syncIssue) {
              const { syncIssue: _syncIssue, ...retryable } = intent;
              await this.db.mutations.put(retryable);
            }
            if (intent.status === 'queued')
              await this.db.mutations.put({
                ...intent,
                status: 'inflight',
                slotKey: `${intent.syncEpoch}:${intent.entityType}:${intent.entityId}:inflight`,
                baseRevision: frozen.baseRevision,
                frozen,
              });
            request.mutations.push(frozen);
            requestBytes = bytes;
          }
          await this.recompute(false);
        }
        return {
          request,
          context: { syncEpoch: meta.syncEpoch, generation: meta.generation },
          expectedLocalSeq: meta.lastServerSeq,
        };
      },
    );
  }
  async hasSendableMutations(): Promise<boolean> {
    const intents = await this.db.mutations.toArray();
    const inflight = new Set(
      intents
        .filter((intent) => intent.status === 'inflight')
        .map((intent) => `${intent.entityType}:${intent.entityId}`),
    );
    return intents.some(
      (intent) =>
        !intent.syncIssue &&
        (intent.status === 'inflight' || !inflight.has(`${intent.entityType}:${intent.entityId}`)),
    );
  }
  async issueMessage(): Promise<string | null> {
    return this.db.transaction(
      'r',
      [this.db.mutations, this.db.books, this.db.annotations],
      async () => {
        const isolated = (await this.db.mutations.toArray()).filter((intent) => intent.syncIssue);
        const first = isolated[0];
        if (!first) return null;
        const book = await this.db.books.get(first.bookId);
        const annotation = await this.db.annotations.get(first.entityId);
        const quote =
          first.desired.entityType === 'annotation'
            ? first.desired.value.quoteExact.slice(0, 64).replace(/\s+/g, ' ').slice(0, 28)
            : '';
        return `${isolated.length} 条笔记未同步：《${book?.title ?? '已移除的书籍'}》“${quote}”。${isolatedAnnotationMessage(first, book, annotation?.canonical)}其余内容已同步。`;
      },
    );
  }
  async apply(batch: SyncBatch, input: SyncResponse, guard: LeaseGuard): Promise<void> {
    const response = SyncResponseSchema.parse(input);
    const request = batch.request;
    if (response.syncEpoch !== request.syncEpoch) throw new StaleResponseError();
    const mutations = new Map(request.mutations.map((m) => [m.mutationId, m]));
    const received = new Set<string>();
    for (const result of response.mutationResults) {
      const sent = mutations.get(result.mutationId);
      if (
        !sent ||
        received.has(result.mutationId) ||
        sent.entityId !== result.entityId ||
        sent.entityType !== result.entityType
      )
        throw new Error('同步回执与原始请求不匹配，本机内容已保留');
      received.add(result.mutationId);
    }
    let cursor = request.lastServerSeq;
    for (const change of response.changes) {
      if (change.seq <= cursor || change.seq > response.serverHeadSeq)
        throw new Error('同步变更顺序无效');
      cursor = change.seq;
    }
    if (
      cursor !== response.nextServerSeq ||
      response.serverHeadSeq < batch.expectedLocalSeq ||
      (response.hasMore && !response.changes.length)
    )
      throw new Error('同步分页位置无效，本机内容已保留');
    await this.db.transaction(
      'rw',
      [
        this.db.syncMeta,
        this.db.syncLease,
        this.db.books,
        this.db.bookFiles,
        this.db.readingStates,
        this.db.annotations,
        this.db.mutations,
        this.db.recoveryItems,
      ],
      async () => {
        await guard.assert();
        const meta = await this.db.syncMeta.get('main');
        if (
          !meta ||
          meta.pendingLogout ||
          meta.mode !== 'ready' ||
          meta.syncEpoch !== request.syncEpoch ||
          meta.generation !== batch.context.generation ||
          meta.lastServerSeq !== batch.expectedLocalSeq
        )
          throw new StaleResponseError();
        for (const change of response.changes) {
          if (change.entityType === 'book')
            await this.db.books.put(
              newest(await this.db.books.get(change.entityId), change.payload),
            );
          else if (change.entityType === 'recovery')
            await this.db.recoveryItems.put(
              newest(await this.db.recoveryItems.get(change.entityId), change.payload),
            );
          else await this.mergeEntity(change.payload);
        }
        for (const result of response.mutationResults) {
          const intent = await this.db.mutations.get(result.mutationId);
          if (
            !intent ||
            intent.status !== 'inflight' ||
            intent.syncEpoch !== request.syncEpoch ||
            !equal(intent.frozen, mutations.get(result.mutationId))
          )
            throw new StaleResponseError();
          if (result.authoritative) await this.mergeEntity(result.authoritative);
          else if (await this.current(intent))
            throw new Error('服务器丢失了已确认的记录，请保留本机内容并检查书库');
        }
        for (const result of response.mutationResults) {
          const intent = (await this.db.mutations.get(result.mutationId))!;
          const success = result.status === 'applied' || result.status === 'noop';
          await this.db.mutations.delete(intent.id);
          const successors = (
            await this.db.mutations
              .where('[entityType+entityId]')
              .equals([intent.entityType, intent.entityId])
              .toArray()
          ).filter((i) => i.dependsOnMutationId === intent.id);
          const current = await this.current(intent);
          const book = await this.db.books.get(intent.bookId);
          for (const next of successors) {
            if (success && book?.deletedAt === null)
              await this.db.mutations.update(next.id, {
                baseRevision: current?.revision ?? 0,
                dependsOnMutationId: null,
              });
            else {
              await this.db.mutations.delete(next.id);
            }
          }
        }
        await this.recompute();
        await this.db.syncMeta.put({
          ...meta,
          lastServerSeq: Math.max(meta.lastServerSeq, response.nextServerSeq),
        });
      },
    );
  }
  private async mergeEntity(value: ReadingState | Annotation) {
    if ('id' in value) {
      const old = await this.db.annotations.get(value.id);
      const canonical = newest(old?.canonical, value);
      await this.db.annotations.put({
        id: value.id,
        bookId: value.bookId,
        canonical,
        effective: old?.effective ?? annotationValue(canonical),
        deletedAt: old?.deletedAt ?? canonical.deletedAt,
        ...(old?.localDeletedAt != null ? { localDeletedAt: old.localDeletedAt } : {}),
      });
    } else {
      const old = await this.db.readingStates.get(value.bookId);
      const canonical = newest(old?.canonical, value);
      await this.db.readingStates.put({
        bookId: value.bookId,
        canonical,
        effective: old?.effective ?? readingValue(canonical),
        lastLocalActionAt: old?.lastLocalActionAt ?? null,
      });
    }
  }
  private async recompute(cleanupFiles = true) {
    const intents = (await this.db.mutations.toArray()).sort(
      (a, b) => (a.status === 'queued' ? 1 : 0) - (b.status === 'queued' ? 1 : 0),
    );
    const byEntity = new Map<string, LocalIntent[]>();
    for (const intent of intents) {
      const key = `${intent.entityType}:${intent.entityId}`;
      const list = byEntity.get(key);
      if (list) list.push(intent);
      else byEntity.set(key, [intent]);
    }
    for (const row of await this.db.readingStates.toArray()) {
      const before = row.effective;
      row.effective = row.canonical ? readingValue(row.canonical) : null;
      for (const intent of byEntity.get(`reading_state:${row.bookId}`) ?? [])
        if (intent.desired.entityType === 'reading_state')
          row.effective = projectReadingValue(row.effective, intent.desired.value);
      if (!equal(before, row.effective)) await this.db.readingStates.put(row);
    }
    for (const row of await this.db.annotations.toArray()) {
      const before = row.effective;
      const deletedAt = row.deletedAt;
      row.effective = row.canonical ? annotationValue(row.canonical) : null;
      for (const intent of byEntity.get(`annotation:${row.id}`) ?? []) {
        if (intent.desired.entityType !== 'annotation') continue;
        if (intent.syncIssue && intent.status === 'queued') row.effective = intent.desired.value;
        else if (intent.desired.operation === 'create' && !row.canonical)
          row.effective = intent.desired.value;
        else if (row.effective && row.effective.deletedAt === null) {
          if (intent.desired.operation === 'patch')
            row.effective = { ...row.effective, ...intent.desired.patch };
          else if (intent.desired.operation === 'delete')
            row.effective = { ...row.effective, deletedAt: intent.clientUpdatedAt };
        }
      }
      if (row.localDeletedAt != null && row.effective)
        row.effective = { ...row.effective, deletedAt: row.localDeletedAt };
      row.deletedAt = row.effective?.deletedAt ?? null;
      if (!equal(before, row.effective) || deletedAt !== row.deletedAt)
        await this.db.annotations.put(row);
    }
    if (cleanupFiles) {
      const deletedBookIds = (await this.db.books.toArray())
        .filter((book) => book.deletedAt !== null)
        .map((book) => book.id);
      if (deletedBookIds.length) await this.db.bookFiles.bulkDelete(deletedBookIds);
    }
  }
}
