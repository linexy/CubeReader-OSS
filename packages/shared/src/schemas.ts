import { z } from 'zod';
import {
  ERROR_CODES,
  type AuthStatus,
  type BootstrapResponse,
  type DeleteBookRequest,
  type DeviceTokenLoginRequest,
  type DeviceTokenLoginResponse,
  type UpdateBookRequest,
} from './api';
import type {
  Annotation,
  AnnotationPatch,
  AnnotationValue,
  Book,
  ReaderPreferences,
  ReadingState,
  ReadingStateValue,
} from './domain';
import type {
  MutationResult,
  RecoveryDraft,
  RecoveryItem,
  SyncChange,
  SyncMutation,
  SyncRequest,
  SyncResponse,
} from './sync';

export const EntityIdSchema = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    'Expected a UUID v4',
  );
export const UnixMsSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const RevisionSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const SequenceSchema = UnixMsSchema;
export const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
export const CfiSchema = z
  .string()
  .max(32768)
  .regex(/^epubcfi\(.+\)$/);
export const codePointLength = (value: string) => Array.from(value).length;
export const TitleSchema = z
  .string()
  .trim()
  .refine((v) => codePointLength(v) >= 1 && codePointLength(v) <= 512, '书名应为 1–512 个字符');
export const AuthorSchema = z
  .string()
  .trim()
  .refine((v) => codePointLength(v) <= 512, '作者最多 512 个字符')
  .nullable();
const nullableText = z.string().max(32768).nullable();
const KindSchema = z.enum(['highlight', 'underline', 'wavy']);
const ColorSchema = z.string().regex(/^#[0-9a-f]{6}$/i);
const NoteSchema = z.string().max(1_048_576).nullable();
function exactOptionals<T extends object>(value: T): { [K in keyof T]: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]: Exclude<T[K], undefined>;
  };
}

export const BookSchema = z
  .strictObject({
    id: EntityIdSchema,
    sha256: Sha256Schema,
    title: TitleSchema,
    author: AuthorSchema,
    language: nullableText,
    identifier: nullableText,
    publisher: nullableText,
    fileSize: UnixMsSchema,
    hasCover: z.boolean(),
    coverMediaType: z.literal('image/webp').nullable(),
    revision: RevisionSchema,
    createdAt: UnixMsSchema,
    updatedAt: UnixMsSchema,
    deletedAt: UnixMsSchema.nullable(),
  })
  .superRefine((book, ctx) => {
    if (
      book.hasCover !== (book.coverMediaType !== null) ||
      (book.deletedAt !== null && book.hasCover)
    ) {
      ctx.addIssue({ code: 'custom', message: 'Inconsistent cover state' });
    }
  }) satisfies z.ZodType<Book>;

export const ReadingStateValueSchema = z.strictObject({
  bookId: EntityIdSchema,
  cfi: CfiSchema,
  chapterHref: nullableText,
  sectionIndex: z.number().int().nonnegative().nullable(),
  progress: z.number().min(0).max(1),
  finishedAt: UnixMsSchema.optional(),
}) satisfies z.ZodType<ReadingStateValue>;

const snapshotFields = {
  revision: RevisionSchema,
  originDeviceId: EntityIdSchema,
  clientUpdatedAt: UnixMsSchema,
  serverUpdatedAt: UnixMsSchema,
};
export const ReadingStateSchema = ReadingStateValueSchema.extend(
  snapshotFields,
) satisfies z.ZodType<ReadingState>;

const ContextQuoteSchema = z
  .string()
  .refine((v) => codePointLength(v) <= 64, 'Quote context exceeds 64 code points')
  .nullable();
export const AnnotationValueSchema = z.strictObject({
  id: EntityIdSchema,
  bookId: EntityIdSchema,
  kind: KindSchema,
  cfi: CfiSchema,
  chapterHref: nullableText,
  quoteExact: z.string().min(1).max(262144),
  quotePrefix: ContextQuoteSchema,
  quoteSuffix: ContextQuoteSchema,
  color: ColorSchema,
  note: NoteSchema,
  createdAt: UnixMsSchema,
  deletedAt: UnixMsSchema.nullable(),
}) satisfies z.ZodType<AnnotationValue>;
export const AnnotationPatchSchema = z
  .strictObject({
    kind: KindSchema.optional(),
    color: ColorSchema.optional(),
    note: NoteSchema.optional(),
  })
  .refine(
    (v) => Object.values(v).some((value) => value !== undefined),
    'Patch must contain at least one field',
  )
  .transform(exactOptionals) satisfies z.ZodType<AnnotationPatch>;
export const AnnotationSchema = AnnotationValueSchema.extend({
  ...snapshotFields,
  fieldRevisions: z.strictObject({
    kind: RevisionSchema,
    color: RevisionSchema,
    note: RevisionSchema,
    deletedAt: RevisionSchema,
  }),
}).refine(
  (v) => Object.values(v.fieldRevisions).every((r) => r <= v.revision),
  'Field revision exceeds entity revision',
) satisfies z.ZodType<Annotation>;

export const ReaderPreferencesSchema = z.strictObject({
  theme: z.enum(['light', 'sepia', 'dark']),
  flow: z.enum(['paginated', 'scrolled']),
  spread: z.enum(['auto', 'single', 'double']),
  fontFamily: z.string().max(100),
  fontSize: z.number().min(12).max(48),
  lineHeight: z.number().min(1).max(3),
  letterSpacing: z.number().min(-0.05).max(1),
  paragraphSpacing: z.number().min(0).max(4),
  paragraphIndent: z.number().min(0).max(4),
  pageMargin: z.number().min(0).max(120),
  textAlign: z.enum(['publisher', 'left', 'justify']),
  respectPublisherStyles: z.boolean(),
}) satisfies z.ZodType<ReaderPreferences>;

export const UpdateBookRequestSchema = z
  .strictObject({
    baseRevision: RevisionSchema,
    title: TitleSchema.optional(),
    author: AuthorSchema.optional(),
  })
  .refine((v) => v.title !== undefined || v.author !== undefined, '至少修改一个字段')
  .transform(exactOptionals) satisfies z.ZodType<UpdateBookRequest>;
export const DeleteBookRequestSchema = z.strictObject({
  baseRevision: RevisionSchema,
}) satisfies z.ZodType<DeleteBookRequest>;
export const LoginRequestSchema = z.strictObject({ password: z.string().max(4096) });
export const DeviceTokenLoginRequestSchema = z
  .strictObject({
    password: z.string().max(4096),
    deviceId: EntityIdSchema,
    deviceName: z
      .string()
      .trim()
      .refine(
        (v) => codePointLength(v) >= 1 && codePointLength(v) <= 120,
        '设备名称最多 120 个字符',
      )
      .optional(),
  })
  .transform(exactOptionals) satisfies z.ZodType<DeviceTokenLoginRequest>;
export const AuthStatusSchema = z.strictObject({
  enabled: z.boolean(),
  authenticated: z.boolean(),
  expiresAt: UnixMsSchema.nullable(),
}) satisfies z.ZodType<AuthStatus>;
export const DeviceTokenLoginResponseSchema = z.strictObject({
  enabled: z.boolean(),
  authenticated: z.boolean(),
  token: z.string().min(1).max(256).nullable(),
  tokenId: EntityIdSchema.nullable(),
  expiresAt: UnixMsSchema.nullable(),
}) satisfies z.ZodType<DeviceTokenLoginResponse>;
export const ApiErrorSchema = z.strictObject({
  error: z.strictObject({ code: z.enum(ERROR_CODES), message: z.string(), details: z.unknown() }),
});

export const RecoveryDraftSchema = z
  .discriminatedUnion('entityType', [
    z.strictObject({
      entityType: z.literal('reading_state'),
      operation: z.literal('upsert'),
      value: ReadingStateValueSchema,
    }),
    z
      .strictObject({
        entityType: z.literal('annotation'),
        operation: z.enum(['create', 'patch', 'delete']),
        value: AnnotationValueSchema,
        patch: AnnotationPatchSchema.optional(),
      })
      .transform(exactOptionals),
  ])
  .superRefine((draft, ctx) => {
    if (
      draft.entityType === 'annotation' &&
      (draft.operation === 'patch') !== (draft.patch !== undefined)
    ) {
      ctx.addIssue({ code: 'custom', message: 'Only a patch recovery requires patch fields' });
    }
  }) satisfies z.ZodType<RecoveryDraft>;

export const RecoveryItemSchema = z
  .strictObject({
    id: EntityIdSchema,
    sourceEpoch: EntityIdSchema,
    sourceDeviceId: EntityIdSchema,
    sourceMutationId: EntityIdSchema.nullable(),
    entityId: EntityIdSchema,
    bookId: EntityIdSchema,
    bookSha256: Sha256Schema,
    reason: z.string().min(1).max(512),
    draft: RecoveryDraftSchema,
    canonical: z.union([ReadingStateSchema, AnnotationSchema]).nullable(),
    revision: RevisionSchema,
    createdAt: UnixMsSchema,
    updatedAt: UnixMsSchema,
    resolvedAt: UnixMsSchema.nullable(),
  })
  .superRefine((item, ctx) => {
    const id =
      item.draft.entityType === 'reading_state' ? item.draft.value.bookId : item.draft.value.id;
    if (item.bookId !== item.draft.value.bookId || item.entityId !== id)
      ctx.addIssue({ code: 'custom', message: 'Recovery identity mismatch' });
    if (item.canonical && (item.draft.entityType === 'annotation') !== 'id' in item.canonical)
      ctx.addIssue({ code: 'custom', message: 'Recovery snapshot type mismatch' });
  }) satisfies z.ZodType<RecoveryItem>;

export const BootstrapResponseSchema = z.strictObject({
  protocolVersion: z.literal(1),
  syncEpoch: EntityIdSchema,
  serverHeadSeq: SequenceSchema,
  books: z.array(BookSchema),
  readingStates: z.array(ReadingStateSchema),
  annotations: z.array(AnnotationSchema),
  recoveryItems: z.array(RecoveryItemSchema),
}) satisfies z.ZodType<BootstrapResponse>;

const baseMutation = {
  mutationId: EntityIdSchema,
  baseRevision: SequenceSchema,
  clientUpdatedAt: UnixMsSchema,
};
const annotationBase = {
  ...baseMutation,
  entityType: z.literal('annotation'),
  entityId: EntityIdSchema,
  bookId: EntityIdSchema,
};
const AnnotationMutationSchema = z
  .discriminatedUnion('operation', [
    z.strictObject({
      ...annotationBase,
      operation: z.literal('create'),
      payload: AnnotationValueSchema.omit({ id: true, bookId: true, deletedAt: true }),
    }),
    z.strictObject({
      ...annotationBase,
      operation: z.literal('patch'),
      payload: AnnotationPatchSchema,
    }),
    z.strictObject({
      ...annotationBase,
      operation: z.literal('delete'),
    }),
  ])
  .superRefine((mutation, ctx) => {
    if (mutation.operation === 'create' && mutation.baseRevision !== 0)
      ctx.addIssue({ code: 'custom', message: 'Creation requires baseRevision=0' });
  });
export const SyncMutationSchema = z.union([
  z.strictObject({
    ...baseMutation,
    entityType: z.literal('reading_state'),
    entityId: EntityIdSchema,
    operation: z.literal('upsert'),
    payload: ReadingStateValueSchema.omit({ bookId: true }),
  }),
  AnnotationMutationSchema,
]) satisfies z.ZodType<SyncMutation>;
export const SyncRequestSchema = z
  .strictObject({
    protocolVersion: z.literal(1),
    syncEpoch: EntityIdSchema,
    deviceId: EntityIdSchema,
    lastServerSeq: SequenceSchema,
    mutations: z.array(SyncMutationSchema).max(100),
    limit: z.number().int().min(1).max(500).optional(),
  })
  .superRefine((request, ctx) => {
    const keys = request.mutations.map((m) => `${m.entityType}:${m.entityId}`);
    if (new Set(keys).size !== keys.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate entity in batch' });
    const ids = request.mutations.map((m) => m.mutationId);
    if (new Set(ids).size !== ids.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate mutation ID in batch' });
  })
  .transform(exactOptionals) satisfies z.ZodType<SyncRequest>;

export const MutationResultSchema = z
  .strictObject({
    mutationId: EntityIdSchema,
    entityType: z.enum(['reading_state', 'annotation']),
    entityId: EntityIdSchema,
    status: z.enum(['applied', 'noop', 'rejected']),
    duplicate: z.boolean(),
    appliedRevision: RevisionSchema.nullable(),
    resultSeq: SequenceSchema.nullable(),
    authoritative: z.union([ReadingStateSchema, AnnotationSchema]).nullable(),
    recovery: z.null(),
    reason: z.string().optional(),
  })
  .superRefine((result, ctx) => {
    if (result.authoritative) {
      const value = result.authoritative;
      if (
        (result.entityType === 'annotation') !== 'id' in value ||
        ('id' in value ? value.id : value.bookId) !== result.entityId
      ) {
        ctx.addIssue({ code: 'custom', message: 'Authoritative snapshot identity mismatch' });
      }
    }
  })
  .transform(exactOptionals) satisfies z.ZodType<MutationResult>;

const changeMeta = {
  seq: RevisionSchema,
  entityId: EntityIdSchema,
  operation: z.enum(['upsert', 'delete']),
  serverUpdatedAt: UnixMsSchema,
};
export const SyncChangeSchema = z
  .discriminatedUnion('entityType', [
    z.strictObject({ ...changeMeta, entityType: z.literal('book'), payload: BookSchema }),
    z.strictObject({
      ...changeMeta,
      entityType: z.literal('reading_state'),
      payload: ReadingStateSchema,
    }),
    z.strictObject({
      ...changeMeta,
      entityType: z.literal('annotation'),
      payload: AnnotationSchema,
    }),
    z.strictObject({
      ...changeMeta,
      entityType: z.literal('recovery'),
      payload: RecoveryItemSchema,
    }),
  ])
  .superRefine((change, ctx) => {
    const id = change.entityType === 'reading_state' ? change.payload.bookId : change.payload.id;
    if (id !== change.entityId)
      ctx.addIssue({ code: 'custom', message: 'Change identity mismatch' });
    if (change.entityType === 'book' || change.entityType === 'annotation') {
      if ((change.operation === 'delete') !== (change.payload.deletedAt !== null))
        ctx.addIssue({ code: 'custom', message: 'Delete change requires a tombstone' });
    } else if (change.operation !== 'upsert')
      ctx.addIssue({ code: 'custom', message: 'Entity cannot be deleted' });
  }) satisfies z.ZodType<SyncChange>;

export const SyncResponseSchema = z
  .strictObject({
    protocolVersion: z.literal(1),
    syncEpoch: EntityIdSchema,
    mutationResults: z.array(MutationResultSchema),
    changes: z.array(SyncChangeSchema),
    nextServerSeq: SequenceSchema,
    serverHeadSeq: SequenceSchema,
    hasMore: z.boolean(),
  })
  .refine(
    (r) => r.nextServerSeq <= r.serverHeadSeq,
    'Cursor exceeds head',
  ) satisfies z.ZodType<SyncResponse>;

export function normalizeQuote(text: string): string {
  return text.replace(/\s+/gu, ' ').trim();
}

/** Stable JSON for immutable receipts; timestamps never participate in version ordering. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string')
    return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .filter((k) => record[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(record[k])}`)
      .join(',')}}`;
  }
  throw new TypeError('Canonical JSON requires finite JSON values');
}
