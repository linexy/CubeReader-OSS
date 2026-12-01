import { useEffect, useEffectEvent, useRef, useState, type PointerEvent } from 'react';
import type { ReaderImage } from '../../reader/engine/types';
import { useReadingViewport } from './useReadingViewport';

type View = { scale: number; x: number; y: number };
type Point = { x: number; y: number };
const initial: View = { scale: 1, x: 0, y: 0 };
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const midpoint = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

export function ReaderImageDialog({ image, onClose }: { image: ReaderImage; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const viewport = useReadingViewport();
  const [size, setSize] = useState({ width: 1, height: 1 });
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [view, setView] = useState(initial);
  const current = useRef(initial);
  const points = useRef(new Map<number, Point>());
  const gesture = useRef<{ point: Point; moved: boolean } | null>(null);
  const lastTap = useRef<{ point: Point; time: number } | null>(null);
  const pendingClose = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [{ width, height }, setArea] = useState({
    width: Math.max(1, viewport.width - 32),
    height: Math.max(1, viewport.height - 32),
  });
  const fit = Math.min(width / size.width, height / size.height);
  const imageWidth = size.width * fit;
  const imageHeight = size.height * fit;

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => {
      if (pendingClose.current !== null) clearTimeout(pendingClose.current);
      element.close();
    };
  }, []);
  useEffect(() => {
    // Keep the image within the safe areas, including after rotation.
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      setArea({
        width: Math.max(1, entry.contentRect.width),
        height: Math.max(1, entry.contentRect.height),
      });
      current.current = initial;
      points.current.clear();
      gesture.current = null;
      lastTap.current = null;
      if (pendingClose.current !== null) clearTimeout(pendingClose.current);
      pendingClose.current = null;
      setView(initial);
    });
    observer.observe(surface.current!);
    return () => observer.disconnect();
  }, []);

  function apply(next: View) {
    const scale = Math.max(1, Math.min(6, next.scale));
    const maxX = Math.max(0, (imageWidth * scale - width) / 2);
    const maxY = Math.max(0, (imageHeight * scale - height) / 2);
    current.current = {
      scale,
      x: Math.max(-maxX, Math.min(maxX, next.x)),
      y: Math.max(-maxY, Math.min(maxY, next.y)),
    };
    setView(current.current);
  }
  function zoom(scale: number, anchor: Point = { x: 0, y: 0 }) {
    const old = current.current;
    const ratio = Math.max(1, Math.min(6, scale)) / old.scale;
    apply({
      scale,
      x: anchor.x - (anchor.x - old.x) * ratio,
      y: anchor.y - (anchor.y - old.y) * ratio,
    });
  }
  function dismiss() {
    if (pendingClose.current !== null) clearTimeout(pendingClose.current);
    pendingClose.current = null;
    // Release the modal before restoring reader focus, including timer-driven taps.
    dialog.current?.close();
    onClose();
  }
  function point(event: { clientX: number; clientY: number }): Point {
    const rect = surface.current!.getBoundingClientRect();
    return {
      x: event.clientX - rect.left - rect.width / 2,
      y: event.clientY - rect.top - rect.height / 2,
    };
  }
  const wheel = useEffectEvent((event: WheelEvent) => {
    event.preventDefault();
    if (pendingClose.current !== null) clearTimeout(pendingClose.current);
    pendingClose.current = null;
    lastTap.current = null;
    if (status !== 'ready') return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1;
    zoom(current.current.scale * Math.exp(-event.deltaY * unit * 0.002), point(event));
  });
  useEffect(() => {
    const element = dialog.current!;
    const onWheel = (event: WheelEvent) => wheel(event);
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, []);

  function down(event: PointerEvent<HTMLDialogElement>) {
    if (event.button !== 0) return;
    if (pendingClose.current !== null) clearTimeout(pendingClose.current);
    pendingClose.current = null;
    const location = point(event);
    points.current.set(event.pointerId, location);
    if (points.current.size === 1) {
      gesture.current = {
        point: location,
        moved: false,
      };
    } else {
      if (gesture.current) gesture.current.moved = true;
      lastTap.current = null;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  }
  function move(event: PointerEvent<HTMLDialogElement>) {
    const before = points.current.get(event.pointerId);
    if (!before) return;
    const previous = [...points.current.values()];
    const location = point(event);
    points.current.set(event.pointerId, location);
    if (gesture.current && distance(gesture.current.point, location) > 6)
      gesture.current.moved = true;
    if (status !== 'ready') return;
    const after = [...points.current.values()];
    if (after.length === 2) {
      const oldCenter = midpoint(previous[0]!, previous[1]!);
      const center = midpoint(after[0]!, after[1]!);
      const oldDistance = distance(previous[0]!, previous[1]!);
      if (oldDistance < 1) return;
      const scale = Math.max(
        1,
        Math.min(6, (current.current.scale * distance(after[0]!, after[1]!)) / oldDistance),
      );
      const ratio = scale / current.current.scale;
      apply({
        scale,
        x: center.x - (oldCenter.x - current.current.x) * ratio,
        y: center.y - (oldCenter.y - current.current.y) * ratio,
      });
    } else if (after.length === 1 && current.current.scale > 1) {
      apply({
        ...current.current,
        x: current.current.x + location.x - before.x,
        y: current.current.y + location.y - before.y,
      });
    }
  }
  function up(event: PointerEvent<HTMLDialogElement>) {
    if (!points.current.delete(event.pointerId)) return;
    if (points.current.size) return;
    const finished = gesture.current;
    gesture.current = null;
    if (!finished || finished.moved) {
      lastTap.current = null;
      return;
    }
    const location = point(event);
    const now = performance.now();
    if (
      status === 'ready' &&
      lastTap.current &&
      now - lastTap.current.time < 320 &&
      distance(lastTap.current.point, location) < 24
    ) {
      zoom(current.current.scale > 1 ? 1 : 2.5, location);
      lastTap.current = null;
    } else {
      lastTap.current = { point: location, time: now };
      // Leave a short window for a second tap before dismissing the preview.
      pendingClose.current = setTimeout(dismiss, 320);
    }
  }
  function cancel(event: PointerEvent<HTMLDialogElement>) {
    if (!points.current.delete(event.pointerId)) return;
    gesture.current = null;
    lastTap.current = null;
  }

  return (
    <dialog
      ref={dialog}
      className="reader-image-dialog"
      aria-label="查看图片"
      aria-description="单击退出，双击或双指缩放，也可使用滚轮。按 Esc 退出，加减号缩放，0 恢复大小。"
      style={{ width: viewport.width, height: viewport.height, left: viewport.x, top: viewport.y }}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          dismiss();
          return;
        }
        if (status !== 'ready') return;
        if (event.key === '+' || event.key === '=') {
          event.preventDefault();
          zoom(current.current.scale * 1.5);
        }
        if (event.key === '-') {
          event.preventDefault();
          zoom(current.current.scale / 1.5);
        }
        if (event.key === '0') {
          event.preventDefault();
          apply(initial);
        }
      }}
      onClick={(event) => {
        // Screen reader activation can produce a click without pointer events.
        if (event.detail === 0) dismiss();
      }}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
    >
      <div ref={surface} className="reader-image-surface" data-zoom={view.scale}>
        {status === 'loading' && (
          <p className="sr-only" role="status">
            正在加载图片…
          </p>
        )}
        {status === 'error' && (
          <p className="sr-only" role="alert">
            图片暂时无法显示，单击退出后重试。
          </p>
        )}
        <img
          src={image.src}
          alt={image.alt || '书中图片'}
          draggable={false}
          style={{
            width: imageWidth,
            height: imageHeight,
            visibility: status === 'ready' ? 'visible' : 'hidden',
            transform: `translate(${view.x}px,${view.y}px) scale(${view.scale})`,
          }}
          onLoad={(event) => {
            setSize({
              width: Math.max(1, event.currentTarget.naturalWidth || width),
              height: Math.max(1, event.currentTarget.naturalHeight || height),
            });
            setStatus('ready');
          }}
          onError={() => setStatus('error')}
        />
      </div>
    </dialog>
  );
}
