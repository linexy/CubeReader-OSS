import { restoreAppChrome, setChromeColor } from '../../pwa/chrome';
import { bundledFontFor } from '../../reader/fonts/catalog';
import {
  Component,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Link, useBlocker, useParams, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  BookOpen,
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Feather,
  Headphones,
  List,
  MessageSquare,
  NotebookPen,
  Search,
  Sparkles,
  Sun,
  Moon,
  Type,
  UserRound,
  X,
} from 'lucide-react';
import type {
  AnnotationKind,
  AnnotationPatch,
  AnnotationValue,
  ReaderPreferences,
} from '@cubereader/shared';
import { database } from '../../app/services';
import { Button, errorMessage, Notice } from '../../components/ui';
import { ReaderController } from '../../reader/ReaderController';
import { FoliateReaderEngine } from '../../reader/engine/FoliateReaderEngine';
import type {
  ReaderLocator,
  ReaderPageProgress,
  ReaderTocItem,
  ReaderTypographyState,
  ReaderSelection,
  ReaderEventMap,
} from '../../reader/engine/types';
import { restorePreferences } from '../../reader/preferences';
import { ReaderSettings } from './ReaderSettings';
import { verifyOfflineResources } from '../../pwa/register';
import { isAppUpdatePreparing, setPendingWork } from '../../pwa/pendingWork';
import { useUiStore } from '../../stores/uiStore';
import { LocalAnnotationService } from '../../local/LocalAnnotationService';
import { LocalReadingService } from '../../local/LocalReadingService';
import { useReadingTime } from '../settings/useReadingTime';
import { ReaderNotebook } from './ReaderNotebook';
import { AnnotationEditor, type AnnotationEditorTarget } from '../notebook/AnnotationEditor';
import { DEFAULT_ANNOTATION_COLOR } from '../notebook/AnnotationStylePicker';
import { SelectionToolbar } from './SelectionToolbar';
import { ReadingSyncStatus } from './ReadingSyncStatus';
import { FootnotePopover } from './FootnotePopover';
import { ReaderSearch } from './ReaderSearch';
import { ReaderAppearance } from './ReaderAppearance';
import { ReaderShareDialog } from './ReaderShareDialog';
import { ReaderImageDialog } from './ReaderImageDialog';
import { ReaderDictionary } from './ReaderDictionary';
import { ReaderCompletion } from './ReaderCompletion';
import { ReaderAudioPlayer } from './ReaderAudioPlayer';
import type { TtsController } from '../../reader/tts/TtsController';
import type { ShareExcerpt } from './shareCard';
import { useScreenWakeLock } from './useScreenWakeLock';

function Toc({
  items,
  activeId,
  go,
}: {
  items: ReaderTocItem[];
  activeId: string | undefined;
  go: (href: string) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    root.current?.querySelector('[aria-current="location"]')?.scrollIntoView({
      block: 'center',
      behavior: 'instant',
    });
  }, [activeId]);
  const renderItems = (entries: ReaderTocItem[]): ReactNode => (
    <ul>
      {entries.map((item) => (
        <li key={item.id}>
          <button
            className="reader-toc-item min-h-11 w-full py-2 text-left text-sm hover:text-accent"
            aria-current={item.id === activeId ? 'location' : undefined}
            onClick={() => go(item.href)}
          >
            <span className="reader-toc-label">{item.label}</span>
            {item.id === activeId && (
              <span className="reader-toc-status" aria-hidden="true">
                正在读
              </span>
            )}
          </button>
          {item.children.length > 0 && <div className="pl-4">{renderItems(item.children)}</div>}
        </li>
      ))}
    </ul>
  );
  return <div ref={root}>{renderItems(items)}</div>;
}
function currentTocItem(
  items: ReaderTocItem[],
  href: string | null | undefined,
): ReaderTocItem | undefined {
  if (!href) return;
  const flattened: ReaderTocItem[] = [];
  const visit = (entries: ReaderTocItem[]) => {
    for (const item of entries) {
      flattened.push(item);
      visit(item.children);
    }
  };
  visit(items);
  return (
    flattened.find((item) => item.href === href) ??
    flattened.find((item) => item.href.split('#')[0] === href.split('#')[0])
  );
}
function chapterLabel(items: ReaderTocItem[], href: string | null | undefined): string | undefined {
  return currentTocItem(items, href)?.label;
}
export function ReaderPage() {
  const { id = '' } = useParams();
  return (
    <ReaderErrorBoundary key={id}>
      <ReaderScreen bookId={id} />
    </ReaderErrorBoundary>
  );
}
class ReaderErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (this.state.failed)
      return (
        <section className="mx-auto max-w-lg px-6 py-20">
          <h1 className="text-2xl font-semibold">无法打开这本书</h1>
          <p className="my-5 text-muted">阅读页面遇到错误，已保存的阅读记录仍保留。</p>
          <Button onClick={() => this.setState({ failed: false })}>重试打开</Button>
          <Link className="ml-5 text-accent" to="/">
            返回书架
          </Link>
        </section>
      );
    return this.props.children;
  }
}
function ReaderScreen({ bookId }: { bookId: string }) {
  useScreenWakeLock();
  const updatePreparing = useUiStore((state) => state.updatePreparing);
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedAnnotation = useRef(searchParams.get('annotation'));
  const book = useLiveQuery(() => database.books.get(bookId), [bookId]);
  const storedPreferences = useLiveQuery(() => database.preferences.get('reader'), []);
  const preferences = restorePreferences(storedPreferences?.value);
  const [typography, setTypography] = useState<ReaderTypographyState | null>(null);
  const host = useRef<HTMLDivElement>(null),
    controller = useRef<ReaderController | null>(null);
  const [attempt, setAttempt] = useState(0),
    [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null),
    [fallback, setFallback] = useState(false);
  const [toc, setToc] = useState<ReaderTocItem[]>([]),
    [locator, setLocator] = useState<ReaderLocator | null>(null);
  const [pageProgress, setPageProgress] = useState<ReaderPageProgress | null>(null);
  const [tocHref, setTocHref] = useState<string | null>(null);
  const [atEnd, setAtEnd] = useState(false);
  const [completion, setCompletion] = useState(false);
  const focusAfterCompletion = useRef(false);
  useEffect(() => {
    if (!completion && focusAfterCompletion.current) {
      focusAfterCompletion.current = false;
      host.current?.focus({ preventScroll: true });
    }
  }, [completion]);
  const [finishing, setFinishing] = useState(false);
  const reportedLocator = useRef<ReaderLocator | null>(null);
  const [panel, setPanel] = useState<'toc' | 'search' | 'settings' | 'notebook' | 'theme' | null>(
    null,
  );
  const [searchPreview, setSearchPreview] = useState(false);
  const [listening, setListening] = useState<TtsController | null>(null);
  const [audioOpen, setAudioOpen] = useState(false);
  const [shareRequest, setShareRequest] = useState<ShareExcerpt | null>(null);
  const [dictionaryRequest, setDictionaryRequest] = useState<{
    query: string;
    anchor: ReaderSelection['viewportRect'];
  } | null>(null);
  const [imageRequest, setImageRequest] = useState<
    ReaderEventMap['imageActivated']['image'] | null
  >(null);
  const [mobileControls, setMobileControls] = useState(false);
  const controlsToggle = useRef<HTMLButtonElement>(null);
  const firstReaderTool = useRef<HTMLButtonElement>(null);
  const dismissedSelection = useRef(false);
  const panelTrigger = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (mobileControls && document.activeElement === controlsToggle.current)
      firstReaderTool.current?.focus({ preventScroll: true });
  }, [mobileControls]);
  const [save, setSave] = useState<'saving' | 'saved' | 'failed' | null>(null);
  const [footnote, setFootnote] = useState<ReaderEventMap['footnoteActivated'] | null>(null);
  const [external, setExternal] = useState<string | null>(null),
    [selection, setSelection] = useState<ReaderSelection | null>(null);
  const [noteRequest, setNoteRequest] = useState<{
    key: string;
    target: AnnotationEditorTarget;
    anchor?: ReaderSelection['viewportRect'];
  } | null>(null);
  const [activeAnnotation, setActiveAnnotation] = useState<{
    target: AnnotationEditorTarget;
    viewportRect: ReaderSelection['viewportRect'];
  } | null>(null);
  const markReadingActivity = useReadingTime(
    bookId,
    ready &&
      !completion &&
      !panel &&
      !searchPreview &&
      !audioOpen &&
      !error &&
      !shareRequest &&
      !dictionaryRequest &&
      !imageRequest &&
      !footnote &&
      !external &&
      !noteRequest &&
      !updatePreparing,
  );
  const activationVersion = useRef(0);
  const [annotationColor, setAnnotationColor] = useState<string>(DEFAULT_ANNOTATION_COLOR);
  const [protectedNote, setProtectedNote] = useState(false);
  const protectedNoteRef = useRef(false);
  const protectNote = useCallback((value: boolean) => {
    protectedNoteRef.current = value;
    setProtectedNote(value);
  }, []);
  const [annotating, setAnnotating] = useState(false);
  const annotationInProgress = useRef(false);
  const blocker = useBlocker(
    save === 'saving' || save === 'failed' || protectedNote || annotating || finishing,
  );
  const dismissOverlays = useEffectEvent(() => {
    dismissedSelection.current = Boolean(selection || activeAnnotation || dictionaryRequest);
    setSelection(null);
    setActiveAnnotation(null);
    setFootnote(null);
    setDictionaryRequest(null);
    activationVersion.current++;
  });
  const contentTapped = useEffectEvent(({ fractionX }: ReaderEventMap['contentTapped']) => {
    if (
      isAppUpdatePreparing() ||
      !window.matchMedia('(max-width: 767px)').matches ||
      dismissedSelection.current ||
      panel ||
      noteRequest ||
      shareRequest ||
      dictionaryRequest ||
      imageRequest ||
      audioOpen ||
      protectedNote ||
      annotating
    )
      return;
    if (mobileControls) {
      setMobileControls(false);
      return;
    }
    if (fractionX < 0.3) previousPage();
    else if (fractionX > 0.7) nextPage();
    else if (!searchPreview) setMobileControls(true);
  });
  useEffect(() => {
    let alive = true;
    setListening(null);
    setAudioOpen(false);
    const reader = new ReaderController(database, () => new FoliateReaderEngine(), {
      ready: (event) => {
        if (alive) {
          setReady(true);
          setToc(event.toc);
          reportedLocator.current = event.locator;
          setLocator(event.locator);
          setTocHref(event.tocHref ?? null);
          setPageProgress(event.pageProgress);
          setAtEnd(Boolean(event.atEnd));
          setCompletion(Boolean(event.completionRestored) && !requestedAnnotation.current);
          setFallback(event.initialLocationStatus === 'fallback');
        }
      },
      relocated: (event) => {
        if (alive) {
          if (event.cause.source === 'user') markReadingActivity();
          const value = event.locator;
          const moved = reportedLocator.current?.cfi !== value.cfi;
          reportedLocator.current = value;
          setLocator(value);
          setTocHref(event.tocHref ?? null);
          setPageProgress(event.pageProgress);
          setAtEnd(Boolean(event.atEnd));
          // Touch snapping can report the same page after a highlight was tapped.
          if (moved) {
            if (event.cause.source === 'user') setCompletion(false);
            setFootnote(null);
            setActiveAnnotation(null);
            setDictionaryRequest(null);
            activationVersion.current++;
          }
        }
      },
      saved: (value) => {
        if (alive) {
          setSave(value);
          if (value === 'saved') setError(null);
        }
      },
      selection: (event) => {
        if (alive) {
          setSelection(event.selection);
          if (event.selection) {
            markReadingActivity();
            setDictionaryRequest(null);
            setMobileControls(false);
            setActiveAnnotation(null);
            activationVersion.current++;
          }
        }
      },
      dismissOverlays: () => {
        if (alive) dismissOverlays();
      },
      contentTapped: (event) => {
        if (alive) {
          markReadingActivity();
          contentTapped(event);
        }
      },
      image: (event) => {
        if (!alive || protectedNoteRef.current) return;
        dismissOverlays();
        setPanel(null);
        setMobileControls(false);
        setImageRequest(event.image);
      },
      endRequested: () => {
        if (!alive) return;
        setCompletion(true);
        setDictionaryRequest(null);
        setMobileControls(false);
        setFootnote(null);
        setSelection(null);
        setActiveAnnotation(null);
        activationVersion.current++;
      },
      footnote: (event) => {
        if (!alive || protectedNoteRef.current || annotationInProgress.current) return;
        setSelection(null);
        setActiveAnnotation(null);
        activationVersion.current++;
        setPanel(null);
        setMobileControls(false);
        setFootnote(event);
        setDictionaryRequest(null);
      },
      annotationActivated: (id, viewportRect) => {
        if (isAppUpdatePreparing() || protectedNoteRef.current || annotationInProgress.current)
          return;
        markReadingActivity();
        const version = ++activationVersion.current;
        void Promise.all([
          database.annotations.get(id),
          database.books.get(bookId),
          database.syncMeta.get('main'),
        ])
          .then(([row, book, meta]) => {
            if (
              !alive ||
              isAppUpdatePreparing() ||
              version !== activationVersion.current ||
              !row?.effective ||
              row.effective.deletedAt !== null ||
              row.bookId !== bookId ||
              !book ||
              !meta?.syncEpoch
            )
              return;
            setSelection(null);
            setDictionaryRequest(null);
            setMobileControls(false);
            const target: AnnotationEditorTarget = {
              value: row.effective,
              isNew: false,
              source: { syncEpoch: meta.syncEpoch, bookSha256: book.sha256 },
            };
            if (row.effective.note?.trim()) {
              setActiveAnnotation(null);
              setNoteRequest({ key: crypto.randomUUID(), target, anchor: viewportRect });
            } else {
              setActiveAnnotation({ viewportRect, target });
            }
            setPanel(null);
          })
          .catch((error) => {
            if (alive) setError(errorMessage(error));
          });
      },
      typography: (event) => {
        if (alive) {
          setTypography(event.typography);
          if (
            event.typography.status === 'ready' &&
            bundledFontFor(event.typography.appliedFont ?? '')
          )
            void verifyOfflineResources({ verifyBytes: false });
        }
      },
      link: (href) => {
        if (alive) setExternal(href);
      },
      error: (error) => {
        if (alive) setError(errorMessage(error));
      },
    });
    controller.current = reader;
    if (host.current) void reader.openBook(bookId, host.current);
    return () => {
      alive = false;
      void reader.close();
    };
  }, [bookId, attempt, markReadingActivity]);
  useEffect(() => {
    const id = requestedAnnotation.current;
    if (!ready || !id) return;
    requestedAnnotation.current = null;
    setSearchParams({}, { replace: true });
    void controller.current?.goToAnnotation(id).catch((error) => {
      setError(errorMessage(error));
      setPanel('notebook');
    });
  }, [ready, setSearchParams]);
  useEffect(() => {
    const handler = (event: BeforeUnloadEvent) => {
      if (save === 'saving' || save === 'failed' || protectedNote || annotating || finishing)
        event.preventDefault();
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [save, protectedNote, annotating, finishing]);
  useEffect(() => {
    const colors = { light: '#f8f8fa', sepia: '#f3ecd8', dark: '#000000' } as const;
    setChromeColor(colors[preferences.theme], preferences.theme === 'dark', true);
    return restoreAppChrome;
  }, [preferences.theme]);
  const act = (operation: () => Promise<unknown> | undefined) => {
    if (isAppUpdatePreparing()) return;
    try {
      void operation()?.catch((error) => setError(errorMessage(error)));
    } catch (error) {
      setError(errorMessage(error));
    }
  };
  function previousPage() {
    if (finishing || isAppUpdatePreparing()) return;
    setDictionaryRequest(null);
    if (completion) {
      focusAfterCompletion.current = true;
      setCompletion(false);
    } else act(() => controller.current?.previous());
  }
  function nextPage() {
    setDictionaryRequest(null);
    if (!completion && !finishing) act(() => controller.current?.next());
  }
  async function showCompletion() {
    await controller.current?.goToProgress(1);
    setCompletion(true);
    setPanel(null);
    setMobileControls(false);
  }
  async function finishBook() {
    if (finishing || isAppUpdatePreparing()) return;
    const position = reportedLocator.current;
    if (!position) throw new Error('阅读位置尚未就绪，请稍后重试');
    setFinishing(true);
    const key = `reading-completion:${bookId}`;
    setPendingWork(key, true);
    try {
      await controller.current?.flush();
      await new LocalReadingService(database).markFinished(bookId, position);
    } finally {
      setPendingWork(key, false);
      setFinishing(false);
    }
  }
  function update(patch: Partial<ReaderPreferences>) {
    act(() => controller.current?.updatePreferences(patch));
  }
  function changePanel(value: typeof panel) {
    if (isAppUpdatePreparing()) return;
    if (protectedNote || annotating) {
      setError('请先保存草稿或复制文字，再切换面板。');
      return;
    }
    setActiveAnnotation(null);
    setDictionaryRequest(null);
    setFootnote(null);
    setSelection(null);
    controller.current?.clearSelection();
    const next = panel === value ? null : value;
    if (next) {
      panelTrigger.current = document.querySelector<HTMLElement>(`.reader-tool-${next}`);
      setMobileControls(true);
    } else panelTrigger.current?.focus({ preventScroll: true });
    setPanel(next);
  }
  function startListening() {
    if (!book || !ready || isAppUpdatePreparing() || protectedNote || annotating) return;
    try {
      const player = controller.current?.listening(book);
      if (!player) return;
      controller.current?.clearSelection();
      setSelection(null);
      setActiveAnnotation(null);
      setDictionaryRequest(null);
      setFootnote(null);
      setPanel(null);
      setListening(player);
      setAudioOpen(true);
      player.play();
    } catch (error) {
      setError(errorMessage(error));
    }
  }
  async function finishSearch() {
    await controller.current?.endSearchPreview();
    setSearchPreview(false);
    setPanel(null);
    setMobileControls(true);
    panelTrigger.current?.focus({ preventScroll: true });
  }
  async function annotate(kind: AnnotationKind, writeNote = false) {
    if (isAppUpdatePreparing()) return;
    const snapshot = selection;
    if (!snapshot || !book || annotationInProgress.current) return;
    annotationInProgress.current = true;
    setAnnotating(true);
    setError(null);
    const key = `annotation-create:${crypto.randomUUID()}`;
    setPendingWork(key, true);
    try {
      const meta = await database.syncMeta.get('main');
      if (!meta?.syncEpoch) throw new Error('书库尚未初始化');
      const source = { syncEpoch: meta.syncEpoch, bookSha256: book.sha256 };
      const value: AnnotationValue = {
        id: crypto.randomUUID(),
        bookId,
        kind,
        color: annotationColor,
        cfi: snapshot.cfi,
        chapterHref: snapshot.chapterHref,
        quoteExact: snapshot.exact,
        quotePrefix: snapshot.prefix,
        quoteSuffix: snapshot.suffix,
        note: null,
        createdAt: Date.now(),
        deletedAt: null,
      };
      if (writeNote) {
        setNoteRequest({
          key: crypto.randomUUID(),
          target: { value, source, isNew: true },
          anchor: snapshot.viewportRect,
        });
        setPanel(null);
      } else {
        await new LocalAnnotationService(database).create(
          {
            bookId,
            kind,
            color: value.color,
            cfi: value.cfi,
            chapterHref: value.chapterHref,
            quoteExact: value.quoteExact,
            quotePrefix: value.quotePrefix,
            quoteSuffix: value.quoteSuffix,
            note: null,
          },
          { source },
        );
      }
      controller.current?.clearSelection();
      setSelection(null);
    } catch (error) {
      setError(`笔记未保存：${errorMessage(error)}`);
    } finally {
      setPendingWork(key, false);
      annotationInProgress.current = false;
      setAnnotating(false);
    }
  }
  async function updateAnnotation(patch: AnnotationPatch, remove = false) {
    if (isAppUpdatePreparing()) return;
    const current = activeAnnotation;
    if (!current || annotationInProgress.current) return;
    annotationInProgress.current = true;
    setAnnotating(true);
    setError(null);
    const pendingKey = `annotation-update:${current.target.value.id}`;
    setPendingWork(pendingKey, true);
    try {
      const service = new LocalAnnotationService(database);
      const options = { source: current.target.source, expected: current.target.value };
      const result = remove
        ? await service.delete(current.target.value.id, options)
        : await service.patch(current.target.value.id, patch, options);
      if (remove) setActiveAnnotation(null);
      else
        setActiveAnnotation((active) =>
          active?.target.value.id === current.target.value.id
            ? { ...active, target: { ...active.target, value: result.value } }
            : active,
        );
    } catch (error) {
      setError(`笔记未保存：${errorMessage(error)}`);
    } finally {
      setPendingWork(pendingKey, false);
      annotationInProgress.current = false;
      setAnnotating(false);
    }
  }
  useEffect(() => {
    const dismiss = () => {
      activationVersion.current++;
      setActiveAnnotation(null);
      setFootnote(null);
    };
    window.addEventListener('resize', dismiss);
    return () => window.removeEventListener('resize', dismiss);
  }, []);
  const title = book?.title ?? '阅读器';
  const controlsVisible =
    mobileControls || !ready || Boolean(error || external || panel) || blocker.state === 'blocked';
  return (
    <section
      className="reader-screen"
      data-reader-theme={preferences.theme}
      data-controls-visible={controlsVisible}
      data-reader-panel={panel ?? undefined}
      data-reader-ready={ready}
      data-reader-completion={completion}
      data-search-preview={searchPreview && !panel ? 'true' : undefined}
      aria-label={`阅读《${title}》`}
      onKeyDown={(event) => {
        if (isAppUpdatePreparing()) {
          event.preventDefault();
          return;
        }
        if (
          event.key === 'Escape' &&
          !noteRequest &&
          !shareRequest &&
          !imageRequest &&
          !dictionaryRequest &&
          !audioOpen
        ) {
          if (searchPreview && (!panel || panel === 'search')) act(finishSearch);
          else if (panel) changePanel(null);
          else setMobileControls(false);
          event.preventDefault();
          return;
        }
        if (
          !ready ||
          panel ||
          noteRequest ||
          shareRequest ||
          dictionaryRequest ||
          imageRequest ||
          audioOpen ||
          footnote ||
          activeAnnotation ||
          selection ||
          annotating ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          (event.target as Element).closest('input,textarea,select')
        )
          return;
        if (event.key === 'ArrowRight' || event.key === 'PageDown') {
          event.preventDefault();
          nextPage();
        }
        if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
          event.preventDefault();
          previousPage();
        }
      }}
    >
      <button
        ref={controlsToggle}
        className="reader-controls-toggle"
        aria-label={controlsVisible ? '收起阅读工具栏' : '显示阅读工具栏'}
        aria-expanded={controlsVisible}
        onClick={() => setMobileControls((visible) => !visible)}
      >
        {controlsVisible ? '收起阅读工具栏' : '显示阅读工具栏'}
      </button>
      <header className="reader-header">
        <Link to="/" className="reader-mobile-back" aria-label="返回书架">
          <ChevronLeft size={24} strokeWidth={1.7} />
        </Link>
        <div className="reader-brand">
          <BookOpen size={21} strokeWidth={1.6} />
          <h1 title={title}>{title}</h1>
        </div>
        <nav aria-label="阅读导航" className="reader-navigation">
          <Link to="/">首页</Link>
          <Link to="/">我的书架</Link>
          <Link to="/settings" aria-label="我的">
            <UserRound size={20} />
          </Link>
        </nav>
      </header>
      <nav className="reader-rail" aria-label="阅读工具栏">
        <button
          ref={firstReaderTool}
          className="reader-tool reader-tool-toc"
          title="目录"
          aria-label="目录"
          aria-expanded={panel === 'toc'}
          disabled={!ready}
          onClick={() => changePanel('toc')}
        >
          <List size={21} />
        </button>
        <button
          className="reader-tool reader-placeholder"
          title="AI 助手，暂未开放"
          aria-label="AI 助手（暂未开放）"
          disabled
        >
          <Sparkles size={21} />
        </button>
        <button
          className="reader-tool reader-tool-notebook"
          title="笔记"
          aria-label="笔记"
          aria-expanded={panel === 'notebook'}
          disabled={!ready}
          onClick={() => changePanel('notebook')}
        >
          <Feather size={21} />
        </button>
        <button
          className="reader-tool reader-placeholder"
          title="讨论，暂未开放"
          aria-label="讨论（暂未开放）"
          disabled
        >
          <MessageSquare size={20} />
        </button>
        <button
          className="reader-tool reader-tool-write"
          title={selection ? '为选文写想法' : '选中文字后可写想法'}
          aria-label="为选文写想法"
          data-preserve-reader-selection
          disabled={!ready || !selection || annotating || protectedNote}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => void annotate('highlight', true)}
        >
          <NotebookPen size={20} />
        </button>
        <button
          className="reader-tool reader-tool-search"
          title="全文搜索"
          aria-label="全文搜索"
          aria-expanded={panel === 'search'}
          disabled={!ready}
          onClick={() => changePanel('search')}
        >
          <Search size={20} />
        </button>
        <button
          className="reader-tool reader-tool-settings"
          title="阅读设置"
          aria-label="阅读设置"
          aria-expanded={panel === 'settings'}
          disabled={!ready}
          onClick={() => changePanel('settings')}
        >
          <Type size={22} />
        </button>
        <button
          className="reader-tool reader-tool-theme"
          title="阅读主题"
          aria-label="阅读主题"
          aria-expanded={panel === 'theme'}
          aria-controls="reader-theme-panel"
          disabled={!ready}
          onClick={() => changePanel('theme')}
        >
          {preferences.theme === 'dark' ? <Sun size={22} /> : <Moon size={21} />}
        </button>
      </nav>
      {panel && (
        <button
          className="reader-sheet-backdrop"
          aria-label="收起阅读面板"
          disabled={protectedNote || annotating}
          onClick={() => changePanel(null)}
        />
      )}
      <div className="reader-paper">
        <p className="reader-page-caption" aria-hidden="true">
          {completion ? '阅读总结' : (chapterLabel(toc, tocHref ?? locator?.chapterHref) ?? title)}
        </p>
        <p
          className="reader-page-position"
          aria-label="阅读页数进度"
          data-testid="reading-page-progress"
        >
          {completion
            ? '全书完'
            : pageProgress
              ? `${pageProgress.current}/${pageProgress.total}`
              : ''}
        </p>
        {blocker.state === 'blocked' && (
          <div className="px-4 py-2">
            {protectedNote || annotating ? (
              <Notice>
                笔记或草稿尚未保存，请先重试保存或复制文字。
                <div className="mt-2">
                  <Button variant="secondary" onClick={() => blocker.reset()}>
                    继续编辑
                  </Button>
                </div>
              </Notice>
            ) : (
              <Notice>
                阅读位置尚未保存。请重试或复制位置后离开。
                <div className="mt-2 flex flex-wrap gap-3">
                  <Button
                    variant="secondary"
                    onClick={() => {
                      blocker.reset();
                      controller.current?.retrySave();
                    }}
                  >
                    继续阅读并重试
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={() =>
                      act(async () => {
                        await navigator.clipboard.writeText(
                          JSON.stringify(controller.current?.getUnsavedProgress() ?? locator),
                        );
                      })
                    }
                  >
                    复制位置
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={() => {
                      act(async () => {
                        await controller.current?.flush();
                        controller.current?.acknowledgeUnsavedProgress();
                        blocker.proceed();
                      });
                    }}
                  >
                    离开阅读页
                  </Button>
                </div>
              </Notice>
            )}
          </div>
        )}
        {error && (
          <div
            role="alert"
            className={`max-h-40 overflow-auto px-4 py-2 text-sm text-danger ${
              ready
                ? 'absolute inset-x-4 bottom-[calc(7rem+env(safe-area-inset-bottom))] z-20 rounded-xl border border-line bg-paper shadow-lg'
                : 'shrink-0'
            }`}
          >
            {ready ? '' : '无法打开这本书：'}
            {error}
            <div className="mt-2 flex flex-wrap gap-3">
              {!ready && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setError(null);
                    setReady(false);
                    setAttempt((value) => value + 1);
                  }}
                >
                  重试打开
                </Button>
              )}
              {save === 'failed' && (
                <Button variant="secondary" onClick={() => controller.current?.retrySave()}>
                  重试保存位置
                </Button>
              )}
              <Link to="/" className="inline-flex min-h-11 items-center text-accent">
                返回书架
              </Link>
              {error.includes('独立笔记本') && (
                <Link
                  to={`/notebook?book=${bookId}`}
                  className="inline-flex min-h-11 items-center text-accent"
                >
                  查看保留的副本
                </Link>
              )}
              <a
                href="/downloads"
                target="_blank"
                rel="noopener"
                className="inline-flex min-h-11 items-center text-accent"
              >
                管理下载（新页面）
              </a>
            </div>
          </div>
        )}
        {fallback && (
          <p role="status" className="px-4 py-2 text-xs text-muted">
            原位置暂时无法定位，已打开可用章节；原阅读记录仍保留。
          </p>
        )}
        {typography?.status === 'fallback' && panel !== 'settings' && (
          <p role="status" className="shrink-0 px-4 py-2 text-xs leading-5 text-muted">
            {typography.reason}
          </p>
        )}
        {external && (
          <div className="px-4 py-2 text-sm">
            <p className="break-all">书中的外部链接：{external}</p>
            <a
              className="mr-4 inline-flex min-h-11 items-center text-accent"
              href={external}
              target="_blank"
              rel="noopener noreferrer"
            >
              在新标签页打开
            </a>
            <button className="min-h-11" onClick={() => setExternal(null)}>
              取消
            </button>
          </div>
        )}
        <div className="reader-content relative flex min-h-0 flex-1">
          <div
            className="min-h-0 min-w-0 flex-1 focus:outline-none"
            ref={host}
            style={completion ? { visibility: 'hidden' } : undefined}
            inert={completion}
            aria-hidden={completion}
            tabIndex={-1}
            data-testid="reader-host"
          />
          {completion && book && (
            <ReaderCompletion
              book={book}
              saving={finishing}
              finish={finishBook}
              back={previousPage}
            />
          )}
          {ready && atEnd && !completion && !panel && !searchPreview && (
            <button
              className="reader-completion-entry"
              onClick={() => {
                setCompletion(true);
                setMobileControls(false);
              }}
            >
              读完本书 <ChevronRight size={13} />
            </button>
          )}
          <button
            className="reader-bookmark"
            aria-label="添加书签（暂未开放）"
            title="添加书签，暂未开放"
            disabled
          >
            <Bookmark size={22} strokeWidth={1.4} />
          </button>
          {ready && !listening && !completion && !panel && !searchPreview && (
            <button
              type="button"
              className="reader-audio-entry"
              aria-label="听书"
              disabled={protectedNote || annotating || updatePreparing}
              onClick={startListening}
            >
              <Headphones size={24} strokeWidth={1.7} />
            </button>
          )}
          {!ready && !error && (
            <p role="status" className="absolute inset-x-0 top-1/3 text-center text-sm text-muted">
              正在打开正文…
            </p>
          )}
          {panel && panel !== 'notebook' && panel !== 'search' && (
            <aside
              id={panel === 'theme' ? 'reader-theme-panel' : undefined}
              aria-label={
                panel === 'toc' ? '书籍目录' : panel === 'theme' ? '阅读主题' : '排版设置'
              }
              className={`reader-panel absolute inset-0 z-10 overflow-y-auto overscroll-contain border-l border-line bg-paper p-5 md:left-auto md:w-96${panel === 'theme' ? ' reader-appearance-panel' : panel === 'toc' ? ' reader-toc-panel' : ''}`}
            >
              {panel !== 'theme' && (
                <div className="reader-panel-header mb-4 flex items-center justify-between">
                  <h2 className="text-lg font-semibold">{panel === 'toc' ? '目录' : '阅读设置'}</h2>
                  {panel !== 'settings' && (
                    <button
                      className="reader-tool"
                      aria-label="关闭面板"
                      disabled={protectedNote || annotating}
                      autoFocus
                      onClick={() => changePanel(panel)}
                    >
                      <X size={20} />
                    </button>
                  )}
                </div>
              )}
              {panel === 'toc' &&
                (toc.length ? (
                  <Toc
                    items={toc}
                    activeId={currentTocItem(toc, tocHref ?? locator?.chapterHref)?.id}
                    go={(href) => {
                      setCompletion(false);
                      setPanel(null);
                      act(() => controller.current?.goToHref(href));
                    }}
                  />
                ) : (
                  <p className="text-sm text-muted">此书未提供目录。</p>
                ))}
              {panel === 'toc' && (
                <button
                  className="mt-3 min-h-11 w-full border-t border-line py-3 text-left text-sm text-muted"
                  onClick={() => act(showCompletion)}
                >
                  读完本书
                </button>
              )}
              {panel === 'settings' && (
                <ReaderSettings preferences={preferences} typography={typography} update={update} />
              )}
              {panel === 'theme' && <ReaderAppearance preferences={preferences} update={update} />}
            </aside>
          )}
          {ready && controller.current && (
            <ReaderSearch
              reader={controller.current}
              chapter={(href) => chapterLabel(toc, href) ?? '正文'}
              listOpen={panel === 'search'}
              previewActive={searchPreview}
              previewVisible={!panel && !shareRequest && !noteRequest && !dictionaryRequest}
              close={finishSearch}
              showList={() => changePanel('search')}
              showPreview={() => {
                setCompletion(false);
                setSearchPreview(true);
                setPanel(null);
                setMobileControls(false);
              }}
            />
          )}
        </div>
        {panel === 'notebook' && book && (
          <ReaderNotebook
            book={book}
            progress={locator?.progress ?? 0}
            close={() => changePanel('notebook')}
            navigate={async (id) => {
              await controller.current?.goToAnnotation(id);
              setCompletion(false);
              setPanel(null);
              setMobileControls(false);
            }}
          />
        )}
        {footnote && <FootnotePopover note={footnote} close={() => setFootnote(null)} />}
        {(selection || activeAnnotation) &&
          !panel &&
          !noteRequest &&
          !footnote &&
          !shareRequest &&
          !dictionaryRequest && (
            <SelectionToolbar
              key={activeAnnotation?.target.value.id ?? selection?.cfi}
              selection={activeAnnotation ?? selection!}
              busy={annotating}
              {...(activeAnnotation ? { kind: activeAnnotation.target.value.kind } : {})}
              color={activeAnnotation?.target.value.color ?? annotationColor}
              copy={async () => {
                try {
                  await navigator.clipboard.writeText(
                    activeAnnotation?.target.value.quoteExact ?? selection!.text,
                  );
                } catch (error) {
                  setError(errorMessage(error));
                  throw error;
                }
              }}
              lookup={() => {
                if (isAppUpdatePreparing()) return;
                const query = activeAnnotation?.target.value.quoteExact ?? selection?.text;
                const anchor = activeAnnotation?.viewportRect ?? selection?.viewportRect;
                if (!query || !anchor) return;
                activationVersion.current++;
                controller.current?.clearSelection();
                setSelection(null);
                setActiveAnnotation(null);
                setFootnote(null);
                setMobileControls(false);
                setDictionaryRequest({ query, anchor: { ...anchor } });
              }}
              annotate={(kind) =>
                activeAnnotation ? void updateAnnotation({ kind }) : void annotate(kind)
              }
              changeColor={(color) => {
                setAnnotationColor(color);
                if (activeAnnotation) void updateAnnotation({ color });
              }}
              {...(activeAnnotation ? { remove: () => void updateAnnotation({}, true) } : {})}
              writeNote={() => {
                if (isAppUpdatePreparing()) return;
                if (activeAnnotation) {
                  setNoteRequest({
                    key: crypto.randomUUID(),
                    target: activeAnnotation.target,
                    anchor: activeAnnotation.viewportRect,
                  });
                  setActiveAnnotation(null);
                } else void annotate('highlight', true);
              }}
              share={() => {
                if (isAppUpdatePreparing()) return;
                if (!book) return;
                setShareRequest({
                  book: {
                    id: book.id,
                    sha256: book.sha256,
                    title: book.title,
                    author: book.author,
                    hasCover: book.hasCover,
                  },
                  quote: activeAnnotation?.target.value.quoteExact ?? selection!.text,
                  createdAt: activeAnnotation?.target.value.createdAt ?? Date.now(),
                });
                activationVersion.current++;
                controller.current?.clearSelection();
                setSelection(null);
                setActiveAnnotation(null);
                setMobileControls(false);
              }}
              close={() => {
                activationVersion.current++;
                controller.current?.clearSelection();
                setSelection(null);
                setActiveAnnotation(null);
              }}
            />
          )}
        {dictionaryRequest && (
          <ReaderDictionary
            key={dictionaryRequest.query}
            query={dictionaryRequest.query}
            anchor={dictionaryRequest.anchor}
            onClose={() => {
              setDictionaryRequest(null);
              requestAnimationFrame(() => host.current?.focus({ preventScroll: true }));
            }}
          />
        )}
        {imageRequest && (
          <ReaderImageDialog
            image={imageRequest}
            onClose={() => {
              setImageRequest(null);
              requestAnimationFrame(() => host.current?.focus({ preventScroll: true }));
            }}
          />
        )}
        {shareRequest && (
          <ReaderShareDialog
            excerpt={shareRequest}
            onClose={() => {
              setShareRequest(null);
              requestAnimationFrame(() => host.current?.focus({ preventScroll: true }));
            }}
          />
        )}
        {noteRequest && (
          <AnnotationEditor
            key={noteRequest.key}
            target={noteRequest.target}
            presentation="composer"
            {...(noteRequest.anchor ? { anchor: noteRequest.anchor } : {})}
            onProtectionChange={protectNote}
            onClose={() => setNoteRequest(null)}
            onSaved={() => {
              setNoteRequest(null);
              controller.current?.clearSelection();
              setSelection(null);
            }}
          />
        )}
        <footer className="reader-footer">
          <div className="flex items-center justify-between gap-3">
            <button
              className="reader-page-turn"
              aria-label="上一页"
              disabled={!ready || finishing}
              onClick={previousPage}
            >
              <ChevronLeft size={15} />
              <span>上一页</span>
            </button>
            <span className="w-10 text-right text-xs tabular-nums" data-testid="reading-progress">
              {completion ? 100 : Math.round((locator?.progress ?? 0) * 100)}%
            </span>
            <button
              className="reader-page-turn"
              aria-label="下一页"
              disabled={!ready || completion || finishing}
              onClick={nextPage}
            >
              <span>下一页</span>
              <ChevronRight size={15} />
            </button>
          </div>
        </footer>
        <p role="status" className="reader-save-status text-center text-[11px] text-muted">
          {save === 'saving' ? (
            '正在保存位置…'
          ) : save === 'failed' ? (
            '位置尚未保存，请重试'
          ) : ready ? (
            <ReadingSyncStatus bookId={bookId} />
          ) : (
            'EPUB 阅读器'
          )}
        </p>
      </div>
      {listening && book && (
        <ReaderAudioPlayer
          book={book}
          player={listening}
          open={audioOpen}
          expand={() => setAudioOpen(true)}
          collapse={() => {
            setAudioOpen(false);
            requestAnimationFrame(() => host.current?.focus({ preventScroll: true }));
          }}
          stop={() => {
            controller.current?.stopListening();
            setAudioOpen(false);
            setListening(null);
            requestAnimationFrame(() => host.current?.focus({ preventScroll: true }));
          }}
          original={async () => {
            await controller.current?.goToListeningSentence();
            setCompletion(false);
            setPanel(null);
            setMobileControls(false);
          }}
        />
      )}
    </section>
  );
}
