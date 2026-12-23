import { useTranslation } from '@/hooks/useTranslation';
import type { Book } from '@/types/book';
import { chapterGap, type ComicEdition } from '@/utils/comicSeries';

interface Props {
  books: Book[];
  editions: ComicEdition[];
  selected: string;
  onSelect: (edition: string) => void;
}

export default function ComicSeriesBar({ books, editions, selected, onSelect }: Props) {
  const _ = useTranslation();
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
  if (editions.length < 2 && !earliest && !gaps.length) return null;
  return (
    <div className='comic-series-bar border-base-300 flex shrink-0 flex-wrap items-center gap-x-3 border-b px-4 py-1 text-sm'>
      {editions.length > 1 && (
        <select
          className='select select-bordered h-11 w-auto max-w-full'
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
    </div>
  );
}
