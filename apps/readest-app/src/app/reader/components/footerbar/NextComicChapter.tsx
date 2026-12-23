import { MdOutlineOfflinePin, MdOutlineFileDownload, MdChevronRight } from 'react-icons/md';
import { useMemo, useState } from 'react';
import { useBookTransferActions } from '@/app/library/hooks/useBookTransferActions';
import { useRouter } from 'next/navigation';
import { useMakeBookAvailable } from '@/hooks/useMakeBookAvailable';
import { eventDispatcher } from '@/utils/event';
import { navigateToReader } from '@/utils/nav';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useLibraryStore } from '@/store/libraryStore';
import type { Insets } from '@/types/misc';
import type { Book } from '@/types/book';
import { compareComicChapters, seriesLabel } from '@/utils/book';
import { chapterGap, comicEditions, comicOffline } from '@/utils/comicSeries';

const nextChapter = (book: Book, library: Book[]) => {
  if (seriesLabel(book) === undefined) return;
  const name = book.metadata?.series?.trim();
  if (!name) return;
  const series = library.filter(
    (candidate) => candidate.format === 'CBZ' && candidate.metadata?.series?.trim() === name,
  );
  const editions = comicEditions(series);
  const edition = editions.get(book.hash);
  if (!edition || edition.incomplete) return;
  let next: Book | undefined;
  let duplicate = false;
  for (const candidate of series) {
    if (
      candidate.hash === book.hash ||
      seriesLabel(candidate) === undefined ||
      editions.get(candidate.hash) !== edition ||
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

export default function NextComicChapter({ book, gridInsets }: { book: Book; gridInsets: Insets }) {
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
  const offline = comicOffline(next);
  const Status = offline ? MdOutlineOfflinePin : MdOutlineFileDownload;
  return (
    <button
      type='button'
      className='next-comic btn bg-base-100 eink-bordered absolute end-3 bottom-full mb-3 h-auto min-h-11 max-w-sm gap-3 py-3 ps-4 pe-2 text-start shadow-md motion-reduce:transition-none'
      style={{
        marginLeft: gridInsets.left,
        marginRight: gridInsets.right,
        width: `calc(100% - 1.5rem - ${gridInsets.left + gridInsets.right}px)`,
      }}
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
      <span className='flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1'>
        <span className='flex min-w-0 flex-[1_1_8rem] flex-col gap-1'>
          <span className='text-sm leading-5'>
            {gap && confirmed !== next.hash ? gap : _('Next Chapter')}
          </span>
          <span dir='auto' className='truncate text-base'>
            {next.title}
          </span>
        </span>
        <span className='inline-flex items-center gap-1.5 text-sm leading-5 font-normal'>
          <Status className='size-5 shrink-0' aria-hidden />
          {offline ? _('Available Offline') : _('Download')}
        </span>
      </span>
      <MdChevronRight aria-hidden className='size-6 shrink-0 rtl:-scale-x-100' />
    </button>
  );
}
