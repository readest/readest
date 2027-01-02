import clsx from 'clsx';
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';

import { Book } from '@/types/book';
import { getBookWithUpdatedMetadata } from '@/utils/book';
import { markMetadataEdits } from '@/utils/metadataEdits';
import { BookMetadata } from '@/libs/document';
import { useEnv } from '@/context/EnvContext';
import { useAuth } from '@/context/AuthContext';
import { useThemeStore } from '@/store/themeStore';
import { getRemoteBookSize } from '@/services/remoteBookSize';
import { useSettingsStore } from '@/store/settingsStore';
import { useTranslation } from '@/hooks/useTranslation';
import { useMetadataEdit } from './useMetadataEdit';
import { DeleteAction } from '@/types/system';
import { eventDispatcher } from '@/utils/event';
import { navigateToLogin } from '@/utils/nav';
import { isAbsOfflineCapable } from '@/utils/audiobook';
import { isWebAppPlatform } from '@/services/environment';
import {
  getActiveFileSyncBackends,
  isReadestCloudStorageActive,
} from '@/services/sync/cloudSyncProvider';
import DeleteConfirmAlert from '@/components/DeleteConfirmAlert';
import Dialog from '@/components/Dialog';
import BookDetailView, { type MetadataValueType } from './BookDetailView';
import BookDetailEdit from './BookDetailEdit';
import SourceSelector from './SourceSelector';
import BookDetailPanel, { BookDetailHeader } from './BookDetailPanel';
import Spinner from '../Spinner';

export interface BookDetailModalProps {
  book: Book;
  isOpen: boolean;
  onClose: () => void;
  /** Render in the library's pinned sidebar instead of a dialog (#7908). */
  isPinned?: boolean;
  /** The sidebar's panel the pinned details render into. */
  panel?: HTMLElement | null;
  /**
   * Offers the pin in the title bar; left out where Book Details can't pin.
   * Gets the book being edited, which unpinning keeps on screen.
   */
  onTogglePin?: (keep?: Book) => void;
  /** An edit begins: the library picks its book, so the edit outlasts a change of shelf or window. */
  onEditMetadata?: (book: Book) => void;
  onPreview?: (book: Book) => void;
  handleBookDownload?: (book: Book, options?: { redownload?: boolean; queued?: boolean }) => void;
  handleBookUpload?: (book: Book) => void;
  handleBookDelete?: (book: Book) => void;
  handleBookDeleteCloudBackup?: (book: Book) => void;
  handleBookDeleteLocalCopy?: (book: Book) => void;
  handleBookPurge?: (book: Book) => void;
  handleBookMetadataUpdate?: (
    book: Book,
    updatedMetadata: BookMetadata,
    tags: string[],
  ) => void | Promise<void>;
  handleBookOfflineDownload?: (book: Book) => void;
  offlinePremiumLabel?: string;
  onMetadataValueClick?: (type: MetadataValueType, value: string) => void;
}

// Purge is no longer a standalone menu action — it is an opt-in toggle on the
// standard ('both') delete confirmation, so the menu only triggers these three.
type DeleteMenuAction = Exclude<DeleteAction, 'purge'>;

interface DeleteConfig {
  title: string;
  message: string;
  handler?: (book: Book) => void;
  showPurgeToggle?: boolean;
}

const BookDetailModal: React.FC<BookDetailModalProps> = ({
  book,
  isOpen,
  onClose,
  isPinned = false,
  panel,
  onTogglePin,
  onEditMetadata,
  onPreview,
  handleBookDownload,
  handleBookUpload,
  handleBookDelete,
  handleBookDeleteCloudBackup,
  handleBookDeleteLocalCopy,
  handleBookPurge,
  handleBookMetadataUpdate,
  handleBookOfflineDownload,
  offlinePremiumLabel,
  onMetadataValueClick,
}) => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const { user } = useAuth();
  const router = useRouter();
  const { settings } = useSettingsStore();
  const { safeAreaInsets } = useThemeStore();
  const [activeDeleteAction, setActiveDeleteAction] = useState<DeleteMenuAction | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [bookMeta, setBookMeta] = useState<BookMetadata | null>(null);
  const [bookTags, setBookTags] = useState<string[]>(book.tags ?? []);
  const [fileSize, setFileSize] = useState<number | null>(null);
  const [remoteFileSize, setRemoteFileSize] = useState<number | null>(null);
  // The parent owns the `book` prop and does not re-pass it after a metadata
  // save, so the details view tracks the saved book locally to refresh its
  // cover/title/author immediately (otherwise it shows the stale prop).
  const [displayBook, setDisplayBook] = useState<Book>(book);
  const bookHashRef = useRef(book.hash);

  // Initialize metadata edit hook
  const {
    editedMeta,
    editedTags,
    fieldSources,
    lockedFields,
    fieldErrors,
    searchLoading,
    showSourceSelection,
    availableSources,
    handleFieldChange,
    handleFieldReset,
    handleToggleFieldLock,
    handleLockAll,
    handleUnlockAll,
    handleAutoRetrieve,
    handleSourceSelection,
    handleCloseSourceSelection,
    resetToOriginal,
  } = useMetadataEdit(bookMeta, bookTags);

  const deleteConfigs: Record<DeleteMenuAction, DeleteConfig> = {
    both: {
      title: _('Confirm Deletion'),
      message: _('Are you sure to delete the selected book?'),
      handler: handleBookDelete,
      showPurgeToggle: !!handleBookPurge,
    },
    cloud: {
      title: _('Confirm Deletion'),
      message: _('Are you sure to delete the cloud backup of the selected book?'),
      handler: handleBookDeleteCloudBackup,
    },
    local: {
      title: _('Confirm Deletion'),
      message: _('Are you sure to delete the local copy of the selected book?'),
      handler: handleBookDeleteLocalCopy,
    },
  };

  // Export and Share need a file on this device; for a book that is elsewhere, only tell its size.
  const loadFileSize = async () => {
    const appService = await envConfig.getAppService();
    const size = await appService.getBookFileSize(book);
    setFileSize(size);
    setRemoteFileSize(null);
    if (size !== null) return;
    const remoteSize = await getRemoteBookSize(envConfig, book, !!user);
    if (bookHashRef.current === book.hash) setRemoteFileSize(remoteSize);
  };

  useEffect(() => {
    const fetchBookDetails = async () => {
      const appService = await envConfig.getAppService();
      try {
        let details = book.metadata || null;
        if (!details && book.downloadedAt) {
          details = await appService.fetchBookDetails(book);
        }
        setBookMeta(details);
        await loadFileSize();
      } finally {
      }
    };
    fetchBookDetails();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book]);

  useEffect(() => {
    bookHashRef.current = book.hash;
    setDisplayBook(book);
    setBookTags(book.tags ?? []);
  }, [book]);

  const handleClose = () => {
    setBookMeta(null);
    setEditMode(false);
    setActiveDeleteAction(null);
    onClose();
  };

  // Pinned beside the shelf, the details stay while an action runs on the
  // book; only a delete takes them away.
  const dismiss = () => {
    if (!isPinned) handleClose();
  };

  const handleEditMetadata = () => {
    setEditMode(true);
    onEditMetadata?.(book);
  };

  // Pinned, the panel stays as a local copy comes or goes: read what Export and Share can use.
  const refreshFileSize = async () => {
    if (isPinned) await loadFileSize();
  };

  const handleCancelEdit = () => {
    resetToOriginal();
    setEditMode(false);
  };

  const handleSaveMetadata = () => {
    if (editedMeta && bookMeta && handleBookMetadataUpdate) {
      // The edit field keeps empty segments while typing; drop them and
      // dedupe on save.
      const savedTags = [...new Set(editedTags.map((tag) => tag.trim()).filter(Boolean))];
      const savedMeta = markMetadataEdits(bookMeta, editedMeta);
      setBookMeta({ ...savedMeta });
      setBookTags(savedTags);
      // Capture the updated book before handleBookMetadataUpdate clears the
      // temporary cover fields on savedMeta, so the view refreshes its cover.
      setDisplayBook(getBookWithUpdatedMetadata(displayBook, { ...savedMeta }, savedTags));
      handleBookMetadataUpdate(book, savedMeta, savedTags);
      setEditMode(false);
    }
  };

  const handleRefreshMetadata = async () => {
    if (!appService || !handleBookMetadataUpdate || fileSize === null || isLoading) return;
    setIsLoading(true);
    try {
      const refreshed = { ...displayBook };
      if (!(await appService.refreshBookMetadata(refreshed)) || !refreshed.metadata) {
        throw new Error('No metadata found in the book file');
      }
      const metadata = refreshed.metadata;
      await handleBookMetadataUpdate(book, { ...metadata }, bookTags);
      // The modal may have moved to another book while the file was read.
      if (bookHashRef.current !== book.hash) return;
      setBookMeta(metadata);
      setDisplayBook(getBookWithUpdatedMetadata(displayBook, metadata, bookTags));
    } catch (error) {
      console.error('Failed to refresh metadata:', error);
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message: _('Failed to refresh metadata'),
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleRefreshCover = async () => {
    if (!appService || !handleBookMetadataUpdate || !bookMeta || fileSize === null || isLoading)
      return;
    setIsLoading(true);
    try {
      const cover = await appService.extractBookCover(displayBook);
      if (!cover) throw new Error('No cover found in the book file');
      // Pass the cover to the save the way the edit view passes a picked one.
      let coverFields: Partial<BookMetadata>;
      if (appService.appPlatform === 'tauri') {
        const filename = `cover-refresh-${crypto.randomUUID()}`;
        await appService.writeFile(filename, 'Cache', await cover.arrayBuffer());
        const filePath = await appService.resolveFilePath(filename, 'Cache');
        const imageUrl = await appService.getImageURL(filePath);
        coverFields = { coverImageUrl: imageUrl, coverImageFile: filePath };
      } else {
        const blobUrl = URL.createObjectURL(cover);
        coverFields = { coverImageUrl: blobUrl, coverImageBlobUrl: blobUrl };
      }
      const metadata = { ...bookMeta, ...coverFields };
      // The save clears the cover fields on `metadata`, so the view keeps a copy.
      const updatedBook = getBookWithUpdatedMetadata(displayBook, { ...metadata }, bookTags);
      await handleBookMetadataUpdate(book, metadata, bookTags);
      if (bookHashRef.current !== book.hash) return;
      // Edit starts from the saved metadata, not a cover edit from before the refresh.
      setBookMeta(metadata);
      setDisplayBook(updatedBook);
    } catch (error) {
      console.error('Failed to refresh cover:', error);
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message: _('Failed to refresh cover'),
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleDeleteAction = (action: DeleteMenuAction) => {
    setActiveDeleteAction(action);
  };

  const confirmDeleteAction = async (purgeData: boolean) => {
    if (!activeDeleteAction) return;

    const config = deleteConfigs[activeDeleteAction];
    // Pinned, the details stay: a book deleted from the shelf gives way to the
    // shelf's first (BookDetails), and one still on it keeps its metadata.
    if (isPinned) setActiveDeleteAction(null);
    else handleClose();

    // The standard "Cloud & Device" delete escalates to a full purge when the
    // user opts in via the confirmation toggle. The cloud-only / device-only
    // variants keep the library entry, so purging reading data does not apply.
    if (activeDeleteAction === 'both' && purgeData && handleBookPurge) {
      handleBookPurge(book);
    } else if (config.handler) {
      await config.handler(book);
      await refreshFileSize();
    }
  };

  const cancelDeleteAction = () => {
    setActiveDeleteAction(null);
  };

  const handleDelete = () => handleDeleteAction('both');
  const handleDeleteCloudBackup = () => handleDeleteAction('cloud');
  const handleDeleteLocalCopy = () => handleDeleteAction('local');

  const handleShare = () => {
    // Close this modal first, then hand off to the share dialog hosted by
    // Bookshelf (it owns the login gate + ShareBookDialog). Mirrors how the
    // bookshelf context menu dispatches the same event.
    dismiss();
    eventDispatcher.dispatch('show-share-dialog', { book });
  };

  const handleBookExport = async () => {
    setIsLoading(true);
    setTimeout(async () => {
      // A book file that went missing after the details opened throws here.
      const success = await appService?.exportBook(book).catch((error) => {
        console.error('Failed to export the book:', error);
        return false;
      });
      setIsLoading(false);
      if (!isWebAppPlatform()) {
        eventDispatcher.dispatch('toast', {
          type: success ? 'info' : 'error',
          message: success ? _('Book exported successfully.') : _('Failed to export the book.'),
        });
      }
    }, 0);
  };

  const handleRedownload = async () => {
    dismiss();
    if (handleBookDownload) {
      await handleBookDownload(book, { redownload: true, queued: false });
      await refreshFileSize();
    }
  };

  const handleOfflineDownload = () => {
    dismiss();
    handleBookOfflineDownload?.(book);
  };

  const handleReupload = async () => {
    dismiss();
    // As the Upload button under a book's title did: on a phone this is now
    // the only Upload, and a signed-out upload to Readest Cloud would only
    // fail. A file backend (WebDAV on a self-hosted build) needs no account.
    if (
      !user &&
      isReadestCloudStorageActive(settings) &&
      getActiveFileSyncBackends(settings).length === 0
    ) {
      navigateToLogin(router);
      return;
    }
    if (handleBookUpload) {
      handleBookUpload(book);
    }
  };

  // Sharing uploads the book to the Readest backend and mints a public link, so
  // it needs a signed-in user and a resolvable on-disk file. `fileSize` is only
  // non-null when getBookFileSize could actually open the local file.
  const shareEnabled = !!user && fileSize !== null;

  const currentDeleteConfig = activeDeleteAction ? deleteConfigs[activeDeleteAction] : null;

  const title = editMode ? _('Edit Metadata') : _('Book Details');
  // Unpinned, an edit in progress stays on screen: it moves into the dialog.
  const togglePin = onTogglePin && (() => onTogglePin(editMode ? book : undefined));

  const content = (
    <div className='flex w-full select-text items-start justify-center'>
      {editMode && bookMeta ? (
        <BookDetailEdit
          book={book}
          metadata={editedMeta}
          tags={editedTags}
          fieldSources={fieldSources}
          lockedFields={lockedFields}
          fieldErrors={fieldErrors}
          searchLoading={searchLoading}
          onFieldChange={handleFieldChange}
          onFieldReset={handleFieldReset}
          onToggleFieldLock={handleToggleFieldLock}
          onAutoRetrieve={handleAutoRetrieve}
          onLockAll={handleLockAll}
          onUnlockAll={handleUnlockAll}
          onCancel={handleCancelEdit}
          onReset={resetToOriginal}
          onSave={handleSaveMetadata}
        />
      ) : (
        <BookDetailView
          book={displayBook}
          metadata={bookMeta}
          fileSize={fileSize}
          remoteFileSize={remoteFileSize}
          shareEnabled={shareEnabled}
          onEdit={handleBookMetadataUpdate ? handleEditMetadata : undefined}
          onRefreshMetadata={
            handleBookMetadataUpdate && appService && !isLoading ? handleRefreshMetadata : undefined
          }
          onRefreshCover={
            handleBookMetadataUpdate && appService && bookMeta && !isLoading
              ? handleRefreshCover
              : undefined
          }
          onDelete={handleBookDelete ? handleDelete : undefined}
          onDeleteCloudBackup={handleBookDeleteCloudBackup ? handleDeleteCloudBackup : undefined}
          onDeleteLocalCopy={handleBookDeleteLocalCopy ? handleDeleteLocalCopy : undefined}
          onPreview={onPreview ? () => onPreview(displayBook) : undefined}
          onDownload={handleBookDownload ? handleRedownload : undefined}
          onUpload={handleBookUpload ? handleReupload : undefined}
          onShare={handleShare}
          onExport={handleBookExport}
          onDownloadOffline={
            handleBookOfflineDownload && isAbsOfflineCapable(book)
              ? handleOfflineDownload
              : undefined
          }
          offlinePremiumLabel={offlinePremiumLabel}
          onMetadataValueClick={onMetadataValueClick}
        />
      )}
    </div>
  );

  const overlays = (
    <>
      {/* Source Selection Modal */}
      {showSourceSelection && (
        <SourceSelector
          sources={availableSources}
          isOpen={showSourceSelection}
          onSelect={handleSourceSelection}
          onClose={handleCloseSourceSelection}
        />
      )}

      {isLoading && (
        <div className='fixed inset-0 z-50 flex items-center justify-center'>
          <Spinner loading />
        </div>
      )}

      {activeDeleteAction && currentDeleteConfig && (
        <div
          className={clsx('fixed bottom-0 left-0 right-0 z-50 flex justify-center')}
          style={{
            paddingBottom: `${(safeAreaInsets?.bottom || 0) + 16}px`,
          }}
        >
          <DeleteConfirmAlert
            title={currentDeleteConfig.title}
            message={currentDeleteConfig.message}
            showPurgeToggle={currentDeleteConfig.showPurgeToggle}
            onCancel={cancelDeleteAction}
            onConfirm={confirmDeleteAction}
          />
        </div>
      )}
    </>
  );

  if (isPinned) {
    if (!panel) return null;
    return createPortal(
      <>
        <BookDetailPanel title={title} onTogglePin={togglePin}>
          {content}
        </BookDetailPanel>
        {overlays}
      </>,
      panel,
    );
  }

  return (
    <div className='fixed inset-0 z-50 flex items-center justify-center'>
      <Dialog
        title={title}
        isOpen={isOpen}
        onClose={handleClose}
        header={
          onTogglePin ? (
            <BookDetailHeader
              title={title}
              isPinned={false}
              onTogglePin={togglePin}
              onClose={handleClose}
            />
          ) : undefined
        }
        boxClassName={clsx(
          editMode ? 'sm:min-w-[600px] sm:max-w-[600px]' : 'sm:min-w-[480px] sm:max-w-[480px]',
          'sm:h-auto sm:max-h-[90%]',
        )}
        contentClassName='px-6! py-4!'
      >
        {content}
      </Dialog>
      {overlays}
    </div>
  );
};

export default BookDetailModal;
