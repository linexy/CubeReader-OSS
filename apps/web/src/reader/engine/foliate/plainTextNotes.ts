import { noteText } from './footnotes';
import type { FoliateView, FoliateOverlayer, OverlayDraw } from './vendorTypes';

interface PlainNote {
  number: string;
  range: Range;
  body: Element;
  text: string;
}
const notes = new WeakMap<Document, PlainNote[]>();
const definition = /^注\s*([0-9０-９]{1,3})\s*[：:]\s*\S/u;
const normalizeNumber = (value: string) => value.normalize('NFKC');

/** Pair explicit (注N) prose with unique trailing 注N: paragraphs in the same chapter. */
export function plainTextNotes(doc: Document): PlainNote[] {
  const cached = notes.get(doc);
  if (cached) return cached;
  const definitions = new Map<string, Element | null>();
  const definitionBodies = new Set<Element>();
  const paragraphs = [...doc.body.querySelectorAll('p,li')];
  for (const paragraph of paragraphs.reverse()) {
    const text = paragraph.textContent?.trim() ?? '';
    if (!text) continue;
    const match = definition.exec(text);
    if (!match || paragraph.querySelector('p,li')) break;
    definitionBodies.add(paragraph);
    const number = normalizeNumber(match[1]!);
    definitions.set(number, definitions.has(number) ? null : paragraph);
  }
  const result: PlainNote[] = [];
  if (definitions.size) {
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => {
        const paragraph = node.parentElement?.closest('p,li');
        return (paragraph && definitionBodies.has(paragraph)) ||
          node.parentElement?.closest('script,style,noscript,a,pre,code,[data-reader-note]')
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT;
      },
    });
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      for (const match of node.data.matchAll(/[（(]注\s*([0-9０-９]{1,3})\s*[）)]/gu)) {
        const number = normalizeNumber(match[1]!);
        const body = definitions.get(number);
        if (!body || !(node.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING))
          continue;
        const text = noteText(body);
        if (!text) continue;
        const range = doc.createRange();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        result.push({ number, range, body, text });
      }
    }
  }
  notes.set(doc, result);
  return result;
}

/** Draw above original text: wrapping or splitting publisher text would invalidate saved CFIs. */
export class PlainTextNoteMarkers {
  private painted = new WeakMap<FoliateOverlayer, Document>();
  constructor(
    private readonly view: FoliateView,
    private readonly signal: AbortSignal,
    private readonly activate: (text: string, range: Range) => void,
  ) {
    view.addEventListener(
      'create-overlay',
      () =>
        queueMicrotask(() => {
          if (!signal.aborted) this.refresh();
        }),
      { signal },
    );
  }
  refresh() {
    for (const { doc, overlayer } of this.view.renderer.getContents()) {
      if (!overlayer || this.painted.get(overlayer) === doc) continue;
      plainTextNotes(doc).forEach((note, index) => {
        const draw: OverlayDraw = (rects) => {
          const svg = (tag: string) => document.createElementNS('http://www.w3.org/2000/svg', tag);
          const group = svg('g');
          group.setAttribute('data-reader-plain-noteref', note.number);
          group.setAttribute('role', 'button');
          group.setAttribute('aria-label', `注释 ${note.number}`);
          group.setAttribute('aria-haspopup', 'dialog');
          group.setAttribute('tabindex', '0');
          group.style.pointerEvents = 'auto';
          group.style.cursor = 'pointer';
          const background = doc.defaultView!.getComputedStyle(doc.documentElement).backgroundColor;
          const regions = [...rects];
          for (const rect of regions) {
            const mask = svg('rect');
            mask.setAttribute('x', String(rect.x));
            mask.setAttribute('y', String(rect.y));
            mask.setAttribute('width', String(rect.width));
            mask.setAttribute('height', String(rect.height));
            mask.setAttribute('fill', background);
            group.append(mask);
          }
          const rect = regions.reduce<DOMRect | undefined>(
            (best, rect) => (!best || rect.width > best.width ? rect : best),
            undefined,
          );
          if (rect) {
            const x = rect.x + rect.width / 2,
              y = rect.y + rect.height / 2;
            const circle = svg('circle');
            circle.setAttribute('cx', String(x));
            circle.setAttribute('cy', String(y));
            circle.setAttribute('r', '9');
            circle.setAttribute('fill', '#a96a29');
            const label = svg('text');
            label.setAttribute('x', String(x));
            label.setAttribute('y', String(y));
            label.setAttribute('text-anchor', 'middle');
            label.setAttribute('dominant-baseline', 'central');
            label.setAttribute('fill', '#ffffff');
            label.style.font = '12px sans-serif';
            label.textContent = '注';
            group.append(circle, label);
          }
          const open = (event: Event) => {
            event.preventDefault();
            event.stopPropagation();
            if (!this.signal.aborted && doc.getSelection()?.isCollapsed !== false)
              this.activate(note.text, note.range);
          };
          group.addEventListener('click', open);
          group.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' || event.key === ' ') open(event);
          });
          return group;
        };
        overlayer.add(`cubereader:plain-note:${index}`, note.range, draw, {
          color: '#a96a29',
          writingMode: 'horizontal-tb',
        });
      });
      this.painted.set(overlayer, doc);
    }
  }
}
