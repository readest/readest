import clsx from 'clsx';
import React, { useRef, useState } from 'react';
import { MdEdit, MdDelete, MdLock, MdLockOpen, MdOutlineSearch } from 'react-icons/md';

import { Book } from '@/types/book';
import { BookMetadata } from '@/libs/document';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { flattenContributors, formatAuthors, formatPublisher, formatTitle } from '@/utils/book';
import { isMetadataFieldEdited } from '@/utils/metadataEdits';
import { useFileSelector } from '@/hooks/useFileSelector';
import { FormField } from './FormField';
import BookCover from '@/components/BookCover';
import CoverSearchDialog from './CoverSearchDialog';
import BoxedList from '@/components/settings/primitives/BoxedList';
import { BROWSER_UA } from '@/services/send/conversion/httpHeaders';
import { browserFetch } from '@/services/webBrowser/browserFetch';
import { useDefaultBookshelfCovers } from '@/hooks/useDefaultBookshelfCovers';

interface BookDetailEditProps {
  book: Book;
  metadata: BookMetadata;
  tags: string[];
  fieldSources: Record<string, string>;
  lockedFields: Record<string, boolean>;
  fieldErrors: Record<string, string>;
  searchLoading: boolean;
  onFieldChange: (field: string, value: string | undefined) => void;
  onFieldReset: (field: string) => void;
  onToggleFieldLock: (field: string) => void;
  onAutoRetrieve: () => void;
  onLockAll: () => void;
  onUnlockAll: () => void;
  onCancel: () => void;
  onReset: () => void;
  onSave: () => void;
}

const emptyCoverImageUrl = '_blank';
const coverButtonStyles = clsx(
  'bg-base-200 eink-bordered flex h-9 items-center justify-center rounded-md',
  'hover:bg-base-300 transition-colors duration-150',
  'focus-visible:ring-base-content/15 focus-visible:outline-hidden focus-visible:ring-2',
  'disabled:cursor-not-allowed disabled:opacity-50',
);
const toolButtonStyles = clsx(
  'hover:bg-base-200 flex h-10 items-center gap-1.5 rounded-md px-3 transition-colors duration-150',
  'focus-visible:ring-base-content/15 focus-visible:outline-hidden focus-visible:ring-2',
  'disabled:cursor-not-allowed disabled:opacity-50',
);

const BookDetailEdit: React.FC<BookDetailEditProps> = ({
  book,
  metadata,
  tags,
  fieldSources,
  lockedFields,
  fieldErrors,
  searchLoading,
  onFieldChange,
  onFieldReset,
  onToggleFieldLock,
  onAutoRetrieve,
  onLockAll,
  onUnlockAll,
  onCancel,
  onReset,
  onSave,
}) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const { skeuomorphicCovers } = useDefaultBookshelfCovers();
  const { selectFiles } = useFileSelector(appService, _);

  const hasLockedFields = Object.values(lockedFields).some((locked) => locked);
  const allFieldsLocked = Object.values(lockedFields).every((locked) => locked);
  const isCoverLocked = lockedFields['coverImageUrl'] || false;
  const coverImageUrl = metadata.coverImageUrl || null;
  const [newCoverImageUrl, setNewCoverImageUrl] = useState<string | null>(coverImageUrl);
  const [coverSearchOpen, setCoverSearchOpen] = useState(false);
  const searchBlobUrl = useRef<string | null>(null);

  const handleSearchImage = async (url: string, pageUrl?: string) => {
    if (isCoverLocked || !appService) return;
    const response =
      appService.appPlatform === 'tauri'
        ? await browserFetch(url, {
            headers: { 'user-agent': BROWSER_UA, ...(pageUrl && { Referer: pageUrl }) },
          })
        : await fetch(url);
    if (!response.ok || !response.headers.get('content-type')?.startsWith('image/')) {
      throw new Error('Could not load image');
    }
    const blob = await response.blob();
    if (appService.appPlatform === 'tauri') {
      const filename = `cover-search-${crypto.randomUUID()}`;
      await appService.writeFile(filename, 'Cache', await blob.arrayBuffer());
      const filePath = await appService.resolveFilePath(filename, 'Cache');
      const imageUrl = await appService.getImageURL(filePath);
      onFieldChange('coverImageBlobUrl', undefined);
      onFieldChange('coverImageFile', filePath);
      onFieldChange('coverImageUrl', imageUrl);
      setNewCoverImageUrl(imageUrl);
    } else {
      if (searchBlobUrl.current) URL.revokeObjectURL(searchBlobUrl.current);
      const blobUrl = URL.createObjectURL(blob);
      searchBlobUrl.current = blobUrl;
      onFieldChange('coverImageFile', undefined);
      onFieldChange('coverImageUrl', blobUrl);
      onFieldChange('coverImageBlobUrl', blobUrl);
      setNewCoverImageUrl(blobUrl);
    }
  };

  const titleAuthorFields = [
    {
      field: 'title',
      label: _('Title'),
      required: true,
      value: formatTitle(metadata.title),
      placeholder: _('Enter book title'),
    },
    {
      field: 'subtitle',
      label: _('Subtitle'),
      required: false,
      value: formatTitle(metadata.subtitle || ''),
      placeholder: _('Enter book subtitle'),
    },
    {
      field: 'author',
      label: _('Author'),
      required: true,
      value: formatAuthors(metadata.author),
      placeholder: _('Enter author name'),
    },
  ];

  // Each group is one boxed list; the grid sets two of them side by side.
  const fieldGroups = [
    [
      {
        field: 'series',
        label: _('Series'),
        value: metadata.series || '',
        placeholder: _('Enter series name'),
      },
      {
        field: 'seriesIndex',
        label: _('Series Index'),
        isNumber: true,
        value: String(metadata.seriesIndex ?? ''),
        placeholder: _('Enter series index'),
      },
      {
        field: 'seriesTotal',
        label: _('Total in Series'),
        isNumber: true,
        value: String(metadata.seriesTotal || ''),
        placeholder: _('Enter total books in series'),
      },
    ],
    [
      {
        field: 'publisher',
        label: _('Publisher'),
        value: formatPublisher(metadata.publisher || ''),
        placeholder: _('Enter publisher'),
      },
      {
        field: 'published',
        label: _('Publication Date'),
        value: metadata.published || '',
        placeholder: _('YYYY or YYYY-MM-DD'),
      },
      {
        field: 'language',
        label: _('Language'),
        value: Array.isArray(metadata.language)
          ? metadata.language.join(', ')
          : metadata.language || '',
        placeholder: 'en, zh, fr',
      },
    ],
    [
      {
        field: 'isbn',
        label: _('ISBN'),
        value: metadata.isbn || '',
        placeholder: '9780123456789',
      },
      {
        field: 'identifier',
        label: _('Identifier'),
        value: metadata.identifier || '',
        placeholder: _('Keep existing source identifier'),
      },
    ],
    [
      {
        field: 'subject',
        label: _('Subjects'),
        value: flattenContributors(metadata.subject || []),
        placeholder: _('Fiction, Science, History'),
      },
      {
        field: 'tags',
        label: _('Tags'),
        value: tags.join(', '),
        placeholder: _('Favorites, To Read'),
      },
    ],
  ];
  const fieldProps = { fieldSources, lockedFields, fieldErrors, onFieldChange, onToggleFieldLock };
  const getResetProps = (field: string) =>
    isMetadataFieldEdited(metadata, field) ? { onReset: () => onFieldReset(field) } : {};

  const handleSelectLocalImage = async () => {
    selectFiles({ type: 'covers', multiple: false }).then(async (result) => {
      if (result.error || result.files.length === 0) return;
      const selectedFile = result.files[0]!;
      if (selectedFile.path && appService) {
        const filePath = selectedFile.path;
        const imageUrl = await appService.getCachedImageUrl(filePath);
        onFieldChange('coverImageBlobUrl', undefined);
        onFieldChange('coverImageFile', filePath);
        onFieldChange('coverImageUrl', imageUrl);
        setNewCoverImageUrl(imageUrl);
      } else if (selectedFile.file) {
        const coverImageBlobUrl = URL.createObjectURL(selectedFile.file);
        onFieldChange('coverImageFile', undefined);
        onFieldChange('coverImageUrl', coverImageBlobUrl);
        onFieldChange('coverImageBlobUrl', coverImageBlobUrl);
        setNewCoverImageUrl(coverImageBlobUrl);
      }
    });
  };

  return (
    <div className='relative flex w-full flex-col gap-4'>
      {coverSearchOpen && (
        <CoverSearchDialog
          title={formatTitle(metadata.title)}
          author={formatAuthors(metadata.author)}
          onSelect={handleSearchImage}
          onClose={() => setCoverSearchOpen(false)}
        />
      )}
      {/* The cover column and the Title, Subtitle and Author box end level:
          the shorter one stretches, its buttons or rows spread out. */}
      <div className='flex gap-4'>
        <div className='cover-field flex w-[30%] max-w-32 shrink-0 flex-col justify-between gap-2'>
          <button
            className='aspect-[28/41] w-full shadow-md'
            onClick={!isCoverLocked ? handleSelectLocalImage : undefined}
          >
            <BookCover
              mode='list'
              showSpine={skeuomorphicCovers}
              book={{
                ...book,
                metadata: {
                  ...metadata,
                  coverImageUrl: newCoverImageUrl || metadata.coverImageUrl,
                },
                ...(newCoverImageUrl ? { coverImageUrl: newCoverImageUrl } : {}),
              }}
            />
          </button>
          <div className='grid grid-cols-2 gap-1'>
            <button
              onClick={handleSelectLocalImage}
              disabled={isCoverLocked}
              className={coverButtonStyles}
              title={_('Change cover image')}
              aria-label={_('Change cover image')}
            >
              <MdEdit className='h-4 w-4' />
            </button>
            <button
              type='button'
              aria-label={_('Search Book Covers')}
              title={_('Search Book Covers')}
              disabled={isCoverLocked}
              onClick={() => setCoverSearchOpen(true)}
              className={coverButtonStyles}
            >
              <MdOutlineSearch className='h-4 w-4' />
            </button>
            <button
              onClick={() => {
                setNewCoverImageUrl(emptyCoverImageUrl);
                onFieldChange('coverImageUrl', emptyCoverImageUrl);
                onFieldChange('coverImageFile', undefined);
                onFieldChange('coverImageBlobUrl', undefined);
              }}
              disabled={isCoverLocked}
              className={coverButtonStyles}
              title={_('Remove cover image')}
              aria-label={_('Remove cover image')}
            >
              <MdDelete className='h-4 w-4' />
            </button>
            <button
              onClick={() => onToggleFieldLock('coverImageUrl')}
              className={clsx(
                coverButtonStyles,
                // On: one step deeper, or inverted on e-ink, which forces
                // button and eink-bordered colors (hence the !).
                isCoverLocked && 'bg-base-300 eink:bg-base-content! eink:text-base-100!',
              )}
              title={isCoverLocked ? _('Unlock cover') : _('Lock cover')}
              aria-label={isCoverLocked ? _('Unlock cover') : _('Lock cover')}
            >
              {isCoverLocked ? <MdLock className='h-4 w-4' /> : <MdLockOpen className='h-4 w-4' />}
            </button>
          </div>
        </div>
        <BoxedList
          className='flex min-w-0 flex-1 flex-col'
          cardClassName='flex-1'
          innerClassName='flex flex-1 flex-col *:flex-1 *:justify-center'
        >
          {titleAuthorFields.map((props) => (
            <FormField
              key={props.field}
              {...props}
              {...fieldProps}
              {...getResetProps(props.field)}
            />
          ))}
        </BoxedList>
      </div>

      <div className='grid grid-cols-1 gap-4 sm:grid-cols-2'>
        {fieldGroups.map((group) => (
          <BoxedList key={group[0]!.field}>
            {group.map((props) => (
              <FormField
                key={props.field}
                {...props}
                {...fieldProps}
                {...getResetProps(props.field)}
              />
            ))}
          </BoxedList>
        ))}
      </div>

      <BoxedList>
        <FormField
          field='description'
          label={_('Description')}
          type='textarea'
          rows={4}
          value={metadata.description || ''}
          placeholder={_('Enter book description')}
          {...fieldProps}
          {...getResetProps('description')}
        />
      </BoxedList>

      <div className='mt-2 flex flex-wrap items-center gap-2'>
        <button
          onClick={onAutoRetrieve}
          disabled={searchLoading}
          className={clsx(coverButtonStyles, 'h-10 gap-2 px-4')}
          title={_('Auto-Retrieve Metadata')}
        >
          {searchLoading ? (
            <span className='loading loading-spinner h-4 w-4'></span>
          ) : (
            <MdOutlineSearch className='h-4 w-4' />
          )}
          <span className='sm:hidden'>{_('Auto')}</span>
          <span className='hidden sm:inline'>{_('Auto-Retrieve')}</span>
        </button>
        <div className='border-base-300 flex items-center gap-1 border-s ps-2'>
          <button
            onClick={onUnlockAll}
            disabled={!hasLockedFields}
            className={toolButtonStyles}
            title={_('Unlock all fields')}
          >
            <MdLockOpen className='h-4 w-4' />
            {_('Unlock All')}
          </button>
          <button
            onClick={onLockAll}
            disabled={allFieldsLocked}
            className={toolButtonStyles}
            title={_('Lock all fields')}
          >
            <MdLock className='h-4 w-4' />
            {_('Lock All')}
          </button>
        </div>
      </div>

      <div className='flex flex-wrap items-center justify-between gap-2'>
        <button onClick={onReset} className='btn btn-ghost'>
          {_('Reset')}
        </button>
        <div className='flex gap-2'>
          <button onClick={onCancel} className='btn btn-ghost'>
            {_('Cancel')}
          </button>
          <button
            onClick={onSave}
            disabled={fieldErrors && Object.keys(fieldErrors).length > 0}
            className='btn btn-contrast disabled:opacity-50'
          >
            {_('Save')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default BookDetailEdit;
