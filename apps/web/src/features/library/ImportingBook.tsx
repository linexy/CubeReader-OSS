import { useEffect, useState } from 'react';
import { BookOpen, X } from 'lucide-react';

export interface ImportPreview {
  title: string;
  author: string | null;
  url: string | null;
}
export function useImportPreview(file: File | undefined): ImportPreview | null {
  const [result, setResult] = useState<{ file: File; preview: ImportPreview } | null>(null);
  useEffect(() => {
    if (!file) return;
    const abort = new AbortController();
    let url: string | null = null;
    void import('./epubPreview')
      .then((module) => module.readEpubPreview(file, abort.signal))
      .then((preview) => {
        if (abort.signal.aborted) return;
        url = preview.cover ? URL.createObjectURL(preview.cover) : null;
        setResult({ file, preview: { title: preview.title, author: preview.author, url } });
      })
      .catch(() => {
        /* A preview failure never blocks uploading the original book. */
      });
    return () => {
      abort.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [file]);
  return result && result.file === file ? result.preview : null;
}

export function ImportingBook({
  file,
  preview,
  progress,
  cancel,
}: {
  file: File;
  preview: ImportPreview | null;
  progress: number;
  cancel: () => void;
}) {
  const title = preview?.title ?? file.name.replace(/\.epub$/i, '');
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const pending = progress >= 100;
  return (
    <article className="min-w-0" data-testid="importing-book" aria-label={`正在导入《${title}》`}>
      <div className="relative">
        <div className="book-cover relative aspect-[7/10] w-full overflow-hidden rounded-[6px] bg-cover-sage text-cover-ink">
          {preview?.url && preview.url !== failedUrl ? (
            <img
              src={preview.url}
              width={600}
              height={900}
              alt={`${title}的封面`}
              className="size-full object-cover"
              onError={() => setFailedUrl(preview.url)}
            />
          ) : (
            <div className="flex h-full flex-col justify-between px-[13%] py-[14%]">
              <span className="w-5 border-t border-current opacity-45" />
              <p className="line-clamp-4 break-words font-serif text-sm font-semibold leading-relaxed">
                {title}
              </p>
              <BookOpen size={18} strokeWidth={1.3} className="opacity-50" aria-hidden="true" />
            </div>
          )}
        </div>
        <button className="shelf-import-cancel" aria-label="取消导入" onClick={cancel}>
          <span>
            <X size={13} />
          </span>
        </button>
      </div>
      <h2
        className="mt-2.5 line-clamp-1 break-all text-[13px] font-normal leading-[1.65] md:mt-3 md:text-[14px] md:leading-[19px] md:text-muted"
        title={title}
      >
        {title}
      </h2>
      <div className="shelf-import-status" role="status">
        <svg
          viewBox="0 0 20 20"
          className={pending ? 'shelf-import-spinner' : ''}
          role="progressbar"
          aria-label="导入进度"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pending ? undefined : progress}
        >
          <circle
            cx="10"
            cy="10"
            r="8"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            opacity=".25"
          />
          <circle
            cx="10"
            cy="10"
            r="8"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            pathLength="100"
            strokeDasharray={`${pending ? 28 : progress} 100`}
            transform="rotate(-90 10 10)"
          />
        </svg>
        <span>{pending ? '正在完成导入' : `导入中 ${progress}%`}</span>
      </div>
    </article>
  );
}
