import { selectionSegments } from './selectionSegments';
import { selectionMagnifier } from './selectionMagnifier';

/** Touch selections stay as DOM Ranges, never native Selections (which open the iOS edit menu). */
export function touchSelection(
  doc: Document,
  signal: AbortSignal,
  publish: (range: Range | null) => void,
) {
  const enabled = () => window.matchMedia('(max-width: 767px) and (pointer: coarse)').matches;
  const style = doc.createElement('style');
  style.textContent = `@media (pointer: coarse) {
    html[data-touch-selection], html[data-touch-selection] body,
    html[data-touch-selection] body * { -webkit-user-select: none !important; user-select: none !important; -webkit-touch-callout: none !important; }
  }`;
  doc.head.append(style);
  const layer = doc.createElement('div');
  layer.dataset.touchSelectionOverlay = '';
  layer.setAttribute('aria-hidden', 'true');
  layer.style.cssText =
    'position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none;';
  doc.body.append(layer);
  const highlights = doc.createElement('div');
  layer.append(highlights);
  const handles = new Map<'start' | 'end', HTMLElement>();
  for (const edge of ['start', 'end'] as const) {
    const handle = doc.createElement('div');
    handle.dataset.selectionHandle = edge;
    handle.style.cssText = 'position:absolute;width:44px;pointer-events:auto;touch-action:none;';
    handle.style.clipPath = edge === 'start' ? 'inset(0 0 10px 0)' : 'inset(10px 0 0 0)';
    const stem = doc.createElement('div');
    stem.style.cssText =
      'position:absolute;left:21px;top:10px;bottom:10px;width:2px;background:#1676c8;';
    const dot = doc.createElement('div');
    dot.style.cssText = `position:absolute;left:15px;${edge === 'start' ? 'top:0' : 'bottom:0'};width:14px;height:14px;border-radius:50%;background:#1676c8;`;
    handle.append(stem, dot);
    // Keep the original touch target attached throughout the gesture.
    handles.set(edge, handle);
  }
  const magnifier = selectionMagnifier(doc, layer);
  let range: Range | null = null;
  let frame = 0;
  let pending: { x: number; y: number } | null = null;
  let published = false;
  const graphemes = selectionSegments('grapheme');
  const words = selectionSegments('word', doc.documentElement.lang || 'zh');
  let timer: ReturnType<typeof setTimeout> | undefined;
  let gesture: {
    x: number;
    y: number;
    dx: number;
    dy: number;
    dragging: 'start' | 'end' | null;
  } | null = null;
  let suppressClick = false;
  const stopTimer = () => clearTimeout(timer);
  const clear = () => {
    stopTimer();
    gesture = null;
    cancelAnimationFrame(frame);
    pending = null;
    frame = 0;
    magnifier.hide();
    range = null;
    highlights.replaceChildren();
    for (const handle of handles.values()) handle.remove();
    if (published) publish(null);
    published = false;
  };
  const caret = (x: number, y: number) => {
    const api = doc as Document & {
      caretPositionFromPoint?: (
        x: number,
        y: number,
      ) => { offsetNode: Node; offset: number } | null;
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
    };
    // Handles must not intercept the text hit test underneath the finger.
    for (const handle of handles.values()) handle.style.pointerEvents = 'none';
    const point = api.caretPositionFromPoint?.(x, y);
    const result = point ? doc.createRange() : api.caretRangeFromPoint?.(x, y);
    for (const handle of handles.values()) handle.style.pointerEvents = 'auto';
    if (point && result) {
      result.setStart(point.offsetNode, point.offset);
      result.collapse(true);
    }
    if (
      !result ||
      result.startContainer.nodeType !== Node.TEXT_NODE ||
      !doc.body.contains(result.startContainer) ||
      layer.contains(result.startContainer)
    )
      return null;
    // Native caret APIs can return UTF-16 offsets inside emoji/combining sequences.
    const node = result.startContainer as Text;
    const part = graphemes(node).containing(result.startOffset);
    if (part && result.startOffset > part.index) {
      const probe = doc.createRange();
      probe.setStart(node, part.index);
      probe.setEnd(node, part.index + part.segment.length);
      const rect = probe.getBoundingClientRect();
      result.setStart(
        node,
        x < rect.left + rect.width / 2 ? part.index : part.index + part.segment.length,
      );
      result.collapse(true);
    }
    return result;
  };
  const targetElement = (target: EventTarget | null): Element | null =>
    target instanceof Element ? target : ((target as Node | null)?.parentElement ?? null);
  const boundaryRect = (edge: 'start' | 'end') => {
    if (!range) return null;
    const boundary = range.cloneRange();
    boundary.collapse(edge === 'start');
    const direct = boundary.getClientRects()[0];
    if (direct) return direct;
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
    const fallback = edge === 'start' ? rects[0] : rects.at(-1);
    if (!fallback) return null;
    return edge === 'start'
      ? fallback
      : new DOMRect(fallback.right, fallback.top, 0, fallback.height);
  };
  const showMagnifier = () => {
    if (!range || !gesture?.dragging) return;
    const rect = boundaryRect(gesture.dragging);
    if (!rect) return;
    const boundary = range.cloneRange();
    boundary.collapse(gesture.dragging === 'start');
    magnifier.show(boundary, range, rect);
  };
  const paint = () => {
    highlights.replaceChildren();
    if (!range) return;
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
    for (const rect of rects) {
      const mark = doc.createElement('div');
      mark.style.cssText = `position:absolute;left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px;background:rgba(22,118,200,.25);`;
      highlights.append(mark);
    }
    for (const edge of ['start', 'end'] as const) {
      const boundary = range.cloneRange();
      boundary.collapse(edge === 'start');
      const rect = boundary.getClientRects()[0] ?? (edge === 'start' ? rects[0] : rects.at(-1));
      if (!rect) continue;
      const x = edge === 'start' ? rect.left : rect.right;
      const handle = handles.get(edge)!;
      handle.style.left = `${x - 22}px`;
      handle.style.top = `${rect.top - 10}px`;
      handle.style.height = `${rect.height + 20}px`;
      if (!handle.isConnected) layer.append(handle);
    }
  };
  const extend = (x: number, y: number, edge: 'start' | 'end') => {
    const point = caret(x, y);
    if (!range || !point) return;
    const fixed = range.cloneRange();
    fixed.collapse(edge === 'end');
    const order = point.compareBoundaryPoints(Range.START_TO_START, fixed);
    if (order === 0) return;
    const next = doc.createRange();
    const first = order < 0 ? point : fixed;
    const last = order < 0 ? fixed : point;
    next.setStart(first.startContainer, first.startOffset);
    next.setEnd(last.startContainer, last.startOffset);
    if (gesture) gesture.dragging = order < 0 ? 'start' : 'end';
    const changed =
      next.compareBoundaryPoints(Range.START_TO_START, range) !== 0 ||
      next.compareBoundaryPoints(Range.END_TO_END, range) !== 0;
    range = next;
    if (changed) paint();
    showMagnifier();
  };
  const flush = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    if (pending && gesture?.dragging)
      extend(pending.x + gesture.dx, pending.y + gesture.dy, gesture.dragging);
    pending = null;
  };
  const beginAdjustment = () => {
    if (published) publish(null);
    published = false;
    showMagnifier();
  };
  const consume = (event: Event) => {
    if (event.cancelable) event.preventDefault();
    event.stopImmediatePropagation();
  };
  const options = { capture: true, passive: false, signal };
  doc.addEventListener(
    'touchstart',
    (event) => {
      if (!enabled()) return;
      stopTimer();
      suppressClick = false;
      if (event.touches.length !== 1) {
        clear();
        return;
      }
      const point = event.touches[0]!;
      const target = targetElement(event.target);
      const handle = target?.closest<HTMLElement>('[data-selection-handle]') ?? null;
      if (range && handle) {
        gesture = {
          x: point.clientX,
          y: point.clientY,
          dragging: handle.dataset.selectionHandle as 'start' | 'end',
          dx: 0,
          dy: 0,
        };
        const rect = boundaryRect(gesture.dragging!);
        if (rect) {
          gesture.dx = rect.left - point.clientX;
          gesture.dy = rect.top + rect.height / 2 - point.clientY;
        }
        beginAdjustment();
        suppressClick = true;
        consume(event);
        return;
      }
      clear();
      if (target?.closest('a,button,input,textarea,select,[contenteditable]')) return;
      gesture = { x: point.clientX, y: point.clientY, dx: 0, dy: 0, dragging: null };
      timer = setTimeout(() => {
        if (!gesture || signal.aborted) return;
        const initial = caret(gesture.x, gesture.y);
        if (!initial) return;
        const node = initial.startContainer as Text;
        const offset = Math.min(initial.startOffset, node.length - 1);
        if (offset < 0) return;
        const word = words(node).containing(offset);
        const segment = word?.isWordLike ? word : graphemes(node).containing(offset);
        if (!segment || !segment.segment.trim()) return;
        initial.setStart(node, segment.index);
        initial.setEnd(node, segment.index + segment.segment.length);
        range = initial;
        gesture.dragging = 'end';
        suppressClick = true;
        paint();
        beginAdjustment();
      }, 400);
    },
    options,
  );
  doc.addEventListener(
    'touchmove',
    (event) => {
      if (!gesture) return;
      const point = event.touches[0];
      if (event.touches.length !== 1 || !point) {
        clear();
        return;
      }
      if (gesture.dragging) {
        consume(event);
        pending = { x: point.clientX, y: point.clientY };
        if (!frame) frame = requestAnimationFrame(flush);
      } else if (Math.hypot(point.clientX - gesture.x, point.clientY - gesture.y) > 8) {
        stopTimer();
        gesture = null;
      }
    },
    options,
  );
  doc.addEventListener(
    'touchend',
    (event) => {
      stopTimer();
      if (gesture?.dragging) {
        consume(event);
        const point = event.changedTouches[0];
        if (point && (pending || point.clientX !== gesture.x || point.clientY !== gesture.y))
          pending = { x: point.clientX, y: point.clientY };
        flush();
        magnifier.hide();
        if (range) {
          publish(range);
          published = true;
        }
      }
      gesture = null;
    },
    options,
  );
  doc.addEventListener('touchcancel', () => clear(), options);
  doc.addEventListener(
    'click',
    (event) => {
      if (suppressClick) {
        consume(event);
        suppressClick = false;
      }
    },
    options,
  );
  doc.addEventListener(
    'pointerdown',
    (event) => {
      if (targetElement(event.target)?.closest('[data-selection-handle]'))
        event.stopImmediatePropagation();
    },
    options,
  );
  const media = window.matchMedia('(max-width: 767px) and (pointer: coarse)');
  const refresh = () => {
    doc.documentElement.toggleAttribute('data-touch-selection', enabled());
    clear();
  };
  refresh();
  media.addEventListener('change', refresh, { signal });
  doc.addEventListener('scroll', clear, { signal, passive: true });
  window.addEventListener('resize', clear, { signal });
  signal.addEventListener(
    'abort',
    () => {
      clear();
      doc.documentElement.removeAttribute('data-touch-selection');
      style.remove();
      layer.remove();
    },
    { once: true },
  );
  return {
    clear,
    get active() {
      return range !== null;
    },
  };
}
