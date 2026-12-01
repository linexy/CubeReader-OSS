import { describe, expect, it } from 'vitest';
import { splitTtsText, TTS_MAX_CHARACTERS } from '../../apps/web/src/reader/tts/text';

describe('audible sentence segmentation', () => {
  it('keeps decimals, dates, initials and common English abbreviations with their sentence', () => {
    const text =
      'Dr. Smith paid $3.14 on 2026.09.16. He met J. R. Tolkien in the U.S. office. Done!';
    expect(splitTtsText(text).map((sentence) => sentence.text)).toEqual([
      'Dr. Smith paid $3.14 on 2026.09.16.',
      'He met J. R. Tolkien in the U.S. office.',
      'Done!',
    ]);
  });
  it('keeps closing quotation marks and splits paragraph boundaries and mixed-language endings', () => {
    const text = '他说：“你好，世界。”接着问：Really?\n\n第二段没有句号\n第三段！';
    expect(splitTtsText(text).map((sentence) => sentence.text)).toEqual([
      '他说：“你好，世界。”',
      '接着问：Really?',
      '第二段没有句号',
      '第三段！',
    ]);
    for (const sentence of splitTtsText(text))
      expect(text.slice(sentence.start, sentence.end)).toBe(sentence.text);
  });
  it('prefers comma and word boundaries for long paragraphs, retaining every non-whitespace character', () => {
    const text = `${'长句'.repeat(30)}，${'中文'.repeat(40)}，${'important words '.repeat(24)}。`;
    const segments = splitTtsText(text);
    expect(segments[0]!.text).toBe(`${'长句'.repeat(30)}，`);
    expect(
      segments
        .map((sentence) => sentence.text)
        .join('')
        .replace(/\s/gu, ''),
    ).toBe(text.replace(/\s/gu, ''));
    expect(
      segments.every((sentence) => Array.from(sentence.text).length <= TTS_MAX_CHARACTERS),
    ).toBe(true);
    expect(segments.every((sentence) => !/^mportant|word$/u.test(sentence.text))).toBe(true);
  });
  it('enforces the Unicode character ceiling without cutting a surrogate pair or dropping content', () => {
    const text = '😀字'.repeat(231);
    const segments = splitTtsText(text);
    expect(segments.map((sentence) => Array.from(sentence.text).length)).toEqual([200, 200, 62]);
    expect(segments.map((sentence) => sentence.text).join('')).toBe(text);
    expect(segments[0]!.end).toBe(300);
    expect(segments[1]!.start).toBe(300);
  });
  it('skips ornamental and emoji-only paragraphs before numbering audible sentences', () => {
    const text = '***\n第一句。\n😀😀\n……\n——\n第二句😀。';
    const segments = splitTtsText(text);
    expect(segments.map((sentence) => sentence.text)).toEqual(['第一句。', '第二句😀。']);
    for (const sentence of segments)
      expect(text.slice(sentence.start, sentence.end)).toBe(sentence.text);
  });
  it.each(['', '  \n \r\n\t', '\u00a0\u00a0'])(
    'does not create silent segments from %j',
    (text) => {
      expect(splitTtsText(text)).toEqual([]);
    },
  );
});
