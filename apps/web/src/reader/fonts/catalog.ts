import bundled from './noto-serif-sc.json' with { type: 'json' };
import wenkai from './lxgw-wenkai.json' with { type: 'json' };

export const READER_FONTS = [
  {
    id: 'system-serif',
    label: '系统宋体',
    family: 'Georgia, "Songti SC", "Noto Serif CJK SC", serif',
  },
  { id: 'app-cjk-serif', label: '思源宋体', family: `"${bundled.family}", "Songti SC", serif` },
  { id: 'app-lxgw-wenkai', label: '霞鹜文楷', family: `"${wenkai.family}", "Songti SC", serif` },
] as const;
export type ReaderFontId = (typeof READER_FONTS)[number]['id'];
export const bundledFont = bundled;
export const bundledFonts = [bundled, wenkai];
export function bundledFontFor(id: string) {
  return bundledFonts.find((font) => font.id === id);
}
export function readerFont(id: string) {
  return READER_FONTS.find((font) => font.id === id) ?? READER_FONTS[0];
}
