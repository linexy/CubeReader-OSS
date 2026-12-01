import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { ReaderEventMap } from '../../reader/engine/types';
import { useReadingViewport } from './useReadingViewport';

export function FootnotePopover({
  note,
  close,
}: {
  note: ReaderEventMap['footnoteActivated'];
  close: () => void;
}) {
  const viewport = useReadingViewport();
  const root = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  const rect = note.viewportRect;
  const width = Math.min(420, viewport.width - 24);
  const aboveSpace = rect.y - 24;
  const belowSpace = viewport.height - rect.y - rect.height - 24;
  const above = aboveSpace >= (height || 160) || aboveSpace >= belowSpace;
  const maxHeight = Math.max(44, Math.min(360, above ? aboveSpace : belowSpace));
  const left = Math.max(
    12,
    Math.min(viewport.width - width - 12, rect.x + rect.width / 2 - width / 2),
  );
  const top = Math.max(
    12,
    Math.min(
      viewport.height - height - 12,
      above ? rect.y - height - 12 : rect.y + rect.height + 12,
    ),
  );
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const previous = document.activeElement;
    content.current?.focus({ preventScroll: true });
    const measure = () => setHeight(element.getBoundingClientRect().height);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus({ preventScroll: true });
    };
  }, []);
  return (
    <div
      className="reader-footnote-layer"
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Escape') {
          event.preventDefault();
          close();
        }
        if (event.key === 'Tab') {
          event.preventDefault();
          content.current?.focus();
        }
        const scroll = content.current;
        if (
          scroll &&
          ['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End'].includes(event.key)
        ) {
          event.preventDefault();
          if (event.key === 'Home') scroll.scrollTop = 0;
          else if (event.key === 'End') scroll.scrollTop = scroll.scrollHeight;
          else
            scroll.scrollTop +=
              (event.key.endsWith('Down') ? 1 : -1) *
              (event.key.startsWith('Page') ? scroll.clientHeight * 0.8 : 40);
        }
      }}
    >
      <button
        className="reader-footnote-backdrop"
        aria-label="关闭注释"
        tabIndex={-1}
        onClick={close}
      />
      <div
        ref={root}
        className="reader-footnote"
        role="dialog"
        aria-modal="true"
        aria-label="书籍注释"
        tabIndex={-1}
        data-placement={above ? 'above' : 'below'}
        style={
          {
            left: left + viewport.x,
            top: top + viewport.y,
            width,
            '--footnote-pointer': `${Math.max(22, Math.min(width - 22, rect.x + rect.width / 2 - left))}px`,
          } as CSSProperties
        }
      >
        <div ref={content} tabIndex={0} className="reader-footnote-text" style={{ maxHeight }}>
          {note.text}
        </div>
      </div>
    </div>
  );
}
