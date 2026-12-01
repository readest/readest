'use client';

import { useMemo } from 'react';
import clsx from 'clsx';
import { IoCheckmarkCircle } from 'react-icons/io5';
import { useLongPress } from '@/hooks/useLongPress';
import { CachedImage } from '@/components/CachedImage';
import { OPDSPublication, REL } from '@/types/opds';
import { formatContributorName } from '../utils/opdsUtils';

interface PublicationCardProps {
  publication: OPDSPublication;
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
  baseURL,
  onClick,
  onLongPress,
  selected,
  disabled,
  resolveURL,
  onGenerateCachedImageUrl,
}: PublicationCardProps) {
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

  const imageLink = coverImage || thumbnailImage;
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

  return (
    <button
      type='button'
      aria-label={publication.metadata?.title || 'Untitled'}
      aria-pressed={selected}
      disabled={disabled}
      className='card cursor-pointer text-start transition-shadow disabled:cursor-default disabled:opacity-50'
      {...(onLongPress ? handlers : { onClick })}
    >
      <span
        className={clsx(
          'bg-base-200 relative block w-full aspect-[28/41] overflow-hidden rounded-sm not-eink:shadow-md',
          selected && 'ring-base-content ring-2',
        )}
      >
        <CachedImage
          src={imageUrl}
          alt={publication.metadata?.title || 'Book cover'}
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
        <span className='card-title line-clamp-1 text-sm'>
          {publication.metadata?.title || 'Untitled'}
        </span>
        {authors && authors.length > 0 && (
          <span className='text-base-content/70 line-clamp-1 text-xs'>{authors.join(' & ')}</span>
        )}
      </span>
    </button>
  );
}
