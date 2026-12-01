export const SHARE_CARD = {
  width: 1080,
  maxHeight: 2400,
  padding: 64,
  quoteTop: 192,
  quoteSize: 52,
  quoteLineHeight: 80,
  closingQuoteHeight: 96,
  dividerGap: 56,
  footerGap: 48,
  coverWidth: 224,
  coverHeight: 320,
  metadataWidth: 672,
} as const;

const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' });
const opening = /^[（【《「『“‘([{]$/u;
const closing = /^[，。！？；：、）》」』”’\])},.!?;:%％…]$/u;
const wordCharacter = /^[\p{Script=Latin}\p{Number}\p{Mark}'’_-]+$/u;

/** Keep grapheme clusters intact, including emoji, when wrapping measured canvas text. */
export function* wrapShareText(
  text: string,
  width: number,
  measure: (text: string) => number,
): Generator<string> {
  for (const paragraph of text.replace(/\r\n?/g, '\n').split('\n')) {
    let line: string[] = [];
    for (const { segment } of graphemes.segment(paragraph)) {
      if (line.length && measure(line.join('') + segment) > width) {
        let boundary = line.length;
        // Keep an English word together if it fits on the next line.
        if (wordCharacter.test(segment)) {
          let start = line.length;
          while (start > 0 && wordCharacter.test(line[start - 1]!)) start--;
          if (start > 0 && measure(line.slice(start).join('') + segment) <= width) boundary = start;
        }
        while (boundary > 1 && opening.test(line[boundary - 1]!)) boundary--;
        if (closing.test(segment) && boundary === line.length && boundary > 1) boundary--;
        if (measure(line.slice(boundary).join('') + segment) > width) boundary = line.length;
        yield line.slice(0, boundary).join('');
        line = line.slice(boundary);
      }
      line.push(segment);
    }
    yield line.join('');
  }
}

export function formatShareDate(timestamp: number): string {
  const date = new Date(timestamp);
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

export interface ShareMetadata {
  title: string[];
  author: string[];
  date: string;
  titleSize: number;
  authorSize: number;
  titleLineHeight: number;
  authorLineHeight: number;
  height: number;
  linesPerPage: number;
}

export function layoutShareMetadata(
  title: string,
  author: string | null,
  timestamp: number,
  measure: (text: string, size: number, serif: boolean) => number,
): ShareMetadata {
  const compactTitle = title.replace(/\s+/gu, ' ').trim();
  const bookTitle =
    compactTitle.startsWith('《') && compactTitle.endsWith('》')
      ? compactTitle
      : `《${compactTitle}》`;
  const bookAuthor = author?.replace(/\s+/gu, ' ').trim() || '佚名';
  let size = 42;
  while (true) {
    const authorSize = Math.round(size * (36 / 42));
    const titleLineHeight = Math.round(size * (56 / 42));
    const authorLineHeight = Math.round(authorSize * 1.5);
    const titleLines = Array.from(
      wrapShareText(bookTitle, SHARE_CARD.metadataWidth, (text) => measure(text, size, true)),
    );
    const authorLines = Array.from(
      wrapShareText(bookAuthor, SHARE_CARD.metadataWidth, (text) =>
        measure(text, authorSize, false),
      ),
    );
    const height = Math.max(
      SHARE_CARD.coverHeight,
      16 + titleLines.length * titleLineHeight + 44 + authorLines.length * authorLineHeight + 80,
    );
    // Long metadata gets more room without truncating the title, author or excerpt.
    if (height > 1100 && size > 22) {
      size -= 2;
      continue;
    }
    return {
      title: titleLines,
      author: authorLines,
      date: formatShareDate(timestamp),
      titleSize: size,
      authorSize,
      titleLineHeight,
      authorLineHeight,
      height,
      linesPerPage: Math.max(
        1,
        Math.floor(
          (SHARE_CARD.maxHeight -
            SHARE_CARD.quoteTop -
            SHARE_CARD.closingQuoteHeight -
            SHARE_CARD.dividerGap -
            2 -
            SHARE_CARD.footerGap -
            height -
            SHARE_CARD.padding) /
            SHARE_CARD.quoteLineHeight,
        ),
      ),
    };
  }
}

export function shareFilename(title: string, page: number, total: number): string {
  const stem = Array.from(title)
    .filter((character) => character.codePointAt(0)! >= 32)
    .slice(0, 60)
    .join('')
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/[. ]+$/, '');
  return `${stem || '书摘'}-书摘${total > 1 ? `-${page + 1}` : ''}.png`;
}
