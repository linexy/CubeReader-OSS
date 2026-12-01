import { bundledFontFor, readerFont, type ReaderFontId } from '../../fonts/catalog';
import { loadFontResources } from '../../fonts/resources';

export interface PreparedFont {
  id: ReaderFontId;
  family: string;
  faces: string;
}
export const systemFont = (): PreparedFont => ({ ...readerFont('system-serif'), faces: '' });

/** URLs belong to this engine instance and remain valid until its iframes have been disposed. */
export class SessionFonts {
  private urls: string[] = [];
  private bundled = new Map<ReaderFontId, PreparedFont>();
  private closed = false;
  async prepare(id: string, signal: AbortSignal): Promise<PreparedFont> {
    signal.throwIfAborted();
    if (this.closed) throw new DOMException('阅读已结束', 'AbortError');
    const font = readerFont(id);
    const bundledFont = bundledFontFor(font.id);
    if (!bundledFont) return { ...font, faces: '' };
    const prepared = this.bundled.get(font.id);
    if (prepared) return prepared;
    const blobs = await loadFontResources(bundledFont.files, signal);
    signal.throwIfAborted();
    if (this.closed) throw new DOMException('阅读已结束', 'AbortError');
    const urls: string[] = [];
    try {
      for (const blob of blobs) urls.push(URL.createObjectURL(blob));
      const faces = urls
        .map(
          (url, index) =>
            `@font-face { font-family: "${bundledFont.family}"; font-style: normal; font-weight: 400; font-display: swap; src: url("${url}") format("woff2"); unicode-range: ${bundledFont.files[index]!.unicodeRange}; }`,
        )
        .join('\n');
      this.urls.push(...urls);
      const prepared = { ...font, faces };
      this.bundled.set(font.id, prepared);
      return prepared;
    } catch (error) {
      urls.forEach((url) => URL.revokeObjectURL(url));
      throw error;
    }
  }
  destroy() {
    this.closed = true;
    this.urls.forEach((url) => URL.revokeObjectURL(url));
    this.urls = [];
    this.bundled.clear();
  }
}
