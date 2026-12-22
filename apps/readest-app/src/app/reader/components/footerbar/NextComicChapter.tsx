import { useMemo, useState } from 'react';
import { useBookTransferActions } from '@/app/library/hooks/useBookTransferActions';
import { useRouter } from 'next/navigation';
import { useMakeBookAvailable } from '@/hooks/useMakeBookAvailable';
import { eventDispatcher } from '@/utils/event';
import { navigateToReader } from '@/utils/nav';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useLibraryStore } from '@/store/libraryStore';
import type { Book } from '@/types/book';
import { compareComicChapters, seriesLabel } from '@/utils/book';
import { chapterGap, comicEdition, comicOffline } from '@/utils/comicSeries';

const nextChapter = (book: Book, library: Book[]) => {
  if (seriesLabel(book) === undefined) return;
  const edition = comicEdition(book);
  let next: Book | undefined;
  let duplicate = false;
  for (const candidate of library) {
    if (
      candidate.format !== 'CBZ' ||
      candidate.metadata?.series?.trim() !== book.metadata?.series?.trim() ||
      candidate.hash === book.hash ||
      seriesLabel(candidate) === undefined ||
      comicEdition(candidate) !== edition ||
      compareComicChapters(book, candidate) >= 0
    )
      continue;
    if (!next || compareComicChapters(candidate, next) < 0) {
      next = candidate;
      duplicate = false;
    } else if (compareComicChapters(candidate, next) === 0) duplicate = true;
  }
  return duplicate ? undefined : next;
};

export default function NextComicChapter({ book }: { book: Book }) {
  const _ = useTranslation();
  const library = useLibraryStore((s) => s.visibleLibrary);
  const next = useMemo(() => nextChapter(book, library), [book, library]);
  const { envConfig, appService } = useEnv();
  const updateBook = useLibraryStore((s) => s.updateBook);
  const [loading, setLoading] = useState(false);
  const [confirmed, setConfirmed] = useState('');
  const { handleBookDownload } = useBookTransferActions(
    envConfig,
    appService,
    updateBook,
    () => {},
  );
  const router = useRouter();
  const makeAvailable = useMakeBookAvailable({ setLoading: () => {}, handleBookDownload });
  if (!next) return null;

  const gap = chapterGap(book, next);
  return (
    <button
      type='button'
      className='next-comic btn bg-base-100 eink-bordered absolute end-2 bottom-full mb-2 min-h-11 max-w-[95%] shadow-sm'
      disabled={loading}
      onClick={async ({ currentTarget }) => {
        if (gap && confirmed !== next.hash) return setConfirmed(next.hash);
        setLoading(true);
        try {
          if ((await makeAvailable(next)) && currentTarget.isConnected) {
            navigateToReader(router, [next.hash], 'chapter=' + next.hash);
          }
        } catch {
          if (currentTarget.isConnected)
            eventDispatcher.dispatch('toast', { message: _('Unable to open book'), type: 'error' });
        } finally {
          setLoading(false);
        }
      }}
    >
      <span className='truncate'>
        {gap && confirmed !== next.hash ? gap : _('Next Chapter')} · {next.title}
      </span>
      <span className='text-xs font-normal'>
        {comicOffline(next) ? _('Available Offline') : _('Download')}
      </span>
    </button>
  );
}
