import type { FoliateBook } from './vendorTypes';
export { TRANSFORM_VERSION } from '../versions';
export const CONTENT_CSP =
  "default-src 'none'; script-src 'none'; script-src-attr 'none'; script-src-elem 'none'; connect-src 'none'; img-src data: blob:; media-src data: blob:; font-src data: blob:; style-src 'unsafe-inline' blob:; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";
const stylesheets = new WeakMap<Document, Map<Element, { href?: string; css?: string }>>();
/** Retain archive stylesheet references before sanitization strips resource URLs. */
export const documentStylesheets = (doc: Document) =>
  [...doc.querySelectorAll('link,style')].flatMap((element, index) => {
    const source = stylesheets.get(doc)?.get(element);
    return source ? [{ index, ...source }] : [];
  });
const forbidden = new Set([
  'script',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'base',
  'foreignobject',
  'animate',
  'animatetransform',
  'set',
]);
function safeResource(value: string) {
  if (/["'()\s\\]/.test(value)) return false;
  return (
    value.startsWith('blob:') ||
    value.startsWith('#') ||
    /^data:(image\/(png|jpeg|gif|webp)|font\/[a-z0-9-]+|application\/(font-woff|octet-stream));/i.test(
      value,
    )
  );
}
export function serializeDocument(doc: Document, contentType: string): string {
  if (contentType === 'text/html' && doc.documentElement)
    return `<!DOCTYPE html>\n${doc.documentElement.outerHTML}`;
  return new XMLSerializer().serializeToString(doc);
}
export function sanitizeCss(css: string): string {
  // Decode CSS escapes before screening resource tokens. CSP remains the final parser-level boundary.
  const plain = css
    .replace(/\\([0-9a-f]{1,6})[ \t\r\n\f]?/gi, (_, hex: string) =>
      String.fromCodePoint(Math.min(parseInt(hex, 16) || 0xfffd, 0x10ffff)),
    )
    .replace(/\\([^\r\n])/g, '$1')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  return plain
    .replace(/@import\s+([^;]+);?/gi, (rule) => {
      const url = /(?:url\(\s*)?['"]?(blob:[^'"\s)]+)/i.exec(rule)?.[1];
      return url ? `@import url("${url}");` : '';
    })
    .replace(/url\(\s*(['"]?)(.*?)\1\s*\)/gi, (_all, _quote, raw: string) =>
      safeResource(raw.trim()) ? `url("${raw.trim()}")` : 'none',
    );
}
export function sanitizeDocument(doc: Document): Document {
  if (doc.querySelector('parsererror') || !doc.documentElement) throw new Error('书籍章节格式无效');
  if (!stylesheets.has(doc))
    stylesheets.set(
      doc,
      new Map(
        [...doc.querySelectorAll('link,style')].flatMap<[Element, { href?: string; css?: string }]>(
          (element) => {
            if (element.localName === 'style')
              return [[element, { css: element.textContent ?? '' }]];
            const href = element.getAttribute('href');
            return href &&
              element.getAttribute('rel')?.toLowerCase().split(/\s+/).includes('stylesheet')
              ? [[element, { href }]]
              : [];
          },
        ),
      ),
    );
  for (const el of Array.from(doc.querySelectorAll('*'))) {
    const tag = el.localName.toLowerCase();
    if (
      forbidden.has(tag) ||
      (tag === 'meta' && el.getAttribute('http-equiv')?.toLowerCase() === 'refresh')
    ) {
      el.remove();
      continue;
    }
    if (tag === 'style') el.textContent = sanitizeCss(el.textContent ?? '');
    if (el.hasAttribute('style')) el.setAttribute('style', sanitizeCss(el.getAttribute('style')!));
    for (const attr of Array.from(el.attributes)) {
      const name = attr.localName.toLowerCase();
      const value = Array.from(attr.value)
        .filter((char) => char.charCodeAt(0) > 32 && char.charCodeAt(0) !== 127)
        .join('')
        .toLowerCase();
      if (
        (['src', 'poster', 'background'].includes(name) && !safeResource(value)) ||
        (name === 'href' && tag !== 'a' && !safeResource(value)) ||
        name === 'srcset' ||
        name.startsWith('on') ||
        [
          'srcdoc',
          'action',
          'formaction',
          'autofocus',
          'autoplay',
          'ping',
          'target',
          'download',
        ].includes(name) ||
        (['href', 'src', 'data'].includes(name) &&
          /^(javascript|vbscript|file|data):/.test(value) &&
          !(
            (name === 'src' || (name === 'href' && tag === 'image')) &&
            /^data:image\/(png|jpeg|gif|webp);/.test(value)
          ))
      )
        el.removeAttributeNode(attr);
    }
  }
  const root = doc.documentElement;
  if (root.localName.toLowerCase() !== 'html') throw new Error('暂不支持以 SVG 作为独立章节');
  let head: Element | null = doc.querySelector('head');
  if (!head) {
    head = doc.createElementNS(root.namespaceURI, 'head');
    root.prepend(head);
  }
  const meta = doc.createElementNS(root.namespaceURI, 'meta');
  meta.setAttribute('http-equiv', 'Content-Security-Policy');
  meta.setAttribute('content', CONTENT_CSP);
  head.prepend(meta);
  return doc;
}
export function installSecurity(book: FoliateBook, signal: AbortSignal): void {
  book.transformTarget.addEventListener(
    'load',
    (event) => {
      const detail = (event as CustomEvent<{ isScript: boolean; type: string; allow: boolean }>)
        .detail;
      // Standalone SVG resources are refused until they have a dedicated safe transformer.
      if (detail.isScript || detail.type === 'image/svg+xml') detail.allow = false;
    },
    { signal },
  );
  book.transformTarget.addEventListener(
    'data',
    (event) => {
      const detail = (event as CustomEvent<{ data: unknown; type: string }>).detail;
      if (detail.type === 'text/css')
        detail.data = Promise.resolve(detail.data).then((data) => sanitizeCss(String(data)));
      if (['application/xhtml+xml', 'text/html'].includes(detail.type)) {
        detail.data = Promise.resolve(detail.data).then(async (data) => {
          signal.throwIfAborted();
          const text = data instanceof Blob ? await data.text() : String(data);
          signal.throwIfAborted();
          const doc = new DOMParser().parseFromString(text, detail.type as DOMParserSupportedType);
          return serializeDocument(sanitizeDocument(doc), detail.type);
        });
      }
    },
    { signal },
  );
  // Search uses the same structural sanitization as rendered chapters, without fetching resources.
  for (const section of book.sections) {
    const create = section.createDocument.bind(section);
    section.createDocument = async () => {
      const doc = await create();
      signal.throwIfAborted();
      return sanitizeDocument(doc);
    };
  }
}
