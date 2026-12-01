import { selectionSegments } from './selectionSegments';

/** A small, inert text replica uses measured glyph positions, including EPUB inline styles. */
export function selectionMagnifier(doc: Document, layer: HTMLElement) {
  const lens = doc.createElement('div');
  lens.dataset.selectionMagnifier = '';
  lens.style.cssText =
    'position:absolute;z-index:1;width:116px;height:116px;border-radius:50%;overflow:hidden;pointer-events:none;border:1px solid rgba(100,110,120,.35);box-shadow:0 3px 12px #0003;contain:strict;';
  const scene = doc.createElement('div');
  scene.style.cssText = 'position:absolute;left:0;top:0;transform-origin:0 0;';
  const marks = doc.createElement('div');
  const text = doc.createElement('div');
  const stem = doc.createElement('div');
  stem.style.cssText = 'position:absolute;width:1.5px;background:#1676c8;';
  scene.append(marks, text, stem);
  lens.append(scene);
  layer.append(lens);
  lens.hidden = true;
  const segmenter = selectionSegments('grapheme');
  let cached: { node: Node; x: number; y: number } | null = null;
  const hide = () => {
    lens.hidden = true;
    cached = null;
    text.replaceChildren();
  };
  return {
    hide,
    show(point: Range, selected: Range, rect: DOMRect) {
      const x = rect.left;
      const y = rect.top + rect.height / 2;
      // A chapter iframe may span many columns and be translated far off screen.
      const frame = doc.defaultView?.frameElement?.getBoundingClientRect();
      const left = Math.max(0, -(frame?.left ?? 0));
      const top = Math.max(0, -(frame?.top ?? 0));
      const right = Math.min(
        doc.documentElement.clientWidth,
        window.innerWidth - (frame?.left ?? 0),
      );
      const bottom = Math.min(
        doc.documentElement.clientHeight,
        window.innerHeight - (frame?.top ?? 0),
      );
      lens.style.left = `${Math.max(left + 4, Math.min(x - 58, right - 122))}px`;
      const preferredTop = y - 148 >= top + 4 ? y - 148 : y + 34;
      lens.style.top = `${Math.max(top + 4, Math.min(preferredTop, bottom - 122))}px`;
      lens.style.background = doc.defaultView!.getComputedStyle(
        doc.documentElement,
      ).backgroundColor;
      // Cache a generous neighborhood, then only translate it during fine adjustments.
      if (
        !cached ||
        cached.node !== point.startContainer ||
        Math.abs(x - cached.x) > 65 ||
        Math.abs(y - cached.y) > 45
      ) {
        cached = { node: point.startContainer, x, y };
        const fragment = doc.createDocumentFragment();
        let block = point.startContainer.parentElement!;
        while (
          block.parentElement &&
          block !== doc.body &&
          doc.defaultView!.getComputedStyle(block).display === 'inline'
        )
          block = block.parentElement;
        const roots = [block.previousElementSibling, block, block.nextElementSibling].filter(
          (el): el is Element => !!el && el !== layer,
        );
        const probe = doc.createRange();
        for (const root of roots) {
          const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          for (
            let node = walker.nextNode() as Text | null;
            node;
            node = walker.nextNode() as Text | null
          ) {
            if (layer.contains(node) || !node.data.trim()) continue;
            probe.selectNodeContents(node);
            if (
              !Array.from(probe.getClientRects()).some(
                (r) =>
                  r.right > x - 130 && r.left < x + 130 && r.bottom > y - 100 && r.top < y + 100,
              )
            )
              continue;
            const css = doc.defaultView!.getComputedStyle(node.parentElement!);
            if (css.visibility !== 'visible') continue;
            // Only materialize glyphs in the neighborhood; their measured boxes preserve punctuation spacing.
            const segments = segmenter(node);
            const parts: Intl.SegmentData[] = [];
            const intersects = () =>
              Array.from(probe.getClientRects()).some(
                (r) =>
                  r.right > x - 130 && r.left < x + 130 && r.bottom > y - 100 && r.top < y + 100,
              );
            // Bisect long paragraphs so a lens move never measures every character of a chapter.
            const collect = (start: number, end: number) => {
              probe.setStart(node!, start);
              probe.setEnd(node!, end);
              if (!intersects()) return;
              if (end - start > 64) {
                const middle = segments.containing(Math.floor((start + end) / 2))!.index;
                if (middle > start) {
                  collect(start, middle);
                  collect(middle, end);
                  return;
                }
              }
              for (let offset = start; offset < end;) {
                const part = segments.containing(offset)!;
                parts.push(part);
                offset = part.index + part.segment.length;
              }
            };
            collect(0, node.length);
            for (const part of parts) {
              probe.setStart(node, part.index);
              probe.setEnd(node, part.index + part.segment.length);
              const r = probe.getBoundingClientRect();
              if (
                !r.width ||
                r.right < x - 130 ||
                r.left > x + 130 ||
                r.bottom < y - 100 ||
                r.top > y + 100
              )
                continue;
              const glyph = doc.createElement('span');
              glyph.textContent = part.segment;
              glyph.style.cssText = `position:absolute;left:${r.left}px;top:${r.top}px;height:${r.height}px;line-height:${r.height}px;white-space:pre;`;
              glyph.style.fontFamily = css.fontFamily;
              glyph.style.fontSize = css.fontSize;
              glyph.style.fontWeight = css.fontWeight;
              glyph.style.fontStyle = css.fontStyle;
              glyph.style.color = css.color;
              fragment.append(glyph);
            }
          }
        }
        text.replaceChildren(fragment);
      }
      marks.replaceChildren();
      for (const r of Array.from(selected.getClientRects())) {
        if (r.right < x - 50 || r.left > x + 50 || r.bottom < y - 50 || r.top > y + 50) continue;
        const mark = doc.createElement('div');
        mark.style.cssText = `position:absolute;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;background:rgba(22,118,200,.25);`;
        marks.append(mark);
      }
      stem.style.left = `${x}px`;
      stem.style.top = `${rect.top}px`;
      stem.style.height = `${rect.height}px`;
      scene.style.transform = `translate(${58 - x * 1.65}px,${58 - y * 1.65}px) scale(1.65)`;
      lens.hidden = false;
    },
  };
}
