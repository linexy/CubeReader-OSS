import { abortable } from './async';
import { documentStylesheets, sanitizeCss, serializeDocument } from './security';
import type { FoliateBook } from './vendorTypes';

/** Resolve only ZIP entries. Publisher URLs can never become network requests here. */
export function archiveHref(href: string, base: string) {
  try {
    const url = new URL(href, new URL(base, 'https://epub.invalid/'));
    return url.origin === 'https://epub.invalid' && !url.username && !url.password
      ? decodeURI(url.pathname.slice(1))
      : null;
  } catch {
    return null;
  }
}

/** A disposable styled copy supplies visibility; ranges continue to use the original safe document. */
export async function ttsDocumentContext(
  doc: Document,
  href: string,
  book: FoliateBook,
  signal: AbortSignal,
  size: { width: number; height: number },
) {
  signal.throwIfAborted();
  const copy = doc.cloneNode(true) as Document;
  const sheets = [...copy.querySelectorAll('link,style')];
  const cache = new Map<string, Promise<string>>();
  let cssBytes = 0;
  let expandedBytes = 0;
  let insertedBytes = 0;
  const resolveCss = async (css: string, base: string, parents: string[]): Promise<string> => {
    signal.throwIfAborted();
    cssBytes += css.length;
    if (cssBytes > 2 * 1024 * 1024) throw new Error('章节样式过大，暂时无法提取朗读正文');
    const pattern = /@import\s+(?:url\(\s*)?(?:(["'])(.*?)\1|([^'"\s;)]+))\s*\)?\s*([^;]*);/giu;
    let output = '',
      offset = 0;
    const append = (part: string) => {
      signal.throwIfAborted();
      expandedBytes += part.length;
      if (expandedBytes > 2 * 1024 * 1024) throw new Error('章节样式过大，暂时无法提取朗读正文');
      output += part;
    };
    for (const match of css.matchAll(pattern)) {
      append(css.slice(offset, match.index));
      const path = archiveHref(match[2] ?? match[3] ?? '', base);
      if (path && !parents.includes(path)) {
        const imported = await readCss(path, parents);
        const media = match[4]?.trim();
        if (media) append(`@media ${media}{`);
        append(imported);
        if (media) append('}');
      }
      offset = match.index + match[0].length;
    }
    append(css.slice(offset));
    return sanitizeCss(output).replace(/url\(\s*(['"]?)(.*?)\1\s*\)/giu, 'none');
  };
  const readCss = (path: string, parents: string[]): Promise<string> => {
    signal.throwIfAborted();
    if (parents.length > 8 || cache.size >= 64)
      throw new Error('章节样式引用过多，暂时无法提取朗读正文');
    if (!book.loadText) return Promise.resolve('');
    let pending = cache.get(path);
    if (!pending) {
      pending = abortable(book.loadText(path), signal).then((css) =>
        resolveCss(css ?? '', path, [...parents, path]),
      );
      cache.set(path, pending);
    }
    return pending;
  };
  for (const source of documentStylesheets(doc)) {
    signal.throwIfAborted();
    const original = sheets[source.index];
    if (!original) continue;
    const path = source.href && archiveHref(source.href, href);
    const css =
      source.css !== undefined
        ? await resolveCss(source.css, href, [])
        : path
          ? await readCss(path, [])
          : '';
    signal.throwIfAborted();
    insertedBytes += css.length;
    if (insertedBytes > 2 * 1024 * 1024) throw new Error('章节样式过大，暂时无法提取朗读正文');
    const style = copy.createElementNS(copy.documentElement.namespaceURI, 'style');
    const media = original.getAttribute('media');
    if (media) style.setAttribute('media', media);
    style.textContent = css;
    original.replaceWith(style);
  }
  signal.throwIfAborted();
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-same-origin');
  frame.setAttribute('aria-hidden', 'true');
  frame.setAttribute('tabindex', '-1');
  frame.dataset.readerTtsDocument = '';
  frame.style.cssText = `position:fixed;left:-100000px;top:0;width:${Math.max(1, size.width)}px;height:${Math.max(1, size.height)}px;opacity:0;pointer-events:none;border:0;`;
  const url = URL.createObjectURL(
    new Blob([serializeDocument(copy, doc.contentType)], { type: doc.contentType }),
  );
  const dispose = () => {
    frame.remove();
    URL.revokeObjectURL(url);
  };
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(new Error('读取朗读章节超时')), 8000);
  const active = AbortSignal.any([signal, timeout.signal]);
  active.addEventListener('abort', dispose, { once: true });
  try {
    const loaded = new Promise<void>((resolve, reject) => {
      frame.addEventListener('load', () => {
        if (frame.contentDocument?.URL === url) resolve();
      });
      frame.addEventListener('error', () => reject(new Error('无法读取朗读章节')), { once: true });
    });
    frame.src = url;
    document.body.append(frame);
    await abortable(loaded, active);
    active.throwIfAborted();
    const styled = frame.contentDocument;
    if (!styled?.body) throw new Error('章节没有可读取的正文');
    const sources = [doc.body, ...doc.body.querySelectorAll('*')];
    const copies = [styled.body, ...styled.body.querySelectorAll('*')];
    if (sources.length !== copies.length) throw new Error('朗读章节的结构与原文不一致');
    const elements = new WeakMap<Element, Element>(
      sources.map((source, index) => [source, copies[index]!]),
    );
    const hidden = new WeakMap<Element, boolean>();
    return {
      element: (source: Element) => elements.get(source),
      hidden(source: Element) {
        let value = hidden.get(source);
        if (value === undefined) {
          const element = elements.get(source);
          const style = element && styled.defaultView?.getComputedStyle(element);
          value = Boolean(
            style &&
            (style.display === 'none' ||
              ['hidden', 'collapse'].includes(style.visibility) ||
              style.opacity === '0' ||
              style.contentVisibility === 'hidden'),
          );
          hidden.set(source, value);
        }
        return value;
      },
      dispose: () => {
        active.removeEventListener('abort', dispose);
        dispose();
      },
    };
  } catch (error) {
    active.removeEventListener('abort', dispose);
    dispose();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
