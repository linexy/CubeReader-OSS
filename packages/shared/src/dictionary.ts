import { z } from 'zod';

const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' });

export function normalizeDictionaryQuery(input: string): string {
  return input.normalize('NFC').replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, '');
}

export function dictionaryQueryLength(input: string): number {
  return Array.from(graphemes.segment(input)).length;
}

export const DictionaryQuerySchema = z
  .string()
  .max(4096)
  .transform(normalizeDictionaryQuery)
  .refine((word) => word.length > 0 && dictionaryQueryLength(word) <= 64);

export const DictionaryEntrySchema = z.strictObject({
  headword: z.string(),
  pinyin: z.string().nullable(),
  definitions: z.array(z.string()),
});

export const DictionaryLookupSchema = z.strictObject({
  query: z.string(),
  source: z.string(),
  entries: z.array(DictionaryEntrySchema),
});

export type DictionaryEntry = z.infer<typeof DictionaryEntrySchema>;
export type DictionaryLookup = z.infer<typeof DictionaryLookupSchema>;
