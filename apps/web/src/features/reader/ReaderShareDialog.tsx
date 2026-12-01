import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Download, LoaderCircle, Share2, X } from 'lucide-react';
import { Button, errorMessage } from '../../components/ui';
import { useReadingViewport } from './useReadingViewport';
import {
  prepareShareCard,
  renderSharePage,
  type PreparedShareCard,
  type ShareExcerpt,
} from './shareCard';
import { shareFilename } from './shareCardLayout';

interface ShareImage {
  file: File;
  url: string;
  width: number;
  height: number;
  page: number;
}

function canShareImage(file: File): boolean {
  try {
    return (
      typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] }) === true
    );
  } catch {
    return false;
  }
}

export function ReaderShareDialog({
  excerpt,
  onClose,
}: {
  excerpt: ShareExcerpt;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const alive = useRef(false);
  const viewport = useReadingViewport();
  const queryClient = useQueryClient();
  const [attempt, setAttempt] = useState(0);
  const [prepared, setPrepared] = useState<PreparedShareCard | null>(null);
  const [page, setPage] = useState(0);
  const [rendered, setRendered] = useState<ShareImage | null>(null);
  const [preparationError, setPreparationError] = useState<string | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);

  useEffect(() => {
    const element = dialog.current;
    alive.current = true;
    element?.showModal();
    return () => {
      alive.current = false;
      element?.close();
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setPrepared(null);
    setPage(0);
    setPreparationError(null);
    setActionError(null);
    const cover = queryClient.getQueryData<string>([
      'book-cover',
      excerpt.book.id,
      excerpt.book.sha256,
    ]);
    void prepareShareCard(excerpt, cover, controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) setPrepared(value);
      },
      (error) => {
        if (!controller.signal.aborted) setPreparationError(errorMessage(error));
      },
    );
    return () => controller.abort();
  }, [excerpt, queryClient, attempt]);

  useEffect(() => {
    setRendered(null);
    setImageError(null);
    if (!prepared) return;
    const controller = new AbortController();
    let url: string | undefined;
    void renderSharePage(prepared, page, controller.signal).then(
      ({ blob, width, height }) => {
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setRendered({
          url,
          width,
          height,
          page,
          file: new File([blob], shareFilename(excerpt.book.title, page, prepared.pages.length), {
            type: 'image/png',
          }),
        });
      },
      (error) => {
        if (!controller.signal.aborted) setImageError(errorMessage(error));
      },
    );
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [prepared, page, excerpt.book.title]);

  const current = prepared && rendered?.page === page ? rendered : null;
  const nativeShare = current ? canShareImage(current.file) : false;
  const generationError = preparationError ?? imageError;
  const width = Math.min(520, viewport.width - 24);
  async function share() {
    if (!current || sharing) return;
    setActionError(null);
    setSharing(true);
    try {
      // The PNG is ready before this click, preserving iOS user activation for file sharing.
      await navigator.share({ files: [current.file], title: `《${excerpt.book.title}》书摘` });
    } catch (error) {
      if (alive.current && !(error instanceof Error && error.name === 'AbortError'))
        setActionError('分享未完成，请重试或保存图片。');
    } finally {
      if (alive.current) setSharing(false);
    }
  }
  function save() {
    if (!current) return;
    const link = document.createElement('a');
    link.href = current.url;
    link.download = current.file.name;
    document.body.append(link);
    link.click();
    link.remove();
  }
  return (
    <dialog
      ref={dialog}
      className="reader-share-dialog"
      aria-labelledby="reader-share-title"
      style={{
        width,
        maxHeight: viewport.height - 32,
        left: viewport.x + (viewport.width - width) / 2,
        top: viewport.y + viewport.height / 2,
      }}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <header className="reader-thought-header reader-share-header">
        <h2 id="reader-share-title">分享书摘</h2>
        <button type="button" aria-label="关闭分享" onClick={onClose} autoFocus>
          <X size={19} />
        </button>
      </header>
      <div className="reader-share-preview" aria-busy={!current && !generationError}>
        {generationError ? (
          <div className="reader-share-placeholder">
            <p role="alert">{generationError}</p>
            <Button variant="secondary" onClick={() => setAttempt((value) => value + 1)}>
              重新生成
            </Button>
          </div>
        ) : current ? (
          <figure>
            <img
              src={current.url}
              width={current.width}
              height={current.height}
              alt={`《${excerpt.book.title}》书摘，第 ${page + 1} 张`}
              draggable={false}
            />
            <figcaption className="sr-only">
              {prepared!.pages[page]!.join('\n')}，{excerpt.book.title}，
              {excerpt.book.author || '佚名'}，{prepared!.metadata.date}
            </figcaption>
          </figure>
        ) : (
          <div className="reader-share-placeholder" role="status">
            <LoaderCircle
              size={22}
              className="animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
            <p>正在生成分享图…</p>
          </div>
        )}
      </div>
      <footer className="reader-share-footer">
        {prepared && prepared.pages.length > 1 && (
          <nav className="reader-share-pagination" aria-label="书摘图片分页">
            <button
              type="button"
              aria-label="上一张"
              disabled={page === 0 || sharing}
              onClick={() => {
                setPage((value) => value - 1);
                setActionError(null);
              }}
            >
              <ChevronLeft size={18} />
            </button>
            <span role="status">
              {page + 1} / {prepared.pages.length} 张
            </span>
            <button
              type="button"
              aria-label="下一张"
              disabled={page === prepared.pages.length - 1 || sharing}
              onClick={() => {
                setPage((value) => value + 1);
                setActionError(null);
              }}
            >
              <ChevronRight size={18} />
            </button>
          </nav>
        )}
        {prepared && (prepared.coverUnavailable || prepared.fontFallback) && (
          <p className="reader-share-hint" role="status">
            {prepared.coverUnavailable && '封面暂不可用，已使用文字封面。'}
            {prepared.fontFallback && '字体暂不可用，已使用系统字体。'}
          </p>
        )}
        {actionError && (
          <p className="reader-share-hint text-danger" role="alert">
            {actionError}
          </p>
        )}
        <div className="reader-share-actions">
          <Button
            type="button"
            variant={nativeShare ? 'secondary' : 'primary'}
            disabled={!current || sharing}
            onClick={save}
          >
            <Download size={17} />
            保存图片
          </Button>
          {nativeShare && (
            <Button type="button" disabled={sharing} onClick={() => void share()}>
              <Share2 size={17} />
              {sharing ? '分享中…' : '分享图片'}
            </Button>
          )}
        </div>
      </footer>
    </dialog>
  );
}
