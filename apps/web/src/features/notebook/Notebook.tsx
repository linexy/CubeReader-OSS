import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowUpRight, Copy, Download, Pencil, RefreshCw, Search } from 'lucide-react';
import { database } from '../../app/services';
import { Button, errorMessage, Notice } from '../../components/ui';
import { NotebookRepository, type NotebookEntry } from '../../db/repositories/NotebookRepository';
import { AnnotationEditor, type AnnotationEditorTarget } from './AnnotationEditor';
import { annotationKinds } from './AnnotationStylePicker';
import { downloadNotebook, exportNotebook, draftText } from './export';
import type { LocalRecovery } from '../../db/schema';

const repository = new NotebookRepository(database);
export function Notebook({
  bookId,
  initialEditor,
  onProtectionChange,
  onNavigate,
  onRetry,
  onCommitted,
}: {
  bookId?: string;
  initialEditor?: AnnotationEditorTarget;
  onProtectionChange: (value: boolean) => void;
  onNavigate?: (id: string) => Promise<unknown>;
  onRetry?: (id: string) => Promise<unknown>;
  onCommitted?: () => void;
}) {
  const result = useLiveQuery(
    () =>
      repository
        .view(bookId)
        .then((view) => ({ view, error: null }))
        .catch((error: unknown) => ({ view: null, error: errorMessage(error) })),
    [bookId],
  );
  const [editor, setEditor] = useState<AnnotationEditorTarget | null>(initialEditor ?? null);
  const [params] = useSearchParams();
  const [tab, setTab] = useState<'notes' | 'drafts'>(
    params.get('tab') === 'drafts' ? 'drafts' : 'notes',
  );
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [message, setMessage] = useState<string | null>(null),
    [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  async function act(action: () => Promise<unknown>) {
    setError(null);
    setPending(true);
    try {
      await action();
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setPending(false);
    }
  }
  if (editor)
    return (
      <AnnotationEditor
        key={editor.draftId ?? editor.value.id}
        target={editor}
        onProtectionChange={onProtectionChange}
        onClose={() => setEditor(null)}
        onSaved={(result) => {
          setEditor(null);
          setMessage(result.value.deletedAt === null ? null : '笔记已删除。');
          setTab('notes');
          onCommitted?.();
        }}
      />
    );
  if (!result)
    return (
      <p role="status" className="py-6 text-sm text-muted">
        正在读取此设备的笔记…
      </p>
    );
  if (!result.view)
    return <Notice tone="error">无法读取笔记：{result.error}。可以到“我的”导出设备记录。</Notice>;
  const view = result.view;
  const notes = view.entries.filter((entry) => entry.value.deletedAt === null);
  const needle = query.trim().toLocaleLowerCase();
  const match = (text: string) => text.toLocaleLowerCase().includes(needle);
  const filtered = notes.filter((entry) =>
    match([entry.book?.title, entry.value.quoteExact, entry.value.note].join('\n')),
  );
  const drafts = view.drafts.filter((item) => match(draftText(item.draft)));
  const count = tab === 'notes' ? filtered.length : drafts.length;
  const pageCount = Math.max(1, Math.ceil(count / 40)),
    currentPage = Math.min(page, pageCount);
  const visibleNotes = filtered.slice((currentPage - 1) * 40, currentPage * 40);
  const visibleDrafts = drafts.slice((currentPage - 1) * 40, currentPage * 40);
  function edit(entry: NotebookEntry) {
    if (!view.meta?.syncEpoch || !entry.book) return;
    setEditor({
      value: entry.value,
      isNew: false,
      source: { syncEpoch: view.meta.syncEpoch, bookSha256: entry.book.sha256 },
    });
  }
  function resume(item: LocalRecovery) {
    if (item.draft.entityType !== 'annotation') return;
    const current =
      view.entries.find((entry) => entry.value.id === item.entityId)?.value ?? item.draft.value;
    setEditor({
      value: current,
      initial:
        item.draft.operation === 'patch' ? { ...current, ...item.draft.patch } : item.draft.value,
      isNew: item.draft.operation === 'create',
      draftId: item.id,
      source: { syncEpoch: item.sourceEpoch, bookSha256: item.bookSha256 },
    });
  }
  const groups = new Map<string, { title: string; chapter: string; entries: NotebookEntry[] }>();
  for (const entry of visibleNotes) {
    const key = `${entry.value.bookId}:${entry.value.chapterHref ?? ''}`;
    if (!groups.has(key))
      groups.set(key, {
        title: entry.book?.title ?? '已移除的书籍',
        chapter: entry.anchor?.chapterLabel ?? '章节笔记',
        entries: [],
      });
    groups.get(key)!.entries.push(entry);
  }
  return (
    <div>
      <p className="mb-4 text-xs leading-6 text-muted">
        笔记先保存到此设备，联网后自动同步。未提交的草稿只保存在此设备。
      </p>
      <div className="flex border-b border-line text-sm">
        {(
          [
            { value: 'notes', label: '笔记', count: notes.length },
            { value: 'drafts', label: '草稿', count: view.drafts.length },
          ] as const
        ).map((item) => (
          <button
            key={item.value}
            className={`min-h-11 border-b-2 px-3 ${tab === item.value ? 'border-accent font-medium text-accent' : 'border-transparent text-muted'}`}
            aria-pressed={tab === item.value}
            onClick={() => {
              setTab(item.value);
              setPage(1);
            }}
          >
            {item.label} <span className="ml-1 tabular-nums">{item.count}</span>
          </button>
        ))}
      </div>
      <label className="relative mt-4 block">
        <Search size={16} className="pointer-events-none absolute left-3 top-3.5 text-muted" />
        <input
          className="input w-full pl-9"
          aria-label="搜索笔记"
          placeholder="搜索摘录与想法"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setPage(1);
          }}
        />
      </label>
      {message && (
        <p role="status" className="mt-4 text-sm text-accent">
          {message}
        </p>
      )}
      {error && (
        <div className="mt-4">
          <Notice tone="error">{error}</Notice>
        </div>
      )}
      {count === 0 && (
        <div className="py-9">
          <h3 className="font-medium">
            {needle ? '没有找到相关内容' : tab === 'notes' ? '还没有笔记' : '没有未提交的草稿'}
          </h3>
          <p className="mt-2 text-sm leading-7 text-muted">
            {needle
              ? '试试摘录或想法中的其他词。'
              : tab === 'notes'
                ? '阅读时选中文字，即可划线或记下想法。'
                : '输入中的想法会自动保存为草稿，可在这里继续编辑。'}
          </p>
        </div>
      )}
      {tab === 'notes' ? (
        [...groups].map(([key, group]) => (
          <section key={key} className="mt-6" aria-label={group.chapter}>
            {!bookId && <h2 className="mb-2 break-words text-lg font-semibold">{group.title}</h2>}
            <h3 className="text-xs font-medium text-muted">{group.chapter}</h3>
            {group.entries.map((entry) => {
              const value = entry.value,
                anchor = entry.anchor?.result;
              const kind =
                annotationKinds.find((kind) => kind.value === value.kind) ?? annotationKinds[0];
              const canOpen = entry.book?.deletedAt === null;
              const quote = (
                <span className="whitespace-pre-wrap break-words">{value.quoteExact}</span>
              );
              return (
                <article
                  key={value.id}
                  data-testid="notebook-entry"
                  className="border-b border-line py-5"
                >
                  <div className="mb-3 flex items-center justify-between gap-3 text-xs text-muted">
                    <span className="inline-flex items-center gap-2">
                      <span
                        className="size-2.5 rounded-full"
                        style={{
                          backgroundColor: /^#[0-9a-f]{6}$/i.test(value.color)
                            ? value.color
                            : undefined,
                        }}
                      />
                      {kind.label}
                    </span>
                    <time dateTime={new Date(value.createdAt).toISOString()}>
                      {new Date(value.createdAt).toLocaleDateString('zh-CN')}
                    </time>
                  </div>
                  {onNavigate && canOpen ? (
                    <button
                      className="min-h-11 w-full text-pretty text-left text-sm leading-7"
                      aria-label={`前往原文：${value.quoteExact}`}
                      disabled={pending}
                      onClick={() => void act(() => onNavigate(value.id))}
                    >
                      {quote}
                    </button>
                  ) : canOpen ? (
                    <Link
                      className="block min-h-11 text-pretty text-sm leading-7"
                      to={`/read/${value.bookId}?annotation=${value.id}`}
                      aria-label={`前往原文：${value.quoteExact}`}
                    >
                      {quote}
                    </Link>
                  ) : (
                    <p className="text-sm leading-7">{quote}</p>
                  )}
                  {value.note && (
                    <p className="mt-3 whitespace-pre-wrap break-words rounded-lg bg-shelf p-3 text-sm leading-7">
                      {value.note}
                    </p>
                  )}
                  {entry.syncIssue && (
                    <p role="status" className="mt-3 text-xs leading-6 text-muted">
                      {entry.syncIssue}
                    </p>
                  )}
                  {(!canOpen || anchor?.status === 'orphaned' || anchor?.status === 'error') && (
                    <p role="status" className="mt-3 text-xs leading-6 text-muted">
                      {!canOpen
                        ? '书籍已移除，摘录和想法仍保留。'
                        : anchor?.status === 'orphaned'
                          ? '原文位置已无法定位'
                          : '原文暂时无法读取，可以重试定位。'}
                    </p>
                  )}
                  <div className="mt-2 flex flex-wrap items-center gap-x-4 text-xs text-accent">
                    <button
                      className="inline-flex min-h-11 items-center gap-1.5"
                      onClick={() => edit(entry)}
                      disabled={!entry.book || !view.meta?.syncEpoch}
                    >
                      <Pencil size={14} />
                      编辑
                    </button>
                    <button
                      className="inline-flex min-h-11 items-center gap-1.5"
                      onClick={() =>
                        void act(async () => {
                          await navigator.clipboard.writeText(
                            [value.quoteExact, value.note].filter(Boolean).join('\n\n'),
                          );
                          setMessage('已复制摘录与想法。');
                        })
                      }
                    >
                      <Copy size={14} />
                      复制
                    </button>
                    {onRetry &&
                      canOpen &&
                      (anchor?.status === 'error' || anchor?.status === 'orphaned') && (
                        <button
                          className="inline-flex min-h-11 items-center gap-1.5"
                          disabled={pending}
                          onClick={() => void act(() => onRetry(value.id))}
                        >
                          <RefreshCw size={14} />
                          重试定位
                        </button>
                      )}
                    {!onNavigate && canOpen && (
                      <Link
                        className="inline-flex min-h-11 items-center gap-1.5"
                        to={`/read/${value.bookId}?annotation=${value.id}`}
                      >
                        原文
                        <ArrowUpRight size={14} />
                      </Link>
                    )}
                  </div>
                </article>
              );
            })}
          </section>
        ))
      ) : (
        <div>
          {visibleDrafts.map((item) => (
            <article key={item.id} className="border-b border-line py-5" data-testid="draft-entry">
              <h3 className="text-sm font-medium">
                {view.books.find((book) => book.id === item.bookId)?.title ?? '笔记草稿'}
              </h3>
              <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-7">
                {draftText(item.draft)}
              </p>
              <div className="mt-2 flex flex-wrap gap-4 text-xs text-accent">
                <button className="min-h-11" disabled={pending} onClick={() => resume(item)}>
                  继续编辑草稿
                </button>
                <button
                  className="min-h-11"
                  disabled={pending}
                  onClick={() =>
                    void act(async () => {
                      await navigator.clipboard.writeText(draftText(item.draft));
                      setMessage('已复制草稿内容。');
                    })
                  }
                >
                  复制内容
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
      {pageCount > 1 && (
        <nav className="mt-5 flex items-center justify-between gap-3 text-xs" aria-label="笔记分页">
          <Button
            variant="secondary"
            disabled={currentPage === 1}
            onClick={() => setPage(currentPage - 1)}
          >
            上一页
          </Button>
          <span className="tabular-nums">
            {currentPage} / {pageCount}
          </span>
          <Button
            variant="secondary"
            disabled={currentPage >= pageCount}
            onClick={() => setPage(currentPage + 1)}
          >
            下一页
          </Button>
        </nav>
      )}
      <div className="mt-6 flex flex-wrap gap-2">
        {(['markdown', 'json'] as const).map((format) => (
          <Button
            key={format}
            variant="secondary"
            disabled={pending}
            onClick={() =>
              void act(async () =>
                downloadNotebook(
                  exportNotebook(await repository.view(bookId), format, bookId),
                  format,
                ),
              )
            }
          >
            <Download size={14} />
            {format === 'json' ? '导出 JSON' : '导出 Markdown'}
          </Button>
        ))}
      </div>
      <p className="mt-2 text-xs leading-6 text-muted">导出包含当前范围的笔记与未提交草稿。</p>
    </div>
  );
}
