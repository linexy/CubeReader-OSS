import { z } from 'zod';
import { dictionaryQueryLength } from './dictionary';

export function normalizeWikipediaQuery(input: string): string {
  return input.normalize('NFC').trim();
}

// Article titles are identities: preserve punctuation such as a disambiguation suffix.
export const WikipediaQuerySchema = z
  .string()
  .max(4096)
  .transform(normalizeWikipediaQuery)
  .refine(
    (query) =>
      /[^\s\p{P}]/u.test(query) && !/[\p{Cc}|]/u.test(query) && dictionaryQueryLength(query) <= 256,
  );

export const WikipediaModeSchema = z.enum(['lookup', 'search']);
export type WikipediaMode = z.infer<typeof WikipediaModeSchema>;

const WikipediaArticleSchema = z.strictObject({
  // Canonical titles identify articles; displayTitle is Wikipedia's simplified variant.
  title: z.string(),
  displayTitle: z.string().optional(),
  extract: z.string(),
  url: z.url(),
  redirectedFrom: z.string().nullable(),
});

const WikipediaChoiceSchema = z.strictObject({
  title: z.string(),
  displayTitle: z.string().optional(),
  url: z.url(),
});

export const WikipediaLookupSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('article'),
    query: z.string(),
    article: WikipediaArticleSchema,
  }),
  z.strictObject({
    kind: z.literal('choices'),
    query: z.string(),
    reason: z.enum(['disambiguation', 'search']),
    choices: z.array(WikipediaChoiceSchema).max(3),
  }),
  z.strictObject({
    kind: z.literal('missing'),
    query: z.string(),
  }),
]);

export type WikipediaLookup = z.infer<typeof WikipediaLookupSchema>;
