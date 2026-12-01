import { integer, primaryKey, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const syncMetadata = sqliteTable('sync_metadata', {
  singleton: integer('singleton').primaryKey(),
  syncEpoch: text('sync_epoch').notNull(),
  epochStartSeq: integer('epoch_start_seq').notNull(),
  protocolVersion: integer('protocol_version').notNull(),
});
export const books = sqliteTable('books', {
  id: text('id').primaryKey(),
  sha256: text('sha256').notNull().unique(),
  title: text('title').notNull(),
  author: text('author'),
  language: text('language'),
  identifier: text('identifier'),
  publisher: text('publisher'),
  filePath: text('file_path'),
  fileSize: integer('file_size').notNull(),
  coverPath: text('cover_path'),
  coverMediaType: text('cover_media_type'),
  revision: integer('revision').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});
export const devices = sqliteTable('devices', {
  id: text('id').primaryKey(),
  name: text('name'),
  createdAt: integer('created_at').notNull(),
  lastSeenAt: integer('last_seen_at').notNull(),
});
export const readingStates = sqliteTable('reading_states', {
  bookId: text('book_id')
    .primaryKey()
    .references(() => books.id),
  cfi: text('cfi').notNull(),
  chapterHref: text('chapter_href'),
  sectionIndex: integer('section_index'),
  progress: real('progress').notNull(),
  finishedAt: integer('finished_at'),
  revision: integer('revision').notNull(),
  originDeviceId: text('origin_device_id').notNull(),
  clientUpdatedAt: integer('client_updated_at').notNull(),
  serverUpdatedAt: integer('server_updated_at').notNull(),
});
export const annotations = sqliteTable('annotations', {
  id: text('id').primaryKey(),
  bookId: text('book_id')
    .notNull()
    .references(() => books.id),
  kind: text('kind').notNull(),
  cfi: text('cfi').notNull(),
  chapterHref: text('chapter_href'),
  quoteExact: text('quote_exact').notNull(),
  quotePrefix: text('quote_prefix'),
  quoteSuffix: text('quote_suffix'),
  color: text('color').notNull(),
  note: text('note'),
  createdAt: integer('created_at').notNull(),
  revision: integer('revision').notNull(),
  kindRevision: integer('kind_revision').notNull(),
  colorRevision: integer('color_revision').notNull(),
  noteRevision: integer('note_revision').notNull(),
  deletedAtRevision: integer('deleted_at_revision').notNull(),
  originDeviceId: text('origin_device_id').notNull(),
  clientUpdatedAt: integer('client_updated_at').notNull(),
  serverUpdatedAt: integer('server_updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});
export const recoveryItems = sqliteTable('recovery_items', {
  id: text('id').primaryKey(),
  sourceEpoch: text('source_epoch').notNull(),
  sourceDeviceId: text('source_device_id').notNull(),
  sourceMutationId: text('source_mutation_id'),
  entityType: text('entity_type').notNull(),
  entityId: text('entity_id').notNull(),
  bookId: text('book_id').notNull(),
  bookSha256: text('book_sha256').notNull(),
  reasonCode: text('reason_code').notNull(),
  draftJson: text('draft_json').notNull(),
  canonicalJson: text('canonical_json'),
  recoveryHash: text('recovery_hash').notNull(),
  revision: integer('revision').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  resolvedAt: integer('resolved_at'),
});
export const syncMutations = sqliteTable(
  'sync_mutations',
  {
    syncEpoch: text('sync_epoch').notNull(),
    mutationId: text('mutation_id').notNull(),
    deviceId: text('device_id').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    payloadHash: text('payload_hash').notNull(),
    status: text('status').notNull(),
    appliedRevision: integer('applied_revision'),
    resultSeq: integer('result_seq'),
    recoveryId: text('recovery_id').references(() => recoveryItems.id),
    reasonCode: text('reason_code'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.syncEpoch, table.mutationId] })],
);
export const syncChanges = sqliteTable('sync_changes', {
  seq: integer('seq').primaryKey({ autoIncrement: true }),
  syncEpoch: text('sync_epoch').notNull(),
  entityType: text('entity_type').notNull(),
  entityId: text('entity_id').notNull(),
  entityRevision: integer('entity_revision').notNull(),
  operation: text('operation').notNull(),
  payloadJson: text('payload_json').notNull(),
  serverUpdatedAt: integer('server_updated_at').notNull(),
});

/** Immutable segments, retained even when a book is removed. */
export const readingTimeSegments = sqliteTable('reading_time_segments', {
  seq: integer('seq').primaryKey({ autoIncrement: true }),
  id: text('id').notNull().unique(),
  bookId: text('book_id').notNull(),
  deviceId: text('device_id').notNull(),
  startedAt: integer('started_at').notNull(),
  durationMs: integer('duration_ms').notNull(),
});

/** Persistent Bearer tokens for native clients (e.g. Android). */
export const deviceTokens = sqliteTable('device_tokens', {
  id: text('id').primaryKey(),
  tokenHash: text('token_hash').notNull().unique(),
  deviceId: text('device_id').notNull(),
  deviceName: text('device_name'),
  createdAt: integer('created_at').notNull(),
  lastUsedAt: integer('last_used_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
  revokedAt: integer('revoked_at'),
});
