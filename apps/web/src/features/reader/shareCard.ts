import type { Book } from '@cubereader/shared';
import { bundledFont } from '../../reader/fonts/catalog';
import { loadFontResources } from '../../reader/fonts/resources';
import {
  layoutShareMetadata,
  SHARE_CARD,
  wrapShareText,
  type ShareMetadata,
} from './shareCardLayout';

export interface ShareExcerpt {
  book: Pick<Book, 'id' | 'sha256' | 'title' | 'author' | 'hasCover'>;
  quote: string;
  createdAt: number;
}
export interface PreparedShareCard {
  excerpt: ShareExcerpt;
  pages: string[][];
  metadata: ShareMetadata;
  serif: string;
  cover: HTMLImageElement | null;
  coverUnavailable: boolean;
  fontFallback: boolean;
}

const systemSerif = '"Songti SC", "Noto Serif CJK SC", Georgia, serif';
const sans = '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
let registeredFont = false;
let loadingShareFont: Promise<void> | null = null;

async function loadShareFont(signal: AbortSignal): Promise<string> {
  if (!registeredFont) {
    loadingShareFont ??= (async () => {
      const blobs = await loadFontResources(bundledFont.files, AbortSignal.timeout(12_000));
      const faces = await Promise.all(
        blobs.map(async (blob, index) => {
          const face = new FontFace(bundledFont.family, await blob.arrayBuffer(), {
            weight: '400',
            unicodeRange: bundledFont.files[index]!.unicodeRange,
          });
          return face.load();
        }),
      );
      for (const face of faces) document.fonts.add(face);
      registeredFont = true;
    })().finally(() => {
      loadingShareFont = null;
    });
    await Promise.race([
      loadingShareFont,
      new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
    ]);
  }
  signal.throwIfAborted();
  return `"${bundledFont.family}", ${systemSerif}`;
}

function decodeCoverImage(url: string, signal: AbortSignal): Promise<HTMLImageElement> {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    signal.throwIfAborted();
    const cover = new Image();
    const cleanup = () => {
      signal.removeEventListener('abort', abort);
      cover.onload = null;
      cover.onerror = null;
    };
    const abort = () => {
      cleanup();
      cover.src = '';
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
    cover.onload = () => {
      cleanup();
      if (cover.naturalWidth && cover.naturalHeight) resolve(cover);
      else reject(new Error('封面暂不可用'));
    };
    cover.onerror = () => {
      cleanup();
      reject(new Error('封面暂不可用'));
    };
    cover.src = url;
  });
}

async function loadShareCover(
  book: ShareExcerpt['book'],
  cachedCover: string | undefined,
  signal: AbortSignal,
): Promise<HTMLImageElement | null> {
  if (!book.hasCover) return null;
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(new Error('封面加载超时')), 8000);
  const combined = AbortSignal.any([signal, timeout.signal]);
  let ownedUrl: string | undefined;
  try {
    combined.throwIfAborted();
    if (cachedCover) {
      try {
        return await decodeCoverImage(cachedCover, combined);
      } catch {
        combined.throwIfAborted();
      }
    }
    const response = await fetch(`/api/v1/books/${encodeURIComponent(book.id)}/cover`, {
      credentials: 'same-origin',
      signal: combined,
    });
    if (!response.ok) throw new Error('封面暂不可用');
    const blob = await response.blob();
    combined.throwIfAborted();
    ownedUrl = URL.createObjectURL(blob);
    return await decodeCoverImage(ownedUrl, combined);
  } catch {
    signal.throwIfAborted();
    return null;
  } finally {
    clearTimeout(timer);
    if (ownedUrl) URL.revokeObjectURL(ownedUrl);
  }
}

export async function prepareShareCard(
  excerpt: ShareExcerpt,
  cachedCover: string | undefined,
  signal: AbortSignal,
): Promise<PreparedShareCard> {
  const [serif, cover] = await Promise.all([
    loadShareFont(signal).catch(() => {
      signal.throwIfAborted();
      return systemSerif;
    }),
    loadShareCover(excerpt.book, cachedCover, signal),
  ]);
  signal.throwIfAborted();
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) throw new Error('当前浏览器无法生成图片');
  const measure = (text: string, size: number, isSerif = true) => {
    context.font = `400 ${size}px ${isSerif ? serif : sans}`;
    return context.measureText(text).width;
  };
  const metadata = layoutShareMetadata(
    excerpt.book.title,
    excerpt.book.author,
    excerpt.createdAt,
    measure,
  );
  const pages: string[][] = [[]];
  let count = 0;
  for (const line of wrapShareText(
    excerpt.quote,
    SHARE_CARD.width - 2 * SHARE_CARD.padding,
    (text) => measure(text, SHARE_CARD.quoteSize),
  )) {
    if (pages[pages.length - 1]!.length === metadata.linesPerPage) pages.push([]);
    pages[pages.length - 1]!.push(line);
    if (++count % 100 === 0) {
      // Yield while laying out long excerpts so closing the dialog stays responsive.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      signal.throwIfAborted();
    }
  }
  canvas.width = canvas.height = 0;
  signal.throwIfAborted();
  return {
    excerpt,
    pages,
    metadata,
    serif,
    cover,
    coverUnavailable: excerpt.book.hasCover && !cover,
    fontFallback: serif === systemSerif,
  };
}

export async function renderSharePage(
  prepared: PreparedShareCard,
  page: number,
  signal: AbortSignal,
): Promise<{ blob: Blob; width: number; height: number }> {
  signal.throwIfAborted();
  const lines = prepared.pages[page];
  if (!lines) throw new Error('这张书摘不存在');
  const { metadata, serif, cover } = prepared;
  const card = SHARE_CARD;
  const quoteBottom = card.quoteTop + lines.length * card.quoteLineHeight;
  const dividerY = quoteBottom + card.closingQuoteHeight + card.dividerGap;
  const footerY = dividerY + 2 + card.footerGap;
  const height = footerY + metadata.height + card.padding;
  const canvas = document.createElement('canvas');
  canvas.width = card.width;
  canvas.height = height;
  try {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('当前浏览器无法生成图片');
    context.fillStyle = '#ecebe5';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = '#d5d7ce';
    context.font = '180px Georgia, serif';
    context.textBaseline = 'top';
    context.fillText('“', card.padding - 4, 46);
    context.textAlign = 'right';
    context.fillText('”', card.width - card.padding + 4, quoteBottom + 14);
    context.textAlign = 'left';

    const drawLines = (
      text: string[],
      x: number,
      y: number,
      size: number,
      lineHeight: number,
      color: string,
      family: string,
      width: number,
    ) => {
      context.fillStyle = color;
      context.font = `400 ${size}px ${family}`;
      context.textBaseline = 'alphabetic';
      text.forEach((line, index) =>
        context.fillText(line, x, y + size * 0.9 + index * lineHeight, width),
      );
    };
    drawLines(
      lines,
      card.padding,
      card.quoteTop,
      card.quoteSize,
      card.quoteLineHeight,
      '#17201a',
      serif,
      card.width - 2 * card.padding,
    );
    context.fillStyle = '#cbd0c5';
    context.fillRect(card.padding, dividerY, card.width - 2 * card.padding, 2);
    drawLines(
      metadata.title,
      card.padding,
      footerY + 16,
      metadata.titleSize,
      metadata.titleLineHeight,
      '#777b73',
      serif,
      card.metadataWidth,
    );
    drawLines(
      metadata.author,
      card.padding,
      footerY + metadata.height - 80 - metadata.author.length * metadata.authorLineHeight,
      metadata.authorSize,
      metadata.authorLineHeight,
      '#777b73',
      sans,
      card.metadataWidth,
    );
    drawLines(
      [metadata.date],
      card.padding,
      footerY + metadata.height - 48,
      34,
      48,
      '#777b73',
      sans,
      card.metadataWidth,
    );
    const coverX = card.width - card.padding - card.coverWidth;
    const coverY = footerY + metadata.height - card.coverHeight;
    if (cover) {
      const scale = Math.min(
        card.coverWidth / cover.naturalWidth,
        card.coverHeight / cover.naturalHeight,
      );
      const width = cover.naturalWidth * scale;
      const coverHeight = cover.naturalHeight * scale;
      context.drawImage(
        cover,
        coverX + card.coverWidth - width,
        coverY + card.coverHeight - coverHeight,
        width,
        coverHeight,
      );
    } else {
      context.fillStyle = '#d3d7cc';
      context.fillRect(coverX, coverY, card.coverWidth, card.coverHeight);
      context.fillStyle = '#abb6a3';
      context.fillRect(coverX + 24, coverY + 28, 32, 2);
      let size = 28;
      let coverLines: string[] = [];
      while (size >= 4) {
        context.font = `400 ${size}px ${serif}`;
        coverLines = Array.from(
          wrapShareText(
            prepared.excerpt.book.title.replace(/\s+/gu, ' ').trim(),
            card.coverWidth - 48,
            (text) => context.measureText(text).width,
          ),
        );
        if (coverLines.length * size * 1.5 <= card.coverHeight - 88 || size <= 4) break;
        size -= 2;
      }
      drawLines(
        coverLines,
        coverX + 24,
        coverY + 64,
        size,
        size * 1.5,
        '#53614e',
        serif,
        card.coverWidth - 48,
      );
    }
    if (prepared.pages.length > 1)
      drawLines(
        [`${page + 1} / ${prepared.pages.length}`],
        card.padding,
        height - 36,
        22,
        28,
        '#777b73',
        sans,
        card.metadataWidth,
      );
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (value) => (value ? resolve(value) : reject(new Error('图片生成失败，请重试'))),
        'image/png',
      );
    });
    signal.throwIfAborted();
    return { blob, width: card.width, height };
  } finally {
    // Release the backing store promptly on mobile, including after cancellation.
    canvas.width = canvas.height = 0;
  }
}
