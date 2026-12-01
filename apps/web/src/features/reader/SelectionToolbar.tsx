import { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  BookOpen,
  Highlighter,
  NotebookPen,
  Share2,
  Underline,
  Waves,
  Eraser,
  X,
} from 'lucide-react';
import type { AnnotationKind } from '@cubereader/shared';
import type { ReaderSelection } from '../../reader/engine/types';
import { annotationColors } from '../notebook/AnnotationStylePicker';
import { useReadingViewport } from './useReadingViewport';

export function SelectionToolbar({
  selection,
  busy,
  kind,
  color,
  copy,
  lookup,
  annotate,
  changeColor,
  writeNote,
  share,
  remove,
  close,
}: {
  selection: Pick<ReaderSelection, 'viewportRect'>;
  busy: boolean;
  kind?: AnnotationKind;
  color: string;
  copy: () => Promise<void>;
  lookup: () => void;
  annotate: (kind: AnnotationKind) => void;
  changeColor: (color: string) => void;
  writeNote: () => void;
  share: () => void;
  remove?: () => void;
  close: () => void;
}) {
  const viewport = useReadingViewport();
  const root = useRef<HTMLDivElement>(null);
  const actionRow = useRef<HTMLDivElement>(null);
  const [lastActions, setLastActions] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if ((event.target as Element).closest('[data-preserve-reader-selection]')) return;
      if (!busy && !root.current?.contains(event.target as Node)) close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault();
        close();
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [busy, close]);
  const width = Math.min(remove ? 416 : 360, viewport.width - 24);
  const rect = selection.viewportRect;
  const height = 116;
  const above = rect.y >= height + 12;
  const left = Math.max(
    12,
    Math.min(viewport.width - width - 12, rect.x + rect.width / 2 - width / 2),
  );
  const top = Math.max(
    12,
    Math.min(
      viewport.height - height - 12,
      above ? rect.y - height - 10 : rect.y + rect.height + 10,
    ),
  );
  const actions = [
    {
      name: copied ? '已复制' : '复制',
      label: '复制选文',
      Icon: copied ? Check : Copy,
      action: () =>
        void copy().then(
          () => setCopied(true),
          () => {},
        ),
    },
    { name: '字典', label: '查询字典', Icon: BookOpen, action: lookup },
    {
      name: '马克笔',
      label: '高亮',
      Icon: Highlighter,
      value: 'highlight',
      action: () => annotate('highlight'),
    },
    { name: '波浪线', label: '波浪线', Icon: Waves, value: 'wavy', action: () => annotate('wavy') },
    {
      name: '直线',
      label: '直线',
      Icon: Underline,
      value: 'underline',
      action: () => annotate('underline'),
    },
    { name: '写想法', label: '写想法', Icon: NotebookPen, action: writeNote },
    { name: '分享书摘', label: '分享书摘', Icon: Share2, action: share },
    ...(remove
      ? [
          {
            name: '删除划线',
            label: '删除划线',
            Icon: Eraser,
            action: () => {
              setLastActions(false);
              setConfirmDelete(true);
            },
          },
        ]
      : []),
  ];
  const compact = actions.length * 46 > width - 8;
  const visibleActions = Math.max(1, Math.floor((width - 8 - 44) / 46));
  const compactOrder = [
    '复制选文',
    '查询字典',
    '高亮',
    '写想法',
    '分享书摘',
    '删除划线',
    '波浪线',
    '直线',
  ];
  const displayedActions = compact
    ? [...actions].sort((a, b) => compactOrder.indexOf(a.label) - compactOrder.indexOf(b.label))
    : actions;
  return (
    <div
      ref={root}
      className="selection-popover"
      data-placement={above ? 'above' : 'below'}
      style={{ left: left + viewport.x, top: top + viewport.y, width }}
      onPointerDown={(event) => {
        if (event.pointerType === 'mouse') event.preventDefault();
      }}
    >
      {confirmDelete ? (
        <div className="selection-delete" role="alertdialog" aria-label="删除笔记">
          <p>删除这条划线及想法？</p>
          <div>
            <button disabled={busy} onClick={() => setConfirmDelete(false)}>
              取消
            </button>
            <button disabled={busy} onClick={remove} aria-label="确认删除笔记">
              确认删除
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="selection-colors" role="group" aria-label="划线颜色">
            {annotationColors.map((entry) => (
              <button
                key={entry.value}
                disabled={busy}
                aria-label={entry.label}
                aria-pressed={color.toLowerCase() === entry.value}
                onClick={() => changeColor(entry.value)}
              >
                <span style={{ backgroundColor: entry.value }}>
                  {color.toLowerCase() === entry.value && <Check size={14} strokeWidth={3} />}
                </span>
              </button>
            ))}
          </div>
          <div
            role="toolbar"
            aria-label={remove ? '笔记操作' : '选文操作'}
            className="selection-toolbar"
          >
            <div
              ref={actionRow}
              className="selection-toolbar-actions"
              onScroll={(event) => setLastActions(event.currentTarget.scrollLeft > 1)}
            >
              {displayedActions.map(({ name, label, Icon, action, ...item }) => (
                <button
                  type="button"
                  key={label}
                  aria-label={label}
                  disabled={busy}
                  style={compact ? { flex: `0 0 ${100 / visibleActions}%` } : undefined}
                  aria-pressed={'value' in item ? kind === item.value : undefined}
                  onClick={action}
                >
                  <Icon size={19} strokeWidth={1.6} />
                  <span>{name}</span>
                </button>
              ))}
            </div>
            {compact && (
              <button
                type="button"
                className="selection-more"
                aria-label={lastActions ? '前面的笔记操作' : '更多笔记操作'}
                disabled={busy}
                onClick={() => {
                  const row = actionRow.current;
                  row?.scrollTo({ left: row.scrollLeft > 1 ? 0 : row.scrollWidth });
                }}
              >
                {lastActions ? <ChevronLeft size={19} /> : <ChevronRight size={19} />}
              </button>
            )}
          </div>
        </>
      )}
      <button
        className="selection-close sr-only focus:not-sr-only"
        aria-label="收起选文工具栏"
        onClick={close}
        disabled={busy}
      >
        <X size={16} />
      </button>
    </div>
  );
}
