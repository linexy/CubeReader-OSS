import { noteBody } from './footnotes';
import { plainTextNotes } from './plainTextNotes';

const omitted = new Set([
  'head',
  'script',
  'style',
  'noscript',
  'template',
  'nav',
  'rt',
  'rp',
  'iframe',
  'object',
  'embed',
  'canvas',
  'audio',
  'video',
  'button',
  'input',
  'textarea',
  'select',
]);
const noteTypes = new Set([
  'footnote',
  'footnotes',
  'endnote',
  'endnotes',
  'rearnote',
  'rearnotes',
]);
const silentTypes = new Set([
  'toc',
  'landmarks',
  'page-list',
  'noteref',
  'biblioref',
  'glossref',
  'backlink',
]);
const silentRoles = new Set([
  'navigation',
  'doc-toc',
  'doc-pagelist',
  'doc-noteref',
  'doc-biblioref',
  'doc-glossref',
  'doc-backlink',
]);
const blocks =
  'p,div,section,article,aside,li,dt,dd,blockquote,h1,h2,h3,h4,h5,h6,figcaption,pre,tr';
const types = (element: Element) =>
  (
    element.getAttributeNS('http://www.idpf.org/2007/ops', 'type') ??
    element.getAttribute('epub:type') ??
    ''
  ).split(/\s+/u);
const roles = (element: Element) => (element.getAttribute('role') ?? '').split(/\s+/u);

export function ttsNoteBodies(doc: Document, targets: Iterable<Element> = []) {
  const bodies = new Set<Element>();
  for (const element of doc.body.querySelectorAll('*'))
    if (
      types(element).some((type) => noteTypes.has(type)) ||
      roles(element).some((role) =>
        ['doc-footnote', 'doc-endnote', 'doc-endnotes'].includes(role),
      ) ||
      element.hasAttribute('data-reader-note-body')
    )
      bodies.add(element);
  for (const note of plainTextNotes(doc)) bodies.add(note.body);
  for (const target of targets) {
    const body = noteBody(target);
    if (body && body !== doc.body && body !== doc.documentElement) bodies.add(body);
  }
  // Omit the heading of a notes-only wrapper, while retaining mixed prose beside notes.
  for (const body of bodies) {
    let parent = body.parentElement;
    while (
      parent &&
      parent !== doc.body &&
      [...parent.childNodes].every((node) => node.nodeType !== 3 || !node.textContent?.trim()) &&
      [...parent.children].every(
        (child) => bodies.has(child) || child.matches('h1,h2,h3,h4,h5,h6,hr'),
      )
    ) {
      bodies.add(parent);
      parent = parent.parentElement;
    }
  }
  return bodies;
}

interface Boundary {
  node: Node;
  offset: number;
}
export interface TtsTextOptions {
  hidden?: (element: Element) => boolean;
  noteBodies?: ReadonlySet<Element>;
  noteReference?: (element: Element) => boolean;
}

/** Read without editing publisher nodes. Image alternatives use an element range, not invented text nodes. */
export function ttsTextIndex(doc: Document, options: TtsTextOptions = {}) {
  let text = '';
  const starts: Boundary[] = [],
    ends: Boundary[] = [];
  const boundary = () => {
    while (text.endsWith(' ')) {
      text = text.slice(0, -1);
      starts.pop();
      ends.pop();
    }
    if (text && !text.endsWith('\n')) {
      const point = ends.at(-1)!;
      text += '\n';
      starts.push(point);
      ends.push(point);
    }
  };
  const append = (value: string, points: (index: number) => [Boundary, Boundary]) => {
    for (let i = 0; i < value.length; i++) {
      const char = value[i]!;
      if (/[\u00ad\u200b\u2060\ufeff]/u.test(char)) continue;
      const [start, end] = points(i);
      if (/\s/u.test(char)) {
        if (!text || text.endsWith('\n')) continue;
        if (text.endsWith(' ')) {
          ends[ends.length - 1] = end;
          continue;
        }
        text += ' ';
      } else text += char;
      starts.push(start);
      ends.push(end);
    }
  };
  const excluded = (element: Element) =>
    omitted.has(element.localName.toLowerCase()) ||
    options.noteBodies?.has(element) ||
    element.hasAttribute('hidden') ||
    element.getAttribute('aria-hidden')?.toLowerCase() === 'true' ||
    types(element).some((type) => silentTypes.has(type) || noteTypes.has(type)) ||
    roles(element).some((role) => silentRoles.has(role)) ||
    element.hasAttribute('data-reader-noteref') ||
    options.noteReference?.(element) ||
    options.hidden?.(element);
  let previousBlock: Element | null = null;
  if (!doc.body || excluded(doc.body))
    return {
      text,
      range: (_start: number, _end: number): Range => {
        throw new Error('章节没有可朗读正文');
      },
    };
  const plainNoteSpans = new Map<Text, { start: number; end: number }[]>();
  for (const note of plainTextNotes(doc)) {
    if (note.range.startContainer === note.range.endContainer) {
      const node = note.range.startContainer as Text;
      const list = plainNoteSpans.get(node) ?? [];
      list.push({ start: note.range.startOffset, end: note.range.endOffset });
      plainNoteSpans.set(node, list);
    }
  }
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.nodeType === 1 && excluded(node as Element)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  });
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node.nodeType === 1) {
      const element = node as Element,
        tag = element.localName.toLowerCase();
      if (tag === 'br') boundary();
      if (tag === 'img') {
        const caption = element.closest('figure')?.querySelector('figcaption');
        const alt =
          !caption?.textContent?.trim() || excluded(caption)
            ? element.getAttribute('alt')?.replace(/\s+/gu, ' ').trim()
            : '';
        if (!alt || roles(element).some((role) => ['presentation', 'none'].includes(role)))
          continue;
        boundary();
        const parent = element.parentNode!,
          offset = [...parent.childNodes].indexOf(element);
        append(alt, () => [
          { node: parent, offset },
          { node: parent, offset: offset + 1 },
        ]);
        boundary();
      }
      continue;
    }
    const value = node as Text;
    const omittedSpans = plainNoteSpans.get(value);
    const appendTextNode = () => {
      if (!omittedSpans?.length) {
        append(value.data, (offset) => [
          { node: value, offset },
          { node: value, offset: offset + 1 },
        ]);
        return;
      }
      let cursor = 0;
      for (const span of omittedSpans) {
        if (span.start > cursor) {
          const base = cursor;
          append(value.data.slice(base, span.start), (offset) => [
            { node: value, offset: base + offset },
            { node: value, offset: base + offset + 1 },
          ]);
        }
        cursor = Math.max(cursor, span.end);
      }
      if (cursor < value.data.length) {
        const base = cursor;
        append(value.data.slice(base), (offset) => [
          { node: value, offset: base + offset },
          { node: value, offset: base + offset + 1 },
        ]);
      }
    };
    if (!value.data.trim()) {
      appendTextNode();
      continue;
    }
    const block = value.parentElement?.closest(blocks) ?? doc.body;
    if (block !== previousBlock) boundary();
    previousBlock = block;
    appendTextNode();
  }
  while (/\s/u.test(text.at(-1) ?? '') && text) {
    text = text.slice(0, -1);
    starts.pop();
    ends.pop();
  }
  return {
    text,
    range(start: number, end: number) {
      const a = starts[start],
        b = ends[end - 1];
      if (!a || !b || end <= start) throw new Error('朗读文字位置无效');
      const range = doc.createRange();
      range.setStart(a.node, a.offset);
      range.setEnd(b.node, b.offset);
      return range;
    },
  };
}
