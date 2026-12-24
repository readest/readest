'use client';

import { useMemo } from 'react';
import { MdCheckCircle, MdCheckCircleOutline } from 'react-icons/md';
import { useLongPress } from '@/hooks/useLongPress';
import { getOPDSLocalizedText, getOPDSSeries } from '@/services/opds/metadata';
import { CachedImage } from '@/components/CachedImage';
import { OPDSPublication, REL } from '@/types/opds';
import { getFormatExt } from '@/services/opds/formats';
import { formatSeries, getSeriesIndex } from '@/utils/book';
import { getURLFilename } from '@/utils/path';
import { useTranslation } from '@/hooks/useTranslation';
import { formatContributorName } from '../utils/opdsUtils';

interface PublicationCardProps {
  publication: OPDSPublication;
  /** A full-width row with a thumbnail and the whole title, for the list view. */
  list?: boolean;
  /** Fills the card up to this many lines below the title, so a grid's cards are equally tall. */
  detailLines?: number;
  baseURL: string;
  onClick: () => void;
  onLongPress?: () => void;
  /** Whether the book is picked; left undefined outside select mode. */
  selected?: boolean;
  disabled?: boolean;
  resolveURL: (url: string, base: string) => string;
  onGenerateCachedImageUrl: (url: string, cacheVersion?: string) => Promise<string>;
}

const getAuthorNames = ({ metadata }: OPDSPublication) =>
  [metadata?.author ?? []]
    .flat()
    .map((a) => getOPDSLocalizedText(typeof a === 'string' ? a : a?.name))
    .filter((name): name is string => Boolean(name))
    .map(formatContributorName);

/** The lines a card shows below the title: the authors and the series. */
export const countDetailLines = (publication: OPDSPublication) =>
  Number(getAuthorNames(publication).length > 0) +
  Number(!!getOPDSSeries(publication.metadata?.belongsTo?.series));

export function PublicationCard({
  publication,
  list = false,
  detailLines = 0,
  baseURL,
  onClick,
  onLongPress,
  selected,
  disabled,
  resolveURL,
  onGenerateCachedImageUrl,
}: PublicationCardProps) {
  const _ = useTranslation();
  const publicationTitle = getOPDSLocalizedText(publication.metadata?.title);
  const thumbnailImage = useMemo(() => {
    const thumbnails = publication.images?.filter((img) =>
      REL.THUMBNAIL.some((rel: string) => img.rel?.includes(rel)),
    );
    return thumbnails?.[0] || publication.images?.[0];
  }, [publication.images]);

  const coverImage = useMemo(() => {
    const covers = publication.images?.filter((img) =>
      REL.COVER.some((rel: string) => img.rel?.includes(rel)),
    );
    return covers?.[0];
  }, [publication.images]);

  const imageLink = list ? thumbnailImage || coverImage : coverImage || thumbnailImage;
  const imageUrl = imageLink?.href ? resolveURL(imageLink.href, baseURL) : null;

  const authors = useMemo(() => getAuthorNames(publication), [publication]);

  const { handlers } = useLongPress({
    onTap: onClick,
    onLongPress,
    suppressTouchContextMenu: true,
  });
  const pressHandlers = onLongPress ? handlers : { onClick };
  const title = publicationTitle || _('Untitled');
  const series = getOPDSSeries(publication.metadata?.belongsTo?.series);
  const seriesLabel = series && formatSeries(series.name, series.index);
  const seriesIndex = getSeriesIndex(series?.index);
  // Only the name is cut: the number is what tells volumes apart.
  const seriesLine = series && (
    <span className='text-base-content/70 flex text-xs'>
      <span dir='auto' className='flex min-w-0'>
        <span className='truncate'>{series.name}</span>
        {seriesIndex !== undefined && (
          <span className='shrink-0 whitespace-pre'>{` #${seriesIndex}`}</span>
        )}
      </span>
    </span>
  );
  const emptyLines = Math.max(0, detailLines - countDetailLines(publication));
  const selectionMark = selected !== undefined && !disabled && (
    <SelectionMark selected={selected} />
  );

  if (list) {
    const filename = getAcquisitionFilename(publication, baseURL);
    return (
      <button
        type='button'
        aria-pressed={selected}
        disabled={disabled}
        className='border-base-content/15 eink:border-base-content hover:bg-base-200 flex w-full items-center gap-3 border-b px-4 py-2 text-start disabled:opacity-50'
        {...pressHandlers}
      >
        <span className='bg-base-200 relative h-12 w-8 shrink-0 overflow-hidden rounded-sm'>
          <CachedImage
            src={imageUrl}
            alt=''
            fill
            className='object-cover'
            sizes='32px'
            cacheVersion={publication.metadata?.updated}
            onGenerateCachedImageUrl={onGenerateCachedImageUrl}
          />
          {selectionMark}
        </span>
        <span className='min-w-0 flex-1 text-sm wrap-anywhere'>
          <span className='block font-semibold'>{title}</span>
          {filename && filename !== title && (
            <span className='text-base-content/70 block text-xs'>{filename}</span>
          )}
          {authors.length > 0 && (
            <span className='text-base-content/70 block text-xs'>{authors.join(' & ')}</span>
          )}
          {seriesLine}
        </span>
      </button>
    );
  }

  return (
    <button
      type='button'
      aria-label={seriesLabel ? `${title}, ${seriesLabel}` : title}
      aria-pressed={selected}
      disabled={disabled}
      className='card w-full cursor-pointer text-start transition-shadow disabled:cursor-default disabled:opacity-50'
      {...pressHandlers}
    >
      <span
        data-cover
        className='bg-base-200 relative block w-full aspect-[28/41] overflow-hidden rounded-sm shadow-md'
      >
        <CachedImage
          src={imageUrl}
          alt={publicationTitle || 'Book cover'}
          fill
          className='object-cover'
          sizes='(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 25vw'
          cacheVersion={publication.metadata?.updated}
          onGenerateCachedImageUrl={onGenerateCachedImageUrl}
        />
        {selectionMark}
      </span>
      {/* A carousel keeps these on one line. Each takes its own direction so
          a title in the other script is cut at its end, as in BookItem. */}
      <span className='block w-full py-3'>
        <span
          dir='auto'
          className='card-title line-clamp-1 text-sm [text-align:-webkit-match-parent] [text-align:match-parent]'
        >
          {title}
        </span>
        {authors.length > 0 && (
          <span
            dir='auto'
            className='text-base-content/70 line-clamp-1 text-xs [text-align:-webkit-match-parent] [text-align:match-parent]'
          >
            {authors.join(' & ')}
          </span>
        )}
        {seriesLine}
        {Array.from({ length: emptyLines }, (_, line) => (
          <span key={line} className='block text-xs'>
            {'\u00a0'}
          </span>
        ))}
      </span>
    </button>
  );
}

// The library's selection mark (BookItem): a picked cover is dimmed, and every
// cover that can be picked has a check circle at its bottom end corner.
const SelectionMark = ({ selected }: { selected: boolean }) => (
  <>
    {selected && (
      <span className='absolute inset-0 bg-black opacity-30 transition-opacity duration-300' />
    )}
    <span aria-hidden='true' className='absolute bottom-1 end-1'>
      {selected ? (
        <MdCheckCircle className='fill-blue-500' />
      ) : (
        <MdCheckCircleOutline className='fill-gray-300 drop-shadow-xs' />
      )}
    </span>
  </>
);

// The book's file name in its download link, which some catalogs (Komga, Kavita,
// COPS) give and which can tell volumes apart where titles are cut short.
const getAcquisitionFilename = ({ links }: OPDSPublication, baseURL: string) => {
  for (const { rel, href } of links) {
    const rels = Array.isArray(rel) ? rel : [rel ?? ''];
    if (!href || !rels.some((value) => value.startsWith(REL.ACQ))) continue;
    try {
      const url = new URL(href, baseURL);
      // Checked before decoding: a decoded '#' or '?' would end the path early.
      if (getFormatExt({ href: url.pathname })) return getURLFilename(url.href);
    } catch {
      // A malformed link names no file.
    }
  }
  return undefined;
};
