import type { ReaderPreferences } from '@cubereader/shared';
import type { PreparedFont } from './fonts';
import type { FoliateView } from './vendorTypes';

export function applyTypography(view: FoliateView, p: ReaderPreferences, font: PreparedFont) {
  const renderer = view.renderer;
  const width = view.clientWidth || 375;
  const mobile = width < 768;
  const maxMargin = Math.max(0, (width - 240) / 2);
  const blockMargin = Math.min(mobile ? Math.max(0, p.pageMargin - 12) : p.pageMargin, maxMargin);
  const inlineMargin = Math.min(p.pageMargin, maxMargin);
  const double =
    p.flow === 'paginated' &&
    width >= 840 &&
    (p.spread === 'double' || (p.spread === 'auto' && width >= 1080));
  renderer.setAttribute('flow', p.flow);
  renderer.setAttribute('margin', `${blockMargin}px`);
  // The paginator uses gap for both outer gutters and the space between columns.
  // Keep horizontal breathing room independent of the compact mobile vertical margin.
  const gutter = width >= 800 ? Math.min(96, inlineMargin * 3) : inlineMargin;
  renderer.setAttribute('gap', `${Math.min(20, (gutter / width) * 100)}%`);
  renderer.setAttribute('max-column-count', double ? '2' : '1');
  renderer.setAttribute('max-inline-size', double && p.spread === 'double' ? '420px' : '720px');
  const [background, color, link] =
    p.theme === 'dark'
      ? ['#000000', '#b8b8ba', '#75baff']
      : p.theme === 'sepia'
        ? ['#f3ecd8', '#403b30', '#1676c8']
        : [mobile ? '#f8f8fa' : '#ffffff', '#272b32', '#1676c8'];
  view.style.backgroundColor = background!;
  renderer.setStyles(`
    ${p.respectPublisherStyles ? '' : font.faces}
    html { color-scheme: ${p.theme === 'dark' ? 'dark' : 'light'}; background: ${background} !important; color: ${color} !important; font-size: ${p.fontSize}px !important; }
    body { font-size: 1rem; background: ${background} !important; color: ${color}; }
    ${p.theme === 'dark' ? 'body, p, li, blockquote, h1, h2, h3, h4, h5, h6 { color: inherit !important; background-color: transparent !important; }' : ''}
    ${
      p.respectPublisherStyles
        ? ''
        : `
      html, body, p, li, blockquote, h1, h2, h3, h4, h5, h6 { font-family: ${font.family} !important; line-height: ${p.lineHeight} !important; letter-spacing: ${p.letterSpacing}px !important; }
      body, p, li, blockquote { font-size: 1rem !important; }
      ${font.id === 'app-lxgw-wenkai' ? 'body, p, li, blockquote { font-weight: 600 !important; }' : ''}
      p { margin-block: ${p.paragraphSpacing}em !important; text-indent: ${p.paragraphIndent}em !important; }
      ${p.textAlign === 'publisher' ? '' : `p { text-align: ${p.textAlign} !important; }`}
      body > :first-child { margin-block-start: 0 !important; }
    `
    }
    img, svg { max-width: 100%; }
    a { color: ${link}; }
  `);
}
