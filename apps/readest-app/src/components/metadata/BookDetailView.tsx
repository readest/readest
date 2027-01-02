import clsx from 'clsx';
import React, { useState } from 'react';
import {
  MdOutlineCloudDownload,
  MdOutlineCloudUpload,
  MdOutlineDelete,
  MdOutlineDownloadForOffline,
  MdOutlineSync,
  MdOutlineEdit,
  MdMenu,
  MdExpandMore,
  MdExpandLess,
} from 'react-icons/md';

import { Book } from '@/types/book';
import { BookMetadata } from '@/libs/document';
import { openExternalUrl } from '@/utils/open';
import { followHtmlLink } from '@/utils/htmlLinks';
import { sanitizeHtml } from '@/utils/sanitize';
import { getTextZoom } from '@/utils/style';
import { getBookGoodreadsQuery, getGoodreadsSearchUrl } from '@/utils/goodreads';
import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import { useDefaultBookshelfCovers } from '@/hooks/useDefaultBookshelfCovers';
import { useEnv } from '@/context/EnvContext';
import {
  formatAuthors,
  formatCalibreColumnValue,
  formatDate,
  formatBytes,
  formatLanguage,
  formatPublisher,
  formatTitle,
  getBookPageCount,
  getContributorNames,
  seriesLabel,
} from '@/utils/book';
import { isFeedBook } from '@/services/rss/feedBookUrl';
import { isServerSyncedBook } from '@/services/serverBooks';
import { saveSysSettings } from '@/helpers/settings';
import BookCover from '@/components/BookCover';
import BookCoverViewer, { useBookCoverViewer } from '@/components/BookCoverViewer';
import BookStatsSection from '@/components/stats/BookStatsSection';
import Dropdown from '../Dropdown';
import MenuItem from '../MenuItem';
import { getBookAuthors } from '@/app/library/utils/libraryUtils';

/** A chip value whose click opens the library's group of it. */
export type MetadataValueType = 'tag' | 'subject' | 'author';

interface BookDetailViewProps {
  book: Book;
  metadata: BookMetadata | null;
  fileSize: number | null;
  /** The size on the server of a book that isn't on this device. */
  remoteFileSize?: number | null;
  shareEnabled?: boolean;
  onEdit?: () => void;
  onRefreshMetadata?: () => void;
  onRefreshCover?: () => void;
  onDelete?: () => void;
  onDeleteCloudBackup?: () => void;
  onDeleteLocalCopy?: () => void;
  onPreview?: () => void;
  onDownload?: () => void;
  onUpload?: () => void;
  onShare?: () => void;
  onExport?: () => void;
  /** Download an Audiobookshelf book for offline use (#6256). */
  onDownloadOffline?: () => void;
  /** Set when the offline download needs an upgrade; shown as a badge. */
  offlinePremiumLabel?: string;
  onMetadataValueClick?: (type: MetadataValueType, value: string) => void;
}

const BookDetailView: React.FC<BookDetailViewProps> = ({
  book,
  metadata,
  fileSize,
  remoteFileSize = null,
  shareEnabled,
  onEdit,
  onRefreshMetadata,
  onRefreshCover,
  onDelete,
  onDeleteCloudBackup,
  onDeleteLocalCopy,
  onPreview,
  onDownload,
  onUpload,
  onShare,
  onExport,
  onDownloadOffline,
  offlinePremiumLabel,
  onMetadataValueClick,
}) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const { settings } = useSettingsStore();
  const { skeuomorphicCovers } = useDefaultBookshelfCovers();
  const [subjectsExpanded, setSubjectsExpanded] = useState(false);
  const { coverSrc, openCoverViewer, closeCoverViewer } = useBookCoverViewer(book);
  // The names Group by Author files the book under, so a chip finds its group.
  const authors = getBookAuthors(book);
  const subjects = getContributorNames(metadata?.subject);
  const visibleSubjects = subjectsExpanded ? subjects : subjects.slice(0, 3);
  // Android's system font size grows the text but not the dialog, whose three columns
  // are then too narrow for a word: keep the two that phones have.
  const largeText = getTextZoom() > 1.2;
  const gridColumns = largeText ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-3';

  const renderMetadataChip = (type: MetadataValueType, value: string) => {
    const className = 'badge badge-outline h-auto min-h-6 whitespace-normal px-2 py-1 text-xs';
    return onMetadataValueClick ? (
      <button
        key={value}
        type='button'
        // The hit area reaches 4px past the outline, above and below, for DESIGN.md's 32px minimum.
        className={`${className} relative before:absolute before:inset-x-0 before:-inset-y-1 hover:bg-base-200`}
        onClick={() => onMetadataValueClick(type, value.trim())}
      >
        {value}
      </button>
    ) : (
      <span key={value} className={className}>
        {value}
      </span>
    );
  };

  // The author line reads as it always has, and a click on a name in it opens that
  // author's books, as the name's chip does. The chips are the keyboard path and the
  // full-size target; a name here is inline text, so Tab skips it and it is as tall as
  // its line.
  const renderAuthorLine = (line: string) => {
    if (!onMetadataValueClick) return line;
    const parts: React.ReactNode[] = [];
    let end = 0;
    for (const name of authors) {
      const start = line.indexOf(name, end);
      if (start < 0) continue;
      parts.push(
        line.slice(end, start),
        <span
          key={start}
          role='button'
          tabIndex={-1}
          className='cursor-pointer hover:underline'
          onClick={() => onMetadataValueClick('author', name)}
        >
          {name}
        </span>,
      );
      end = start + name.length;
    }
    parts.push(line.slice(end));
    return parts;
  };

  // Clickable chips' hit areas reach 4px past them (renderMetadataChip): their rows get
  // 8px between them, and 4px below the last, inside the section's overflow-hidden box.
  const renderMetadataChips = (type: MetadataValueType, values: string[]) => (
    <div
      className={clsx(
        'mt-1 flex flex-wrap gap-x-1',
        onMetadataValueClick && values.length ? 'gap-y-2 pb-1' : 'gap-y-1',
      )}
    >
      {values.length ? values.map((value) => renderMetadataChip(type, value)) : _('Unknown')}
    </div>
  );

  // Export and Share both read the book file off disk; `fileSize` is only
  // non-null when getBookFileSize could actually open the local copy.
  const hasLocalFile = fileSize !== null;
  const hasUpdate = !!book.downloadedAt && !!book.metadata?.bookOrbitUpdate;

  const toggleSeriesCollapse = () => {
    saveSysSettings(envConfig, 'metadataSeriesCollapsed', !settings.metadataSeriesCollapsed);
  };

  const toggleOthersCollapse = () => {
    saveSysSettings(envConfig, 'metadataOthersCollapsed', !settings.metadataOthersCollapsed);
  };

  const toggleDescriptionCollapse = () => {
    saveSysSettings(
      envConfig,
      'metadataDescriptionCollapsed',
      !settings.metadataDescriptionCollapsed,
    );
  };

  return (
    <div className='relative w-full rounded-lg'>
      <div className='mb-6 me-4 flex min-h-32 items-start'>
        <button
          type='button'
          aria-label={_('View Book Cover')}
          className='me-6 aspect-[28/41] h-32 shadow-lg sm:me-10'
          onClick={openCoverViewer}
        >
          <BookCover mode='list' book={book} showSpine={skeuomorphicCovers} />
        </button>
        {coverSrc && <BookCoverViewer src={coverSrc} onClose={closeCoverViewer} />}
        <div className='title-author flex min-h-32 flex-col justify-between'>
          <div>
            {/* A title or name takes its own direction, so the ellipsis comes at its end in
                either UI direction. match-parent keeps it next to the cover, where Blink
                draws the ellipsis past the line: -me-5 pe-5 leaves room for it. */}
            <p
              dir='auto'
              className='text-base-content -me-5 mb-2 line-clamp-2 break-words pe-5 text-lg font-bold [text-align:-webkit-match-parent] [text-align:match-parent]'
            >
              {formatTitle(book.title).replace(/\u00A0/g, ' ') || _('Untitled')}
            </p>
            <p
              dir='auto'
              className='text-neutral-content -me-5 line-clamp-1 pe-5 [text-align:-webkit-match-parent] [text-align:match-parent]'
            >
              {renderAuthorLine(formatAuthors(book.author, book.primaryLanguage) || _('Unknown'))}
            </p>
          </div>
          <div className='flex flex-nowrap items-center gap-3 sm:gap-x-4'>
            {onEdit && (
              <button
                onClick={onEdit}
                className={!metadata ? 'btn-disabled opacity-50' : ''}
                title={_('Edit Metadata')}
              >
                <MdOutlineEdit className='hover:fill-blue-500' />
              </button>
            )}
            {(book.uploadedAt || isServerSyncedBook(book)) && onDownload && (
              <button
                onClick={onDownload}
                title={hasUpdate ? _('Update Book') : _('Download from Cloud')}
              >
                {hasUpdate ? (
                  <MdOutlineSync className='fill-base-content' />
                ) : (
                  <MdOutlineCloudDownload className='fill-base-content' />
                )}
              </button>
            )}
            {/* A feed book is fileless — there is nothing to push (#5307). An
                imported M4B stays on the device (#9153). */}
            {book.downloadedAt &&
              !isFeedBook(book) &&
              !isServerSyncedBook(book) &&
              book.format !== 'M4B' &&
              onUpload && (
                <button onClick={onUpload} title={_('Upload to Cloud')}>
                  <MdOutlineCloudUpload className='fill-base-content' />
                </button>
              )}
            {onDownloadOffline && !book.absDownloadedAt && (
              <button
                onClick={onDownloadOffline}
                title={_('Download for Offline')}
                aria-label={_('Download for Offline')}
                className='flex items-center gap-1'
              >
                <MdOutlineDownloadForOffline className='fill-base-content' />
                {offlinePremiumLabel && (
                  <span className='badge badge-sm badge-ghost'>{offlinePremiumLabel}</span>
                )}
              </button>
            )}
            {onDelete && (
              <Dropdown
                label={_('Delete Book Options')}
                className='dropdown-bottom dropdown-center flex justify-center'
                buttonClassName='btn btn-ghost h-8 min-h-8 w-8 p-0'
                toggleButton={<MdOutlineDelete className='fill-red-500' />}
              >
                <div
                  className={clsx(
                    'delete-menu dropdown-content no-triangle relative!',
                    'border-base-300 bg-base-200! z-20 mt-1 max-w-[90vw] shadow-2xl',
                  )}
                >
                  <MenuItem
                    noIcon
                    transient
                    label={_('Remove from Cloud & Device')}
                    onClick={onDelete}
                  />
                  {/* Offered only where a cloud-only removal means something: a
                      third-party provider mirrors the library, so it would just
                      re-upload the still-local book on its next sync (#5084). */}
                  {onDeleteCloudBackup && (
                    <MenuItem
                      noIcon
                      transient
                      label={_('Remove from Cloud Only')}
                      onClick={onDeleteCloudBackup}
                      disabled={!book.uploadedAt}
                    />
                  )}
                  <MenuItem
                    noIcon
                    transient
                    label={_('Remove from Device Only')}
                    onClick={onDeleteLocalCopy}
                    disabled={!book.downloadedAt && !book.absDownloadedAt}
                  />
                </div>
              </Dropdown>
            )}
            <Dropdown
              label={_('More Actions')}
              className='dropdown-bottom dropdown-center flex justify-center'
              buttonClassName='btn btn-ghost h-8 min-h-8 w-8 p-0'
              toggleButton={<MdMenu className='fill-base-content' />}
            >
              <div
                className={clsx(
                  'more-menu dropdown-content no-triangle relative!',
                  'border-base-300 bg-base-200! z-20 mt-1 max-w-[90vw] shadow-2xl',
                )}
              >
                <MenuItem
                  noIcon
                  transient
                  label={_('Search on Goodreads')}
                  onClick={() =>
                    openExternalUrl(getGoodreadsSearchUrl(getBookGoodreadsQuery(book)))
                  }
                />
                {onPreview && book.format === 'CBZ' && (hasLocalFile || book.url) && (
                  <MenuItem noIcon transient label={_('Private Preview')} onClick={onPreview} />
                )}
                {onRefreshMetadata && (
                  <MenuItem
                    noIcon
                    transient
                    label={_('Refresh Metadata')}
                    disabled={!hasLocalFile}
                    onClick={onRefreshMetadata}
                  />
                )}
                {onRefreshCover && (
                  <MenuItem
                    noIcon
                    transient
                    label={_('Refresh Cover')}
                    disabled={!hasLocalFile}
                    onClick={onRefreshCover}
                  />
                )}
                {onShare && book.format !== 'M4B' && (
                  <MenuItem
                    noIcon
                    transient
                    label={_('Share Book')}
                    disabled={!shareEnabled}
                    tooltip={
                      shareEnabled
                        ? undefined
                        : _('Sign in and make the book available to share it')
                    }
                    onClick={onShare}
                  />
                )}
                {onExport && (
                  <MenuItem
                    noIcon
                    transient
                    label={_('Export Book')}
                    disabled={!hasLocalFile}
                    tooltip={hasLocalFile ? undefined : _('Download the book to export it')}
                    onClick={onExport}
                  />
                )}
              </div>
            </Dropdown>
          </div>
        </div>
      </div>

      <div className='text-base-content my-4'>
        <div className='metadata-others'>
          <button
            className={clsx(
              'flex w-full items-center justify-between px-4 py-3 text-left transition-colors',
              settings.metadataOthersCollapsed ? 'hover:bg-base-200 rounded-lg' : '',
            )}
            onClick={toggleOthersCollapse}
          >
            <span className='text-neutral-content/85 text-base font-semibold'>{_('Metadata')}</span>
            <div className='transition-transform duration-200'>
              {settings.metadataOthersCollapsed ? (
                <MdExpandMore className='h-5 w-5' />
              ) : (
                <MdExpandLess className='h-5 w-5' />
              )}
            </div>
          </button>
          {!settings.metadataOthersCollapsed && (
            <div className='px-4 py-1'>
              <div className={clsx('grid gap-4 break-words', gridColumns)}>
                <div className='overflow-hidden'>
                  <span className='font-bold'>{_('Publisher')}</span>
                  <p className='text-neutral-content text-sm'>
                    {formatPublisher(metadata?.publisher || '') || _('Unknown')}
                  </p>
                </div>
                <div className='overflow-hidden pe-1 text-end sm:text-start'>
                  <span className='font-bold'>{_('Published')}</span>
                  <p className='text-neutral-content text-sm'>
                    {formatDate(metadata?.published, true) || _('Unknown')}
                  </p>
                </div>
                <div className='overflow-hidden'>
                  <span className='font-bold'>{_('Updated')}</span>
                  <p className='text-neutral-content text-sm'>{formatDate(book.updatedAt) || ''}</p>
                </div>
                <div className='overflow-hidden pe-1 text-end sm:text-start'>
                  <span className='font-bold'>{_('Added')}</span>
                  <p className='text-neutral-content text-sm'>{formatDate(book.createdAt) || ''}</p>
                </div>
                <div className='overflow-hidden'>
                  <span className='font-bold'>{_('Language')}</span>
                  <p className='text-neutral-content text-sm'>
                    {formatLanguage(metadata?.language) || _('Unknown')}
                  </p>
                </div>
                <div className='overflow-hidden pe-1 text-end sm:text-start'>
                  <span className='font-bold'>{_('Format')}</span>
                  <p className='text-neutral-content text-sm'>{book.format || _('Unknown')}</p>
                </div>
                <div className='overflow-hidden'>
                  <span className='font-bold'>{_('File Size')}</span>
                  <p className='text-neutral-content text-sm'>
                    {formatBytes(fileSize ?? remoteFileSize) || _('Unknown')}
                  </p>
                </div>
                {/*
                  The same total the footer bar counts against: foliate's
                  SectionProgress derives it from the spine's byte sizes
                  (reflowable) or the spine length (fixed layout). Import records
                  it in book.pageCount (#6662); opening the book stores it in
                  book.progress ([current, total], #5516).
                */}
                <div className='overflow-hidden pe-1 text-end sm:text-start'>
                  <span className='font-bold'>{_('Pages')}</span>
                  <p className='text-neutral-content text-sm'>
                    {getBookPageCount(book) || _('Unknown')}
                  </p>
                </div>
                <div className='col-span-2 overflow-hidden sm:col-span-1'>
                  <span className='font-bold'>{_('Identifier')}</span>
                  {/* Left to right, so a long identifier is cut at its end in an
                      RTL UI too; aligned under its label there. */}
                  <p className='text-neutral-content line-clamp-1 text-sm rtl:text-right' dir='ltr'>
                    {metadata?.identifier || _('Unknown')}
                  </p>
                </div>
                {/*
                  Calibre custom columns embedded in the OPF (#4811). Column
                  names are user content, not translation keys. The identifier
                  cell above spans the full row on mobile, so alternate the
                  end-aligned style from a fresh even/odd count here.
                */}
                {metadata?.calibreColumns?.map((column, index) => (
                  <div
                    key={column.label}
                    className={clsx(
                      'overflow-hidden',
                      index % 2 === 1 && 'pe-1 text-end sm:text-start',
                    )}
                  >
                    <span className='font-bold'>{column.name}</span>
                    <p className='text-neutral-content line-clamp-3 text-sm'>
                      {formatCalibreColumnValue(column)}
                    </p>
                  </div>
                ))}
                {/*
                  Only books imported in-place (or files opened directly via the
                  OS, e.g. Android "Open with Readest") keep a `filePath`; books
                  copied into Books/<hash>/ have it left undefined. Surfacing the
                  path lets the user verify which on-disk file the entry points at
                  and tell apart in-place vs hash-copy imports at a glance.
                */}
                {book.filePath && (
                  <div className='col-span-full overflow-hidden'>
                    <span className='font-bold'>{_('File Path')}</span>
                    <p className='text-neutral-content text-sm break-all' title={book.filePath}>
                      {book.filePath}
                    </p>
                  </div>
                )}
                {/*
                  Authors, Subjects and Tags are full-width chip lists, so they
                  close out the section: leaving them mid-grid pushed every
                  following cell onto a fresh row and left holes in the
                  two-column layout.
                */}
                <div className='col-span-full overflow-hidden'>
                  <span className='font-bold'>
                    {authors.length > 1 ? _('Authors') : _('Author')}
                  </span>
                  {renderMetadataChips('author', authors)}
                </div>
                <div className='col-span-full overflow-hidden'>
                  <div className='flex items-center gap-1'>
                    <span className='font-bold'>{_('Subjects')}</span>
                    {subjects.length > 3 && (
                      <button
                        type='button'
                        aria-label={_('Subjects')}
                        aria-expanded={subjectsExpanded}
                        onClick={() => setSubjectsExpanded((expanded) => !expanded)}
                      >
                        {subjectsExpanded ? <MdExpandLess /> : <MdExpandMore />}
                      </button>
                    )}
                  </div>
                  {renderMetadataChips('subject', visibleSubjects)}
                </div>
                <div className='col-span-full overflow-hidden'>
                  <span className='font-bold'>{_('Tags')}</span>
                  {renderMetadataChips('tag', book.tags ?? [])}
                </div>
              </div>
            </div>
          )}
        </div>
        <div className='metadata-series'>
          <button
            className={clsx(
              'flex w-full items-center justify-between px-4 py-3 text-left transition-colors',
              settings.metadataSeriesCollapsed ? 'hover:bg-base-200 rounded-lg' : '',
            )}
            onClick={toggleSeriesCollapse}
          >
            <span className='text-neutral-content/85 text-base font-semibold'>{_('Series')}</span>
            <div className='transition-transform duration-200'>
              {settings.metadataSeriesCollapsed ? (
                <MdExpandMore className='h-5 w-5' />
              ) : (
                <MdExpandLess className='h-5 w-5' />
              )}
            </div>
          </button>
          {!settings.metadataSeriesCollapsed && (
            <div className='px-4 py-1'>
              <div className={clsx('grid gap-4 break-words', gridColumns)}>
                <div className={clsx('overflow-hidden', !largeText && 'sm:col-span-2')}>
                  <span className='font-bold'>{_('Series')}</span>
                  <p className='text-neutral-content text-sm'>{metadata?.series || _('Unknown')}</p>
                </div>
                <div className='overflow-hidden pe-1 text-end'>
                  <span className='font-bold'>{_('Series Index')}</span>
                  <p className='text-neutral-content text-sm'>
                    {seriesLabel({ ...book, metadata: metadata ?? undefined }) ?? _('Unknown')}
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>
        <BookStatsSection book={book} gridColumns={gridColumns} />
        <div className='metadata-description'>
          <button
            className={clsx(
              'flex w-full items-center justify-between rounded-lg px-4 py-3 text-left transition-colors',
              settings.metadataDescriptionCollapsed ? 'hover:bg-base-200' : '',
            )}
            onClick={toggleDescriptionCollapse}
          >
            <span className='text-neutral-content/85 text-base font-semibold'>
              {_('Description')}
            </span>
            <div className='transition-transform duration-200'>
              {settings.metadataDescriptionCollapsed ? (
                <MdExpandMore className='h-5 w-5' />
              ) : (
                <MdExpandLess className='h-5 w-5' />
              )}
            </div>
          </button>
          {!settings.metadataDescriptionCollapsed && (
            <div className='px-4 py-1'>
              <p
                className='text-neutral-content prose prose-sm max-w-full whitespace-pre-line text-sm'
                onClick={followHtmlLink}
                dangerouslySetInnerHTML={{
                  __html: sanitizeHtml(metadata?.description || _('No description available')),
                }}
              ></p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default BookDetailView;
