'use client';

import { useMemo } from 'react';
import { CachedImage } from '@/components/CachedImage';
import { OPDSPublication, REL } from '@/types/opds';
import type { OPDSArchiveThumbnailLoader } from '@/services/opds/archiveThumbnails';
import { canReadOPDSArchive } from '@/services/opds/archiveTransport';
import { getFormatExt, isOpdsArchiveAcquisition } from '@/services/opds/formats';
import { getURLFilename } from '@/utils/path';
import { useTranslation } from '@/hooks/useTranslation';
import { formatContributorName } from '../utils/opdsUtils';
import { ArchiveThumbnail } from './ArchiveThumbnail';

interface PublicationCardProps {
  publication: OPDSPublication;
  /** A full-width row with a thumbnail and the whole title, for the list view. */
  list?: boolean;
  baseURL: string;
  onClick: () => void;
  resolveURL: (url: string, base: string) => string;
  onGenerateCachedImageUrl: (url: string, cacheVersion?: string) => Promise<string>;
  loadArchiveThumbnail?: OPDSArchiveThumbnailLoader;
}

export function PublicationCard({
  publication,
  list = false,
  baseURL,
  onClick,
  resolveURL,
  onGenerateCachedImageUrl,
  loadArchiveThumbnail,
}: PublicationCardProps) {
  const _ = useTranslation();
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
  const archiveLink =
    !imageUrl && loadArchiveThumbnail
      ? publication.links
          ?.filter(isOpdsArchiveAcquisition)
          .find((link) => canReadOPDSArchive(resolveURL(link.href, baseURL)))
      : undefined;
  const archiveUrl = archiveLink ? resolveURL(archiveLink.href, baseURL) : null;
  const cacheVersion = publication.metadata?.updated;

  const renderCover = (alt: string, sizes: string) => {
    const cover = (
      <CachedImage
        src={imageUrl}
        alt={alt}
        fill
        className='object-cover'
        sizes={sizes}
        cacheVersion={cacheVersion}
        onGenerateCachedImageUrl={onGenerateCachedImageUrl}
      />
    );
    if (!archiveUrl || !loadArchiveThumbnail) return cover;
    return (
      <ArchiveThumbnail
        key={JSON.stringify([archiveUrl, cacheVersion])}
        url={archiveUrl}
        version={cacheVersion}
        load={loadArchiveThumbnail}
        alt={alt}
        className='object-cover'
        sizes={sizes}
        fallback={cover}
      />
    );
  };

  const authors = useMemo(() => {
    const author = publication.metadata?.author;
    if (!author) return undefined;

    const authorList = Array.isArray(author) ? author : [author];

    return authorList
      .map((a) => (typeof a === 'string' ? a : a?.name))
      .filter((name): name is string => Boolean(name))
      .map(formatContributorName);
  }, [publication.metadata?.author]);

  if (list) {
    const title = publication.metadata?.title || _('Untitled');
    const filename = getAcquisitionFilename(publication, baseURL);
    return (
      <button
        type='button'
        onClick={onClick}
        className='border-base-content/15 eink:border-base-content hover:bg-base-200 flex w-full items-center gap-3 border-b px-4 py-2 text-start'
      >
        <span className='bg-base-200 relative h-12 w-8 shrink-0 overflow-hidden rounded-sm'>
          {renderCover('', '32px')}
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
      </button>
    );
  }

  return (
    <div role='none' onClick={onClick} className='card cursor-pointer transition-shadow'>
      <figure className='bg-base-200 relative aspect-[28/41] overflow-hidden rounded-sm shadow-md'>
        {renderCover(
          publication.metadata?.title || 'Book cover',
          '(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 25vw',
        )}
      </figure>
      <div className='py-3'>
        <h3 className='card-title line-clamp-1 text-sm'>
          {publication.metadata?.title || 'Untitled'}
        </h3>
        {authors && authors.length > 0 && (
          <p className='text-base-content/70 line-clamp-1 text-xs'>{authors.join(' & ')}</p>
        )}
      </div>
    </div>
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
