import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen } from 'lucide-react';
import type { Book } from '@cubereader/shared';
import { useUiStore } from '../../stores/uiStore';
import { coverRepository } from '../../app/services';

interface CoverImage {
  url: string;
  cacheId: string;
  fromCache: boolean;
}

async function loadCoverImage(
  book: Book,
  allowNetwork: boolean,
  signal: AbortSignal,
): Promise<CoverImage | null> {
  const cover = await coverRepository.load(book, { allowNetwork, signal });
  if (!cover) return null;
  try {
    const url = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(cover.record.blob);
    });
    signal.throwIfAborted();
    return { url, cacheId: cover.record.cacheId, fromCache: cover.fromCache };
  } catch (error) {
    signal.throwIfAborted();
    await coverRepository.invalidate(book, cover.record.cacheId);
    throw error;
  }
}

const coverColors = [
  'bg-cover-sage text-cover-ink',
  'bg-cover-clay text-cover-ink',
  'bg-cover-sand text-cover-ink',
  'bg-cover-slate text-cover-ink',
] as const;
export function BookCover({
  book,
  large = false,
  eager = large,
  previewUrl,
}: {
  book: Book;
  large?: boolean;
  eager?: boolean;
  previewUrl?: string | null | undefined;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const connection = useUiStore((s) => s.connection);
  const container = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    if (eager || inView || !container.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) setInView(true);
      },
      { rootMargin: '300px' },
    );
    observer.observe(container.current);
    return () => observer.disconnect();
  }, [eager, inView]);
  const canLoad = connection === 'online' || connection === 'checking';
  const localCover = useQuery({
    queryKey: ['book-cover-local', book.id, book.sha256],
    enabled: book.hasCover && (eager || inView),
    // Reading IndexedDB must also run on a cold start without a network connection.
    networkMode: 'always',
    staleTime: Infinity,
    gcTime: 5 * 60 * 1000,
    retry: false,
    queryFn: ({ signal }) => loadCoverImage(book, false, signal),
  });
  const cover = useQuery({
    queryKey: ['book-cover', book.id, book.sha256],
    enabled:
      book.hasCover && canLoad && (eager || inView) && localCover.isFetched && !localCover.data,
    staleTime: Infinity,
    gcTime: 5 * 60 * 1000,
    retry: false,
    queryFn: async ({ signal }) => {
      const image = await loadCoverImage(book, true, signal);
      if (image) queryClient.setQueryData(['book-cover-local', book.id, book.sha256], image);
      return image?.url ?? null;
    },
  });
  useEffect(() => {
    // Keep the existing data URL contract used by quote sharing and warm shelf returns.
    if (localCover.data)
      queryClient.setQueryData(['book-cover', book.id, book.sha256], localCover.data.url);
  }, [book.id, book.sha256, localCover.data, queryClient]);
  const url = localCover.data?.url ?? cover.data ?? previewUrl;
  function failedImage() {
    if (!url) return;
    setFailedUrl(url);
    const failed = localCover.data;
    if (!failed || failed.url !== url) return;
    void coverRepository.invalidate(book, failed.cacheId).then(() => {
      const key = ['book-cover-local', book.id, book.sha256];
      if (queryClient.getQueryData<CoverImage | null>(key)?.cacheId !== failed.cacheId) return;
      queryClient.setQueryData(key, null);
      // Repair one damaged saved image online; a bad server image keeps the quiet fallback.
      if (failed.fromCache)
        void queryClient.invalidateQueries({
          queryKey: ['book-cover', book.id, book.sha256],
          exact: true,
        });
      else queryClient.setQueryData(['book-cover', book.id, book.sha256], null);
    });
  }
  const colorIndex =
    [...book.sha256.slice(0, 8)].reduce((value, letter) => value + letter.charCodeAt(0), 0) %
    coverColors.length;
  return (
    <div
      ref={container}
      className={`book-cover relative aspect-[7/10] w-full overflow-hidden rounded-[6px] ${coverColors[colorIndex]}`}
    >
      {book.hasCover && url && url !== failedUrl ? (
        <img
          src={url}
          width={600}
          height={900}
          alt={`${book.title}的封面`}
          onError={failedImage}
          className="size-full object-cover"
          loading={eager ? 'eager' : 'lazy'}
        />
      ) : (
        <div
          className={`flex h-full flex-col justify-between px-[13%] py-[14%] ${large ? 'text-xl' : 'text-sm md:text-base'}`}
        >
          <span aria-hidden="true" className="w-5 border-t border-current opacity-45" />
          <div className="my-3">
            <p className="line-clamp-4 break-words font-serif font-semibold leading-relaxed">
              {book.title}
            </p>
            <p className="mt-2 line-clamp-1 text-[10px] leading-5 opacity-75 md:text-[11px]">
              {book.author || '佚名'}
            </p>
          </div>
          <BookOpen size={18} strokeWidth={1.3} className="opacity-50" aria-hidden="true" />
        </div>
      )}
    </div>
  );
}
