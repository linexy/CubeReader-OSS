import {
  canonicalJson,
  SyncMutationSchema,
  type LocalIntent,
  type SyncMutation,
} from '@cubereader/shared';

export const equal = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);
export function freezeIntent(intent: LocalIntent, revision: number): SyncMutation {
  const base = {
    mutationId: intent.id,
    baseRevision: revision,
    clientUpdatedAt: intent.clientUpdatedAt,
  };
  const desired = intent.desired;
  if (desired.entityType === 'reading_state') {
    const { bookId: _bookId, ...payload } = desired.value;
    return SyncMutationSchema.parse({
      ...base,
      entityType: 'reading_state',
      entityId: intent.entityId,
      operation: 'upsert',
      payload,
    });
  }
  const identity = {
    ...base,
    entityType: 'annotation',
    entityId: intent.entityId,
    bookId: intent.bookId,
  };
  if (desired.operation === 'create') {
    const { id: _id, bookId: _bookId, deletedAt: _deletedAt, ...payload } = desired.value;
    return SyncMutationSchema.parse({ ...identity, operation: 'create', payload });
  }
  return SyncMutationSchema.parse({
    ...identity,
    operation: desired.operation,
    ...(desired.operation === 'patch' ? { payload: desired.patch } : {}),
  });
}
