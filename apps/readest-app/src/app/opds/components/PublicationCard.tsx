'use client';

import { useMemo } from 'react';
import { CachedImage } from '@/components/CachedImage';
import { OPDSPublication, REL } from '@/types/opds';
import { getOPDSLocalizedText } from '@/services/opds/metadata';
import { getFormatExt, isAudioLink, isOpdsArchiveAcquisition } from '@/services/opds/formats';
import type { OPDSArchiveThumbnailLoader } from '@/services/opds/archiveThumbnails';
import { canReadOPDSArchive } from '@/services/opds/archiveTransport';
import { formatDate } from '@/utils/book';
import { getLocale } from '@/utils/misc';
import { getURLFilename } from '@/utils/path';
import { useTranslation } from '@/hooks/useTranslation';
import { formatContributorName } from '../utils/opdsUtils';
import { ArchiveThumbnail } from './ArchiveThumbnail';

const ISO_CALENDAR_DATE = /^([+-]\d{6}|\d{4})-(\d{2})-(\d{2})(?!\d)/;

interface PublicationCardProps {
  publication: OPDSPublication;
  details?: boolean;
  baseURL: string;
  onClick: () => void;
  resolveURL: (url: string, base: string) => string;
  onGenerateCachedImageUrl: (url: string, cacheVersion?: string) => Promise<string>;
  loadArchiveThumbnail?: OPDSArchiveThumbnailLoader;
}

export function PublicationCard({
  publication,
  details = false,
  baseURL,
  onClick,
  resolveURL,
  onGenerateCachedImageUrl,
  loadArchiveThumbnail,
}: PublicationCardProps) {
  const _ = useTranslation();
  const locale = getLocale();
  const publicationTitle = getOPDSLocalizedText(publication.metadata?.title, locale);
  const thumbnailImage = useMemo(() => {
    const thumbnails = publication.images?.filter((img) =>
      REL.THUMBNAIL.some((rel: string) => img.rel?.includes(rel)),
    );
    return thumbnails?.[0];
  }, [publication.images]);

  const coverImage = useMemo(() => {
    const covers = publication.images?.filter((img) =>
      REL.COVER.some((rel: string) => img.rel?.includes(rel)),
    );
    return covers?.[0];
  }, [publication.images]);

  const imageLink =
    (details && thumbnailImage) || coverImage || thumbnailImage || publication.images?.[0];
  const imageUrl = imageLink?.href ? resolveURL(imageLink.href, baseURL) : null;
  const archiveLink =
    !imageUrl && loadArchiveThumbnail
      ? publication.links
          ?.filter(isOpdsArchiveAcquisition)
          .find((link) => canReadOPDSArchive(resolveURL(link.href, baseURL)))
      : null;
  const archiveUrl = archiveLink ? resolveURL(archiveLink.href, baseURL) : null;
  const archiveVersion = publication.metadata?.modified ?? publication.metadata?.updated;

  const renderCover = (alt: string, className: string, sizes: string, version?: string) => {
    const cover = (
      <CachedImage
        src={imageUrl}
        alt={alt}
        fill
        className={className}
        sizes={sizes}
        cacheVersion={version}
        onGenerateCachedImageUrl={onGenerateCachedImageUrl}
      />
    );
    if (!archiveUrl || !loadArchiveThumbnail) return cover;
    return (
      <ArchiveThumbnail
        key={JSON.stringify([archiveUrl, archiveVersion])}
        url={archiveUrl}
        version={archiveVersion}
        load={loadArchiveThumbnail}
        alt={alt}
        className={className}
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
      .map((a) => getOPDSLocalizedText(typeof a === 'string' ? a : a?.name, locale))
      .filter((name): name is string => Boolean(name))
      .map(formatContributorName);
  }, [publication.metadata?.author, locale]);

  if (details) {
    const filename = getPublicationFilename(publication, baseURL);
    const title = publicationTitle || filename || _('Untitled');
    const subtitle = getOPDSLocalizedText(publication.metadata?.subtitle, locale);
    const updated = [publication.metadata?.modified, publication.metadata?.updated].find(
      isValidPublicationDate,
    );
    const date = updated?.trim();
    const dateOnly = date !== undefined && ISO_CALENDAR_DATE.exec(date)?.[0] === date;
    const modified = formatDate(dateOnly ? date : updated, dateOnly);
    return (
      <button
        type='button'
        onClick={onClick}
        className='eink-bordered border-base-content/15 hover:bg-base-200 focus-visible:outline-primary flex w-full cursor-pointer items-center gap-3 border-b px-4 py-2 text-start focus-visible:outline-2 focus-visible:-outline-offset-2'
      >
        <span className='bg-base-200 relative h-12 w-8 shrink-0 overflow-hidden rounded-sm'>
          {renderCover('', 'object-contain', '32px', updated)}
        </span>
        <span className='min-w-0 flex-1 text-sm wrap-anywhere'>
          <span className='block font-semibold'>{title}</span>
          {subtitle && <span className='text-base-content/70 block'>{subtitle}</span>}
          {filename && filename !== title && (
            <span className='text-base-content/70 block text-xs'>{filename}</span>
          )}
          {authors && authors.length > 0 && (
            <span className='text-base-content/70 block text-xs'>{authors.join(' & ')}</span>
          )}
          {modified && (
            <time dateTime={updated} className='text-base-content/70 block text-xs'>
              {modified}
            </time>
          )}
        </span>
      </button>
    );
  }

  return (
    <div role='none' onClick={onClick} className='card cursor-pointer transition-shadow'>
      <figure className='bg-base-200 relative aspect-[28/41] overflow-hidden rounded-sm shadow-md'>
        {renderCover(
          publicationTitle || 'Book cover',
          'object-cover',
          '(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 25vw',
          publication.metadata?.updated,
        )}
      </figure>
      <div className='py-3'>
        <h3 className='card-title line-clamp-1 text-sm'>{publicationTitle || 'Untitled'}</h3>
        {authors && authors.length > 0 && (
          <p className='text-base-content/70 line-clamp-1 text-xs'>{authors.join(' & ')}</p>
        )}
      </div>
    </div>
  );
}

function isValidPublicationDate(value: string | undefined): value is string {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return false;
  const calendarDate = ISO_CALENDAR_DATE.exec(value.trim());
  if (!calendarDate) return true;

  // Check the stated calendar day independently of the timestamp's offset.
  const [isoDay, year, month, day] = calendarDate;
  const date = new Date(`${isoDay}T00:00:00Z`);
  return (
    date.getUTCFullYear() === Number(year) &&
    date.getUTCMonth() === Number(month) - 1 &&
    date.getUTCDate() === Number(day)
  );
}

function getPublicationFilename(publication: OPDSPublication, baseURL: string) {
  for (const { rel, href, title } of publication.links ?? []) {
    const rels = Array.isArray(rel) ? rel : (rel ?? '').split(/\s+/);
    if (
      !rels.some(
        (value) => value === 'download' || value === REL.ACQ || value.startsWith(`${REL.ACQ}/`),
      )
    )
      continue;

    const advertisedTitle = title?.trim();
    if (advertisedTitle && isBookFilename(advertisedTitle)) return advertisedTitle;
    if (!href) continue;
    try {
      const filename = getURLFilename(new URL(href, baseURL).href);
      if (isBookFilename(filename)) return filename;
    } catch {
      // A malformed acquisition URL does not provide a filename.
    }
  }
  return undefined;
}

const isBookFilename = (name: string) => {
  const extension = name.match(/\.[a-z0-9]+$/i)?.[0];
  if (!extension) return false;
  const href = `file${extension}`;
  return Boolean(getFormatExt({ href }) || isAudioLink({ href }));
};
