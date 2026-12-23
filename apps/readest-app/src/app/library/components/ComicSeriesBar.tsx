import { useState } from 'react';
import { MdChecklist, MdOutlineOfflinePin, MdOutlineMenuBook, MdMoreHoriz } from 'react-icons/md';
import { seriesLabel } from '@/utils/book';
import FinishedCopies from './FinishedCopies';
import ComicDownloads, { type ComicDownload } from './ComicDownloads';
import { useTranslation } from '@/hooks/useTranslation';
import type { Book } from '@/types/book';
import { chapterGap, type ComicEdition, seriesProgress } from '@/utils/comicSeries';

interface Props {
  books: Book[];
  download: ComicDownload;
  removeLocal: (book: Book, sync: boolean) => Promise<boolean>;
  onStatus: () => void;
  onOpen: (book: Book) => void;
  editions: ComicEdition[];
  selected: string;
  onSelect: (edition: string) => void;
}

export default function ComicSeriesBar({
  books,
  editions,
  selected,
  onSelect,
  onOpen,
  download,
  removeLocal,
  onStatus,
}: Props) {
  const _ = useTranslation();
  const active = editions.find((edition) => edition.hash === selected)!;
  const editionName = [active.kind, ...active.details.map((part) => part || 'Unknown')]
    .filter(Boolean)
    .join(' · ');
  const [expanded, setExpanded] = useState(false);
  const { resume, offline, onHold } = seriesProgress(books);
  const label = resume && seriesLabel(resume);
  let earliest = '';
  let latest = '';
  const gaps: string[] = [];
  for (const [i, book] of books.entries()) {
    const date = book.metadata?.published;
    if (date && (!earliest || date < earliest)) earliest = date;
    if (date && date > latest) latest = date;
    const gap = i && chapterGap(books[i - 1]!, book);
    if (gap) gaps.push(gap);
  }
  return (
    <div className='comic-series-bar border-base-300 eink:border-base-content flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-2 text-sm motion-reduce:[&_.btn]:transition-none!'>
      {(editions.length > 1 || earliest) && (
        <div className='flex min-w-0 flex-[1_1_16rem] items-center gap-2'>
          {editions.length > 1 && (
            <select
              className='select select-ghost h-11 w-auto min-w-0 max-w-full truncate ps-0'
              aria-label={_('Edition')}
              value={selected}
              onChange={(event) => onSelect(event.target.value)}
            >
              {editions.map((edition) => (
                <option key={edition.hash} value={edition.hash}>
                  {[
                    edition.kind === 'Books'
                      ? _('Books')
                      : edition.kind === 'Chapters'
                        ? _('Chapters')
                        : edition.kind && _('Unknown'),
                    ...edition.details.map((part) => part || _('Unknown')),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </option>
              ))}
            </select>
          )}
          {earliest && (
            <span className='text-base-content/80 shrink-0 text-xs'>
              {earliest}
              {latest !== earliest && ` – ${latest}`}
            </span>
          )}
        </div>
      )}
      <div className='flex min-w-0 flex-[1_1_22rem] items-center gap-3 sm:grow-0'>
        {resume ? (
          <>
            <button
              type='button'
              className='btn btn-contrast h-11 min-w-0 flex-1 gap-2 px-2 sm:min-w-44 sm:flex-none sm:max-w-72'
              title={resume.title}
              aria-label={[_('Resume'), resume.title].join(' · ')}
              onClick={() => onOpen(resume)}
            >
              <MdOutlineMenuBook className='size-5 shrink-0' aria-hidden />
              <span className='truncate'>
                {_('Resume')} · {label === undefined ? resume.title : '#' + label}
              </span>
            </button>
            <span
              className='flex max-w-[40%] items-center gap-1.5 text-sm tabular-nums'
              title={_('Available Offline')}
            >
              <MdOutlineOfflinePin
                className='size-5 shrink-0'
                role='img'
                aria-label={_('Available Offline')}
              />
              <span className='wrap-anywhere'>
                {offline} {_('Unread')}
              </span>
            </span>
          </>
        ) : (
          <span className='flex-1 py-3'>{onHold ? _('On hold') : _('Caught up')}</span>
        )}
        <button
          type='button'
          className='btn btn-ghost btn-circle eink-bordered ms-auto size-11 shrink-0 aria-expanded:bg-base-200'
          aria-expanded={expanded}
          aria-label={_('More actions')}
          title={_('More actions')}
          onClick={() => setExpanded(!expanded)}
        >
          <MdMoreHoriz className='size-6' aria-hidden />
        </button>
      </div>
      {gaps.length > 0 && (
        <span
          className='w-full overflow-x-auto whitespace-nowrap'
          title={_('Possible chapter gap')}
        >
          {gaps.join(' · ')}
        </span>
      )}
      <div hidden={!expanded} className='w-full'>
        <div className='border-base-300 eink:border-base-content grid max-h-[35vh] grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] gap-x-2 overflow-y-auto border-t pt-1 [&>button]:h-auto [&>button]:min-h-11 [&>button]:justify-start [&>button]:gap-2 [&>button]:px-2 [&>button]:text-start [&>button]:font-normal'>
          <button type='button' className='btn btn-ghost min-h-11' onClick={onStatus}>
            <MdChecklist aria-hidden className='size-5 shrink-0' />
            {_('Reading status')}
          </button>
          <ComicDownloads
            key={JSON.stringify(['downloads', books[0]?.metadata?.series, selected])}
            books={books}
            edition={editionName}
            download={download}
          />
          <FinishedCopies
            key={JSON.stringify(['finished', books[0]?.metadata?.series, selected])}
            books={books}
            removeLocal={removeLocal}
          />
        </div>
      </div>
    </div>
  );
}
