import { expect, it } from 'vitest';
import {
  formatShareDate,
  layoutShareMetadata,
  SHARE_CARD,
  shareFilename,
  wrapShareText,
} from '../../apps/web/src/features/reader/shareCardLayout';

const segments = new Intl.Segmenter('zh', { granularity: 'grapheme' });
const width = (text: string) => Array.from(segments.segment(text)).length;

it('keeps joined emoji, variation selectors and combining marks intact at line boundaries', () => {
  const text = '甲乙👨‍👩‍👧‍👦丙丁e\u0301戊🌱己❤️庚';
  const lines = Array.from(wrapShareText(text, 3, width));
  expect(lines).toEqual(['甲乙👨‍👩‍👧‍👦', '丙丁e\u0301', '戊🌱己', '❤️庚']);
  expect(lines.join('')).toBe(text);
  expect(lines.every((line) => width(line) <= 3)).toBe(true);
});

it('retains paragraph breaks and blank lines without dropping excerpt characters', () => {
  expect(Array.from(wrapShareText('第一段\r\n\r\n第二段\n第三段', 10, width))).toEqual([
    '第一段',
    '',
    '第二段',
    '第三段',
  ]);
});

it('keeps short English words together and wraps words wider than the card', () => {
  expect(Array.from(wrapShareText('Read good books.', 10, width))).toEqual([
    'Read good ',
    'books.',
  ]);
  const longWord = 'abcdefghijklmnopqrstuvwxyz';
  const lines = Array.from(wrapShareText(longWord, 7, width));
  expect(lines.join('')).toBe(longWord);
  expect(lines.every((line) => width(line) <= 7)).toBe(true);
});

it('avoids opening punctuation at line ends and closing punctuation at line starts when it fits', () => {
  expect(Array.from(wrapShareText('甲乙丙丁，戊己。', 4, width))).toEqual([
    '甲乙丙',
    '丁，戊',
    '己。',
  ]);
  expect(Array.from(wrapShareText('甲乙丙“丁戊”', 4, width))).toEqual(['甲乙丙', '“丁戊”']);
});

it('preserves an excerpt near the annotation length limit through all wrapped lines', () => {
  const text = '书摘🌱。'.repeat(50_000);
  const lines = Array.from(wrapShareText(text, 24, (value) => Array.from(value).length));
  expect(lines.length).toBeGreaterThan(8000);
  expect(lines.join('')).toBe(text);
  expect(lines.every((line) => Array.from(line).length <= 24)).toBe(true);
});

it('keeps complete long metadata while reserving bounded canvas space for the excerpt', () => {
  const title = '长'.repeat(512),
    author = '名'.repeat(512);
  const metadata = layoutShareMetadata(
    title,
    author,
    new Date(2026, 8, 12).getTime(),
    (text, size) => Array.from(text).length * size,
  );
  expect(metadata.title.join('')).toBe(`《${title}》`);
  expect(metadata.author.join('')).toBe(author);
  expect(metadata.date).toBe('2026年9月12日');
  expect(metadata.titleSize).toBeLessThan(42);
  expect(metadata.linesPerPage).toBeGreaterThan(0);
  const maxPageHeight =
    SHARE_CARD.quoteTop +
    metadata.linesPerPage * SHARE_CARD.quoteLineHeight +
    SHARE_CARD.closingQuoteHeight +
    SHARE_CARD.dividerGap +
    2 +
    SHARE_CARD.footerGap +
    metadata.height +
    SHARE_CARD.padding;
  expect(maxPageHeight).toBeLessThanOrEqual(SHARE_CARD.maxHeight);
});

it('normalizes metadata whitespace and uses the stored local calendar date', () => {
  const metadata = layoutShareMetadata(
    '《山路\n 上的风》',
    '\n ',
    new Date(2026, 0, 2, 0, 1).getTime(),
    (text, size) => Array.from(text).length * size,
  );
  expect(metadata.title.join('')).toBe('《山路 上的风》');
  expect(metadata.author).toEqual(['佚名']);
  expect(metadata.height).toBe(320);
  expect(formatShareDate(new Date(2026, 0, 2, 0, 1).getTime())).toBe('2026年1月2日');
});

it('creates portable PNG filenames with page numbers only for multipage excerpts', () => {
  expect(shareFilename('书/名:"测试"\n', 0, 1)).toBe('书_名__测试_-书摘.png');
  expect(shareFilename('书名', 1, 3)).toBe('书名-书摘-2.png');
  expect(shareFilename('...', 0, 1)).toBe('书摘-书摘.png');
  expect(shareFilename('书'.repeat(512), 0, 1).length).toBeLessThan(80);
});
