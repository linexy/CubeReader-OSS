import { describe, expect, it } from 'vitest';
import {
  DictionaryQuerySchema,
  dictionaryQueryLength,
  normalizeDictionaryQuery,
} from '../../packages/shared/src';

describe('dictionary selection rules', () => {
  it('removes surrounding selection punctuation while preserving the complete interior term', () => {
    expect(normalizeDictionaryQuery('　「〈参差〉」。\n')).toBe('参差');
    expect(normalizeDictionaryQuery(' “卡拉·OK” ')).toBe('卡拉·OK');
    expect(normalizeDictionaryQuery('「A-B」')).toBe('A-B');
    expect(normalizeDictionaryQuery('「一、二」')).toBe('一、二');
    expect(normalizeDictionaryQuery('「 你好 世界 」')).toBe('你好 世界');
  });

  it('counts rare characters and variation selectors as visible characters for the two-character rule', () => {
    for (const [selection, length] of [
      ['「行」', 1],
      ['𠮷', 1],
      ['葛\u{E0100}', 1],
      ['𠮷野', 2],
      ['葛\u{E0100}藤', 2],
      ['𠮷野家', 3],
      ['不以为然', 4],
    ] as const) {
      expect(dictionaryQueryLength(normalizeDictionaryQuery(selection))).toBe(length);
    }
  });

  it('normalizes canonically equivalent spelling without counting combining accents separately', () => {
    const query = DictionaryQuerySchema.parse(' “nu\u0308\u030c” ');
    expect(query).toBe('nǚ');
    expect(dictionaryQueryLength(query)).toBe(2);
  });

  it('applies the 64-character limit after trimming and rejects non-string query values', () => {
    const word = '葛\u{E0100}'.repeat(64);
    expect(DictionaryQuerySchema.parse('「' + word + '」')).toBe(word);
    expect(DictionaryQuerySchema.safeParse(word + '字').success).toBe(false);
    for (const value of [undefined, null, 1, ['行'], { q: '行' }])
      expect(DictionaryQuerySchema.safeParse(value).success).toBe(false);
  });
});
