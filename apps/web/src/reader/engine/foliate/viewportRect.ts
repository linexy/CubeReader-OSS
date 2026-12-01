import type { ReaderSelection } from '../types';

/** Convert an EPUB range from its scaled iframe into the visible reading viewport. */
export function viewportRangeRect(
  range: Range,
  view: HTMLElement,
): ReaderSelection['viewportRect'] | null {
  const doc = range.startContainer.ownerDocument;
  const iframe = doc?.defaultView?.frameElement;
  const frame = iframe?.getBoundingClientRect();
  const scaleX = frame && iframe?.clientWidth ? frame.width / iframe.clientWidth : 1;
  const scaleY = frame && iframe?.clientHeight ? frame.height / iframe.clientHeight : 1;
  const host = view.getBoundingClientRect();
  const viewport = window.visualViewport;
  const offsetX = viewport?.offsetLeft ?? 0,
    offsetY = viewport?.offsetTop ?? 0;
  const rect = Array.from(range.getClientRects())
    .map((rect) => ({
      x: rect.x * scaleX + (frame?.x ?? 0),
      y: rect.y * scaleY + (frame?.y ?? 0),
      width: rect.width * scaleX,
      height: rect.height * scaleY,
    }))
    .filter(
      (rect) =>
        rect.width > 0 &&
        rect.height > 0 &&
        rect.x < Math.min(host.right, offsetX + (viewport?.width ?? innerWidth)) &&
        rect.x + rect.width > Math.max(host.left, offsetX) &&
        rect.y < Math.min(host.bottom, offsetY + (viewport?.height ?? innerHeight)) &&
        rect.y + rect.height > Math.max(host.top, offsetY),
    )
    .at(0);
  return rect ? { ...rect, x: rect.x - offsetX, y: rect.y - offsetY } : null;
}
