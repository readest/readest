'use client';

import { useMemo } from 'react';
import clsx from 'clsx';
import { IoCheckmarkCircle } from 'react-icons/io5';
import { useLongPress } from '@/hooks/useLongPress';
import { getOPDSLocalizedText } from '@/services/opds/metadata';
import { CachedImage } from '@/components/CachedImage';
import { OPDSPublication, REL } from '@/types/opds';
import { getFormatExt } from '@/services/opds/formats';
import { getURLFilename } from '@/utils/path';
import { useTranslation } from '@/hooks/useTranslation';
import { formatContributorName } from '../utils/opdsUtils';

interface PublicationCardProps {
  publication: OPDSPublication;
  /** A full-width row with a thumbnail and the whole title, for the list view. */
  list?: boolean;
  baseURL: string;
  onClick: () => void;
  onLongPress?: () => void;
  selected?: boolean;
  disabled?: boolean;
  resolveURL: (url: string, base: string) => string;
  onGenerateCachedImageUrl: (url: string, cacheVersion?: string) => Promise<string>;
}

export function PublicationCard({
  publication,
  list = false,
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

  const authors = useMemo(() => {
    const author = publication.metadata?.author;
    if (!author) return undefined;

    const authorList = Array.isArray(author) ? author : [author];

    return authorList
      .map((a) => (typeof a === 'string' ? a : a?.name))
      .filter((name): name is string => Boolean(name))
      .map(formatContributorName);
  }, [publication.metadata?.author]);

  const { handlers } = useLongPress({
    onTap: onClick,
    onLongPress,
    suppressTouchContextMenu: true,
  });
  const pressHandlers = onLongPress ? handlers : { onClick };
  const title = publicationTitle || _('Untitled');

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
        </span>
        <span className='min-w-0 flex-1 text-sm wrap-anywhere'>
          <span className='block font-semibold'>{title}</span>
          {filename && filename !== title && (
            <span className='text-base-content/70 block text-xs'>{filename}</span>
          )}
          {authors && authors.length > 0 && (
            <span className='text-base-content/70 block text-xs'>{authors.join(' & ')}</span>
          )}
        </span>
        {selected && <IoCheckmarkCircle aria-hidden='true' className='shrink-0' size={20} />}
      </button>
    );
  }

  return (
    <button
      type='button'
      aria-label={title}
      aria-pressed={selected}
      disabled={disabled}
      className='card w-full cursor-pointer text-start transition-shadow disabled:cursor-default disabled:opacity-50'
      {...pressHandlers}
    >
      <span
        data-cover
        className={clsx(
          'bg-base-200 relative block w-full aspect-[28/41] overflow-hidden rounded-sm shadow-md',
          selected && 'ring-base-content ring-2',
        )}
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
        {selected && (
          <IoCheckmarkCircle
            aria-hidden='true'
            className='bg-base-100 text-base-content absolute end-1 top-1 rounded-full'
            size={24}
          />
        )}
      </span>
      <span className='block w-full py-3'>
        <span className='card-title line-clamp-1 text-sm'>{title}</span>
        {authors && authors.length > 0 && (
          <span className='text-base-content/70 line-clamp-1 text-xs'>{authors.join(' & ')}</span>
        )}
      </span>
    </button>
  );
}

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
