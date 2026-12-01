import { Overlayer } from '../../../../../../vendor/foliate-js/overlayer.js';
import type { ReaderAnnotation, ReaderSelection } from '../types';
import { viewportRangeRect } from './viewportRect';
import type { FoliateView, FoliateOverlayer, OverlayDraw } from './vendorTypes';

interface PositionedAnnotation {
  model: ReaderAnnotation;
  index: number;
  anchor: (doc: Document) => Range | Element | number;
}
interface PaintedChapter {
  doc: Document;
  index: number;
  models: Map<string, PositionedAnnotation>;
  ranges: Map<string, Range>;
}
const keyFor = (id: string) => `cubereader:annotation:${id}`;
const UNDERLINE_GAP = 3;

const spacedUnderline: OverlayDraw = (rects, { color, writingMode }) => {
  const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  group.setAttribute('fill', color);
  const vertical = writingMode.startsWith('vertical');
  const thickness = 2;
  for (const rect of rects) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    if (vertical) {
      el.setAttribute('x', String(rect.right + UNDERLINE_GAP));
      el.setAttribute('y', String(rect.top));
      el.setAttribute('width', String(thickness));
      el.setAttribute('height', String(rect.height));
      el.setAttribute('rx', '1');
    } else {
      el.setAttribute('x', String(rect.left));
      el.setAttribute('y', String(rect.bottom + UNDERLINE_GAP));
      el.setAttribute('width', String(rect.width));
      el.setAttribute('height', String(thickness));
      el.setAttribute('rx', '1');
    }
    group.append(el);
  }
  return group;
};

const spacedWavy: OverlayDraw = (rects, { color, writingMode }) => {
  const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  group.setAttribute('fill', 'none');
  group.setAttribute('stroke', color);
  group.setAttribute('stroke-width', '1.6');
  group.setAttribute('stroke-linecap', 'round');
  group.setAttribute('stroke-linejoin', 'round');
  const vertical = writingMode.startsWith('vertical');
  const amp = 1.6;
  const halfWave = 4;
  for (const rect of rects) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    if (vertical) {
      const x = rect.right + UNDERLINE_GAP + 1;
      const steps = Math.max(2, Math.round(rect.height / halfWave));
      const seg = rect.height / steps;
      let d = `M${x} ${rect.top}`;
      for (let i = 0; i < steps; i++) {
        const yMid = rect.top + (i + 0.5) * seg;
        const yEnd = rect.top + (i + 1) * seg;
        const xCtrl = x + (i % 2 === 0 ? amp : -amp);
        d += ` Q${xCtrl} ${yMid} ${x} ${yEnd}`;
      }
      el.setAttribute('d', d);
    } else {
      const y = rect.bottom + UNDERLINE_GAP + 1.5;
      const steps = Math.max(2, Math.round(rect.width / halfWave));
      const seg = rect.width / steps;
      let d = `M${rect.left} ${y}`;
      for (let i = 0; i < steps; i++) {
        const xMid = rect.left + (i + 0.5) * seg;
        const xEnd = rect.left + (i + 1) * seg;
        const yCtrl = y + (i % 2 === 0 ? -amp : amp);
        d += ` Q${xMid} ${yCtrl} ${xEnd} ${y}`;
      }
      el.setAttribute('d', d);
    }
    group.append(el);
  }
  return group;
};

const drawers: Record<ReaderAnnotation['kind'], OverlayDraw> = {
  highlight: Overlayer.highlight,
  underline: spacedUnderline,
  wavy: spacedWavy,
};

const dottedUnderline: OverlayDraw = (rects, { color, writingMode }) => {
  const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  const vertical = writingMode.startsWith('vertical');
  for (const rect of rects) {
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    line.setAttribute('x1', String(vertical ? rect.right + UNDERLINE_GAP : rect.left + 1));
    line.setAttribute('y1', String(vertical ? rect.top + 1 : rect.bottom + UNDERLINE_GAP + 1));
    line.setAttribute('x2', String(vertical ? rect.right + UNDERLINE_GAP : rect.right - 1));
    line.setAttribute('y2', String(vertical ? rect.bottom - 1 : rect.bottom + UNDERLINE_GAP + 1));
    line.setAttribute('stroke', color);
    line.setAttribute('stroke-width', '2');
    line.setAttribute('stroke-linecap', 'round');
    line.setAttribute('stroke-dasharray', '0 4');
    group.append(line);
  }
  return group;
};

/** Paint only mounted chapters, using business IDs even when annotations share the same CFI. */
export class AnnotationOverlays {
  private models = new Map<string, PositionedAnnotation>();
  private chapters = new Map<number, Map<string, PositionedAnnotation>>();
  private painted = new WeakMap<FoliateOverlayer, PaintedChapter>();
  constructor(
    private readonly view: FoliateView,
    private readonly signal: AbortSignal,
    private readonly activated: (id: string, rect: ReaderSelection['viewportRect']) => void,
    private readonly failed: (id: string, error: unknown) => void,
  ) {
    view.addEventListener(
      'create-overlay',
      () => {
        // Upstream emits before attaching the new overlayer. Replay after that synchronous attach.
        queueMicrotask(() => {
          if (!signal.aborted) this.reconcile();
        });
      },
      { signal },
    );
    view.addEventListener(
      'show-annotation',
      (event) => {
        if (signal.aborted) return;
        const { value, index, range } = (
          event as CustomEvent<{ value: string; index: number; range: Range }>
        ).detail;
        if (!value.startsWith('cubereader:annotation:')) return;
        const id = value.slice('cubereader:annotation:'.length);
        const content = view.renderer.getContents().find((content) => content.index === index);
        if (this.models.has(id) && content?.doc.getSelection()?.isCollapsed !== false) {
          const rect = range && viewportRangeRect(range, view);
          if (rect) activated(id, rect);
        }
      },
      { signal },
    );
  }
  private removeModel(id: string) {
    const old = this.models.get(id);
    if (old) {
      const chapter = this.chapters.get(old.index);
      chapter?.delete(id);
      if (!chapter?.size) this.chapters.delete(old.index);
    }
    this.models.delete(id);
  }
  private store(model: ReaderAnnotation) {
    const previous = this.models.get(model.id);
    if (
      previous &&
      previous.model.cfi === model.cfi &&
      previous.model.kind === model.kind &&
      previous.model.color === model.color &&
      Boolean(previous.model.hasNote) === Boolean(model.hasNote)
    )
      return;
    this.removeModel(model.id);
    try {
      if (
        !model.id ||
        !model.cfi.startsWith('epubcfi(') ||
        !Object.hasOwn(drawers, model.kind) ||
        !/^#[0-9a-f]{6}$/i.test(model.color)
      )
        throw new Error('批注绘制参数无效');
      // Style/note edits keep the same verified CFI and its parsed navigation anchor.
      const resolved =
        previous?.model.cfi === model.cfi ? previous : this.view.resolveNavigation(model.cfi);
      if (!resolved?.anchor || resolved.index < 0 || !this.view.book.sections[resolved.index])
        throw new Error('批注位置无法绘制');
      const positioned = { model: { ...model }, index: resolved.index, anchor: resolved.anchor };
      this.models.set(model.id, positioned);
      if (!this.chapters.has(resolved.index)) this.chapters.set(resolved.index, new Map());
      this.chapters.get(resolved.index)!.set(model.id, positioned);
    } catch (error) {
      this.failed(model.id, error);
    }
  }
  set(annotations: readonly ReaderAnnotation[]) {
    this.signal.throwIfAborted();
    const ids = new Set(annotations.map((annotation) => annotation.id));
    for (const id of this.models.keys()) if (!ids.has(id)) this.removeModel(id);
    annotations.forEach((annotation) => this.store(annotation));
    this.reconcile();
  }
  upsert(annotation: ReaderAnnotation) {
    this.signal.throwIfAborted();
    this.store(annotation);
    this.reconcile([annotation.id]);
  }
  remove(id: string) {
    this.signal.throwIfAborted();
    this.removeModel(id);
    this.reconcile([id]);
  }
  refresh() {
    this.signal.throwIfAborted();
    // Layout/font changes need fresh ranges and writing mode even when the models are unchanged.
    this.reconcile(undefined, true);
  }
  hitTestPoint(
    doc: Document,
    x: number,
    y: number,
  ): { id: string; rect: ReaderSelection['viewportRect'] } | null {
    const content = this.view.renderer.getContents().find((c) => c.doc === doc);
    if (!content?.overlayer) return null;
    const painted = this.painted.get(content.overlayer);
    if (!painted || painted.ranges.size === 0) return null;
    // Generous finger-friendly vertical/horizontal padding that also covers the spaced underline (+3..5px)
    const padX = 4;
    const padTop = 6;
    const padBottom = 10;
    const entries = Array.from(painted.ranges.entries());
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      if (!entry) continue;
      const [id, range] = entry;
      if (!this.models.has(id)) continue;
      let rects: DOMRectList;
      try {
        rects = range.getClientRects();
      } catch {
        continue;
      }
      for (let j = 0; j < rects.length; j++) {
        const r = rects[j];
        if (!r || r.width <= 0 || r.height <= 0) continue;
        if (x >= r.left - padX && x <= r.right + padX && y >= r.top - padTop && y <= r.bottom + padBottom) {
          const rect = viewportRangeRect(range, this.view);
          if (rect) return { id, rect };
        }
      }
    }
    return null;
  }
  activate(id: string, rect: ReaderSelection['viewportRect']) {
    if (!this.signal.aborted && this.models.has(id)) {
      this.activated(id, rect);
    }
  }
  private reconcile(ids?: readonly string[], redraw = false) {
    for (const { doc, index, overlayer } of this.view.renderer.getContents()) {
      if (!overlayer) continue;
      let painted = this.painted.get(overlayer);
      const remounted = !painted || painted.doc !== doc || painted.index !== index;
      if (remounted) {
        for (const id of painted?.models.keys() ?? []) overlayer.remove(keyFor(id));
        painted = { doc, index, models: new Map(), ranges: new Map() };
        this.painted.set(overlayer, painted);
      }
      const chapter = this.chapters.get(index);
      // A single upsert touches only its ID. A new overlayer replays its complete chapter once.
      const changed =
        ids && !remounted ? ids : new Set([...painted!.models.keys(), ...(chapter?.keys() ?? [])]);
      for (const id of changed) {
        const positioned = chapter?.get(id);
        if (!redraw && positioned && painted!.models.get(id) === positioned) continue;
        if (painted!.models.delete(id)) {
          painted!.ranges.delete(id);
          overlayer.remove(keyFor(id));
        }
        if (!positioned) continue;
        const { model, anchor } = positioned;
        try {
          const range = anchor(doc);
          if (
            !range ||
            typeof range === 'number' ||
            !('startContainer' in range) ||
            range.collapsed ||
            !doc.body ||
            !doc.body.contains(range.commonAncestorContainer)
          )
            throw new Error('批注位置不在当前正文中');
          const key = keyFor(model.id);
          const draw: OverlayDraw = (rects, options) => {
            const element = (model.hasNote ? dottedUnderline : drawers[model.kind])(rects, options);
            element.setAttribute('data-annotation-style', model.hasNote ? 'thought' : model.kind);
            element.setAttribute('data-annotation-id', model.id);
            return element;
          };
          overlayer.add(key, range, draw, {
            color: model.color,
            writingMode: doc.defaultView?.getComputedStyle(doc.body).writingMode ?? 'horizontal-tb',
          });
          painted!.models.set(id, positioned);
          painted!.ranges.set(id, range);
        } catch (error) {
          this.failed(model.id, error);
        }
      }
    }
  }
  destroy() {
    this.models.clear();
    this.chapters.clear();
  }
}
