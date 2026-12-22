import FinishedCopies from './FinishedCopies';
import ComicDownloads, { type ComicDownload } from './ComicDownloads';
import ComicReadingStatus from './ComicReadingStatus';
import { useTranslation } from '@/hooks/useTranslation';
import type { Book } from '@/types/book';
import { chapterGap, seriesProgress } from '@/utils/comicSeries';

interface Props {
  books: Book[];
  download: ComicDownload;
  removeLocal: (book: Book, sync: boolean) => Promise<boolean>;
  onOpen: (book: Book) => void;
  editions: string[];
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
}: Props) {
  const _ = useTranslation();
  const { resume, offline } = seriesProgress(books);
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
    <div className='comic-series-bar border-base-300 flex shrink-0 flex-wrap items-center gap-x-3 border-b px-4 py-1 text-sm'>
      {editions.length > 1 ? (
        <select
          className='select select-bordered h-11 w-auto max-w-full'
          aria-label={_('Edition')}
          value={selected}
          onChange={(event) => onSelect(event.target.value)}
        >
          {editions.map((edition) => (
            <option key={edition} value={edition}>
              {edition || _('Unknown')}
            </option>
          ))}
        </select>
      ) : (
        <span>{selected}</span>
      )}
      <FinishedCopies
        key={JSON.stringify(['finished', books[0]?.metadata?.series, selected])}
        books={books}
        removeLocal={removeLocal}
      />
      <ComicDownloads
        key={JSON.stringify(['downloads', books[0]?.metadata?.series, selected])}
        books={books}
        edition={selected}
        download={download}
      />
      {earliest && (
        <span>
          {earliest}
          {latest !== earliest && ` – ${latest}`}
        </span>
      )}
      {gaps.length > 0 && (
        <span
          className='max-w-full overflow-x-auto whitespace-nowrap'
          title={_('Possible chapter gap')}
        >
          {gaps.join(' · ')}
        </span>
      )}
      {books.length > 0 && (
        <ComicReadingStatus
          key={JSON.stringify([books[0]?.metadata?.series, selected])}
          books={books}
        />
      )}
      <div className='ms-auto flex min-w-0 max-w-full flex-wrap items-center gap-x-3'>
        {resume ? (
          <>
            <span className='text-xs'>
              {_('Unread')} · {_('Available Offline')}: {offline}
            </span>
            <button
              type='button'
              className='btn btn-ghost eink-bordered min-h-11 min-w-0 max-w-full'
              onClick={() => onOpen(resume)}
            >
              <span className='truncate'>
                {_('Resume')} · {resume.title}
              </span>
            </button>
          </>
        ) : (
          <span className='py-3'>{_('Caught up')}</span>
        )}
      </div>
    </div>
  );
}
