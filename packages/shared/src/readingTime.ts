import { z } from 'zod';
import { EntityIdSchema } from './schemas';

export const ReadingTimeSegmentSchema = z.strictObject({
  id: EntityIdSchema,
  bookId: EntityIdSchema,
  deviceId: EntityIdSchema,
  startedAt: z.number().int().nonnegative().safe(),
  durationMs: z.number().int().min(1).max(30_000),
});
export const ReadingTimeRequestSchema = z.strictObject({
  syncEpoch: EntityIdSchema,
  afterSeq: z.number().int().nonnegative().safe(),
  segments: z
    .array(ReadingTimeSegmentSchema)
    .max(200)
    .refine(
      (segments) => new Set(segments.map((segment) => segment.id)).size === segments.length,
      'Duplicate reading time segment id in batch',
    ),
});
export const ReadingTimeResponseSchema = z.strictObject({
  syncEpoch: EntityIdSchema,
  acceptedIds: z.array(EntityIdSchema).max(200),
  segments: z.array(ReadingTimeSegmentSchema).max(500),
  nextSeq: z.number().int().nonnegative().safe(),
  hasMore: z.boolean(),
});
export type ReadingTimeSegment = z.infer<typeof ReadingTimeSegmentSchema>;
export type ReadingTimeRequest = z.infer<typeof ReadingTimeRequestSchema>;
export type ReadingTimeResponse = z.infer<typeof ReadingTimeResponseSchema>;
