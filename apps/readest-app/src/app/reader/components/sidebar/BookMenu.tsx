import clsx from 'clsx';
import React from 'react';

import { MdCheck } from 'react-icons/md';
import { BookCoverImage } from '@/components/BookCoverImage';
import { useEnv } from '@/context/EnvContext';
import { useBookDataStore, useBookData, useBookConfig } from '@/store/bookDataStore';
import { useReaderStore } from '@/store/readerStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useSidebarStore } from '@/store/sidebarStore';
import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import { useParallelViewStore } from '@/store/parallelViewStore';
import { isWebAppPlatform } from '@/services/environment';
import { eventDispatcher } from '@/utils/event';
import { canPairAudiobook } from '@/utils/audiobook';
import { DOWNLOAD_READEST_URL } from '@/services/constants';
import { getChapterSeries } from '@/services/anilist';
import { isMissingInGrimmory } from '@/services/grimmory/bookMatch';
import { grimmoryAccountKey, grimmoryConnection } from '@/services/grimmory/GrimmoryClient';
import { saveViewSettings } from '@/helpers/settings';
import { setProofreadRulesVisibility } from '@/app/reader/components/ProofreadRules';
import { setAboutDialogVisible } from '@/components/AboutWindow';
import useBooksManager from '../../hooks/useBooksManager';
import { openBookDetails } from '../../utils/bookDetails';
import MenuItem from '@/components/MenuItem';
import Menu from '@/components/Menu';

interface BookMenuProps {
  menuClassName?: string;
  // Offered while the sidebar hides its book card on a short window (#8351).
  showBookDetails?: boolean;
  setIsDropdownOpen?: (isOpen: boolean) => void;
}

const BookMenu: React.FC<BookMenuProps> = ({
  menuClassName,
  showBookDetails,
  setIsDropdownOpen,
}) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const { settings } = useSettingsStore();
  const { bookKeys, recreateViewer, getViewSettings, getProgress } = useReaderStore();
  const { getVisibleLibrary } = useLibraryStore();
  const { openParallelView } = useBooksManager();
  const { sideBarBookKey } = useSidebarStore();
  const getConfig = useBookDataStore((s) => s.getConfig);
  const { parallelViews, setParallel, unsetParallel } = useParallelViewStore();
  const viewSettings = getViewSettings(sideBarBookKey!);
  const bookData = useBookData(sideBarBookKey);
  const bookConfig = useBookConfig(sideBarBookKey);
  const showPairAudiobook = canPairAudiobook(bookData);
  const showTOCThumbnails = viewSettings?.showTOCThumbnails ?? true;

  const [isSortedTOC, setIsSortedTOC] = React.useState(viewSettings?.sortedTOC || false);

  // Used purely to grey out "Clear Annotations" when there's nothing to
  // clear. The actual delete + confirm dialog lives in Annotator (which
  // outlives this dropdown menu, so the dialog isn't unmounted along
  // with the menu when the user clicks the entry).
  const annotationsToClear = React.useMemo(() => {
    if (!sideBarBookKey) return 0;
    const cfg = getConfig(sideBarBookKey);
    if (!cfg?.booknotes) return 0;
    return cfg.booknotes.filter((n) => n.type === 'annotation' && !n.deletedAt).length;
  }, [sideBarBookKey, getConfig]);

  const handleParallelView = (id: string) => {
    openParallelView(id);
    setIsDropdownOpen?.(false);
  };
  const handleReloadPage = () => {
    window.location.reload();
    setIsDropdownOpen?.(false);
  };
  const handleShowBookDetails = () => {
    if (bookData?.book) openBookDetails(bookData.book);
    setIsDropdownOpen?.(false);
  };
  const showAboutReadest = () => {
    setAboutDialogVisible(true);
    setIsDropdownOpen?.(false);
  };
  const downloadReadest = () => {
    window.open(DOWNLOAD_READEST_URL, '_blank');
    setIsDropdownOpen?.(false);
  };
  const handleExportAnnotations = () => {
    eventDispatcher.dispatch('export-annotations', { bookKey: sideBarBookKey });
    setIsDropdownOpen?.(false);
  };
  const handleImportAnnotations = () => {
    eventDispatcher.dispatch('import-annotations', { bookKey: sideBarBookKey });
    setIsDropdownOpen?.(false);
  };
  const handleToggleSortTOC = () => {
    setIsSortedTOC((prev) => !prev);
    setIsDropdownOpen?.(false);
    if (sideBarBookKey) {
      saveViewSettings(envConfig, sideBarBookKey, 'sortedTOC', !isSortedTOC, true, false).then(
        () => {
          recreateViewer(envConfig, sideBarBookKey);
        },
      );
    }
  };
  const handleToggleTOCThumbnails = () => {
    setIsDropdownOpen?.(false);
    if (sideBarBookKey) {
      saveViewSettings(
        envConfig,
        sideBarBookKey,
        'showTOCThumbnails',
        !showTOCThumbnails,
        true,
        false,
      );
    }
  };
  // Keep the books on the sections they are on now (#4991).
  const handleSetParallel = () => {
    const sections: Record<string, number> = {};
    for (const key of bookKeys) {
      const section = getProgress(key)?.section?.current;
      if (section !== undefined) sections[key] = section;
    }
    setParallel(bookKeys, sections);
    setIsDropdownOpen?.(false);
  };
  const handleUnsetParallel = () => {
    unsetParallel(bookKeys);
    setIsDropdownOpen?.(false);
  };
  const showProofreadRulesWindow = () => {
    setProofreadRulesVisibility(true);
    setIsDropdownOpen?.(false);
  };
  // `provider` addresses one sync backend: KOSync, BookOrbit and Grimmory sync
  // progress through the same hook and would otherwise all answer.
  type ProgressProvider = 'kosync' | 'bookorbit' | 'grimmory';
  const handlePullKOSync = (provider: ProgressProvider) => () => {
    eventDispatcher.dispatch('pull-kosync', { bookKey: sideBarBookKey, provider });
    setIsDropdownOpen?.(false);
  };
  const handlePushKOSync = (provider: ProgressProvider) => () => {
    eventDispatcher.dispatch('push-kosync', { bookKey: sideBarBookKey, provider });
    setIsDropdownOpen?.(false);
  };
  const handlePushReadwise = () => {
    eventDispatcher.dispatch('readwise-push-all', { bookKey: sideBarBookKey });
    setIsDropdownOpen?.(false);
  };
  const handlePushNotion = () => {
    eventDispatcher.dispatch('notion-push-all', { bookKey: sideBarBookKey });
    setIsDropdownOpen?.(false);
  };
  const handlePushObsidian = () => {
    eventDispatcher.dispatch('obsidian-push-all', { bookKey: sideBarBookKey });
    setIsDropdownOpen?.(false);
  };
  const handlePushHardcoverNotes = () => {
    eventDispatcher.dispatch('hardcover-push-notes', { bookKey: sideBarBookKey });
    setIsDropdownOpen?.(false);
  };
  const handlePushHardcoverProgress = () => {
    eventDispatcher.dispatch('hardcover-push-progress', { bookKey: sideBarBookKey });
    setIsDropdownOpen?.(false);
  };
  const handlePullHardcoverProgress = () => {
    eventDispatcher.dispatch('hardcover-pull-progress', { bookKey: sideBarBookKey });
    setIsDropdownOpen?.(false);
  };
  // Hosted by ReaderContent (like the audiobook dialog) so the picker
  // outlives this dropdown.
  const handleLinkHardcoverBook = () => {
    eventDispatcher.dispatch('hardcover-link-book', { bookKey: sideBarBookKey });
    setIsDropdownOpen?.(false);
  };
  const hardcoverLink = bookConfig?.hardcover;
  const handlePushPageboundProgress = () => {
    eventDispatcher.dispatch('pagebound-push-progress', { bookKey: sideBarBookKey });
    setIsDropdownOpen?.(false);
  };
  const handleLinkPageboundBook = () => {
    eventDispatcher.dispatch('pagebound-link-book', { bookKey: sideBarBookKey });
    setIsDropdownOpen?.(false);
  };
  const pageboundLink = bookConfig?.pagebound;
  const pageboundEnabled = !!(settings.pagebound?.enabled && settings.pagebound.refreshToken);
  const handlePushNeoDBProgress = () => {
    eventDispatcher.dispatch('neodb-push-progress', { bookKey: sideBarBookKey });
    setIsDropdownOpen?.(false);
  };
  const handlePushNeoDBNotes = () => {
    eventDispatcher.dispatch('neodb-push-notes', { bookKey: sideBarBookKey });
    setIsDropdownOpen?.(false);
  };
  const handleLinkNeoDBBook = () => {
    eventDispatcher.dispatch('neodb-link-book', { bookKey: sideBarBookKey });
    setIsDropdownOpen?.(false);
  };
  const neodbEnabled = !!(settings.neodb?.enabled && settings.neodb.accessToken);
  const neodbLink =
    bookConfig?.neodb?.server === settings.neodb?.server ? bookConfig?.neodb : undefined;
  const handlePushAniListProgress = () => {
    eventDispatcher.dispatch('anilist-push-progress', { bookKey: sideBarBookKey });
    setIsDropdownOpen?.(false);
  };
  const handleLinkAniListSeries = () => {
    eventDispatcher.dispatch('anilist-link-series', { bookKey: sideBarBookKey });
    setIsDropdownOpen?.(false);
  };
  const anilistEnabled = !!(settings.anilist?.enabled && settings.anilist.accessToken);
  const anilistSeries =
    anilistEnabled && bookData?.book ? getChapterSeries(bookData.book) : undefined;
  const anilistLink = anilistSeries ? settings.anilist.series[anilistSeries] : undefined;
  const obsidianEnabled = !!(settings.obsidian?.enabled && settings.obsidian.folder);
  const bookOrbitProgressSync =
    settings.bookorbit.enabled && settings.bookorbit.syncProgress && !!settings.bookorbit.userkey;
  const grimmoryProgressSync = settings.grimmory.enabled && settings.grimmory.syncProgress;
  const grimmoryAccount = settings.grimmory.enabled && grimmoryConnection(settings.grimmory);
  const canUploadToGrimmory =
    !!grimmoryAccount &&
    !!bookData?.book &&
    !!bookData.file &&
    isMissingInGrimmory(grimmoryAccountKey(grimmoryAccount), bookData.book.hash);
  // Hosted by ReaderContent, as the picker outlives this dropdown.
  const handleUploadToGrimmory = () => {
    eventDispatcher.dispatch('grimmory-upload-book', { bookKey: sideBarBookKey });
    setIsDropdownOpen?.(false);
  };
  // Routed through Annotator (per-book, long-lived) so that the
  // confirmation dialog isn't unmounted with the dropdown menu.
  const handleClearAnnotations = () => {
    eventDispatcher.dispatch('clear-annotations', { bookKey: sideBarBookKey });
    setIsDropdownOpen?.(false);
  };
  const handleManageAudiobook = () => {
    eventDispatcher.dispatch('manage-audiobook', { bookKey: sideBarBookKey });
    setIsDropdownOpen?.(false);
  };

  return (
    <Menu
      className={clsx('book-menu dropdown-content z-20 shadow-2xl', menuClassName)}
      onCancel={() => setIsDropdownOpen?.(false)}
    >
      {showBookDetails && (
        <>
          <MenuItem label={_('Book Details')} onClick={handleShowBookDetails} />
          <hr aria-hidden='true' className='border-base-200 my-1' />
        </>
      )}
      <MenuItem
        label={_('Parallel Read')}
        buttonClass={bookKeys.length > 1 ? 'lg:tooltip lg:tooltip-bottom' : ''}
        tooltip={parallelViews.length > 0 ? _('Disable') : _('Enable')}
        Icon={parallelViews.length > 0 && bookKeys.length > 1 ? MdCheck : undefined}
      >
        <ul className='max-h-60 overflow-y-auto'>
          {getVisibleLibrary()
            .filter((book) => !!book.downloadedAt)
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .slice(0, 20)
            .map((book) => (
              <MenuItem
                key={book.hash}
                Icon={
                  <BookCoverImage
                    book={book}
                    alt={book.title}
                    width={56}
                    height={80}
                    className='aspect-auto max-h-8 max-w-4 rounded-xs shadow-md'
                  />
                }
                label={book.title}
                labelClass='max-w-36'
                onClick={() => handleParallelView(book.hash)}
              />
            ))}
        </ul>
      </MenuItem>
      {bookKeys.length > 1 &&
        (parallelViews.length > 0 ? (
          <MenuItem label={_('Exit Parallel Sync')} onClick={handleUnsetParallel} />
        ) : (
          <MenuItem label={_('Enter Parallel Sync')} onClick={handleSetParallel} />
        ))}
      {(settings.kosync.enabled ||
        bookOrbitProgressSync ||
        grimmoryProgressSync ||
        canUploadToGrimmory ||
        settings.readwise.enabled ||
        settings.hardcover.enabled ||
        pageboundEnabled ||
        neodbEnabled ||
        anilistSeries ||
        obsidianEnabled ||
        (settings.notion.enabled && settings.notion.accessToken && settings.notion.databaseId)) && (
        <hr aria-hidden='true' className='border-base-200 my-1' />
      )}
      {settings.kosync.enabled && (
        <MenuItem label={_('KOReader Sync')} detailsOpen={false} buttonClass='py-2'>
          <ul className='flex flex-col ps-1'>
            <MenuItem label={_('Push Progress')} noIcon onClick={handlePushKOSync('kosync')} />
            <MenuItem label={_('Pull Progress')} noIcon onClick={handlePullKOSync('kosync')} />
          </ul>
        </MenuItem>
      )}
      {bookOrbitProgressSync && (
        <MenuItem label={_('BookOrbit Sync')} detailsOpen={false} buttonClass='py-2'>
          <ul className='flex flex-col ps-1'>
            <MenuItem label={_('Push Progress')} noIcon onClick={handlePushKOSync('bookorbit')} />
            <MenuItem label={_('Pull Progress')} noIcon onClick={handlePullKOSync('bookorbit')} />
          </ul>
        </MenuItem>
      )}
      {(grimmoryProgressSync || canUploadToGrimmory) && (
        <MenuItem label={_('Grimmory Sync')} detailsOpen={false} buttonClass='py-2'>
          <ul className='flex flex-col ps-1'>
            {grimmoryProgressSync && (
              <>
                <MenuItem
                  label={_('Push Progress')}
                  noIcon
                  onClick={handlePushKOSync('grimmory')}
                />
                <MenuItem
                  label={_('Pull Progress')}
                  noIcon
                  onClick={handlePullKOSync('grimmory')}
                />
              </>
            )}
            {canUploadToGrimmory && (
              <MenuItem label={_('Upload Book')} noIcon onClick={handleUploadToGrimmory} />
            )}
          </ul>
        </MenuItem>
      )}
      {settings.readwise.enabled && (
        <MenuItem label={_('Readwise Sync')} detailsOpen={false} buttonClass='py-2'>
          <ul className='flex flex-col ps-1'>
            <MenuItem label={_('Push Highlights')} noIcon onClick={handlePushReadwise} />
          </ul>
        </MenuItem>
      )}
      {settings.notion.enabled && settings.notion.accessToken && settings.notion.databaseId && (
        <MenuItem label={_('Notion Sync')} detailsOpen={false} buttonClass='py-2'>
          <ul className='flex flex-col ps-1'>
            <MenuItem label={_('Push Notes')} noIcon onClick={handlePushNotion} />
          </ul>
        </MenuItem>
      )}
      {obsidianEnabled && (
        <MenuItem label={_('Obsidian Sync')} detailsOpen={false} buttonClass='py-2'>
          <ul className='flex flex-col ps-1'>
            <MenuItem label={_('Push Notes')} noIcon onClick={handlePushObsidian} />
          </ul>
        </MenuItem>
      )}
      {settings.hardcover.enabled && (
        <MenuItem label={_('Hardcover Sync')} detailsOpen={false} buttonClass='py-2'>
          <ul className='flex flex-col ps-1'>
            <MenuItem label={_('Push Progress')} noIcon onClick={handlePushHardcoverProgress} />
            <MenuItem label={_('Pull Progress')} noIcon onClick={handlePullHardcoverProgress} />
            <MenuItem label={_('Push Notes')} noIcon onClick={handlePushHardcoverNotes} />
            <MenuItem
              label={_('Link Book')}
              description={hardcoverLink?.title}
              noIcon
              onClick={handleLinkHardcoverBook}
            />
          </ul>
        </MenuItem>
      )}
      {pageboundEnabled && (
        <MenuItem label={_('Pagebound Sync')} detailsOpen={false} buttonClass='py-2'>
          <ul className='flex flex-col ps-1'>
            <MenuItem label={_('Push Progress')} noIcon onClick={handlePushPageboundProgress} />
            <MenuItem
              label={_('Link Book')}
              description={pageboundLink?.title}
              noIcon
              onClick={handleLinkPageboundBook}
            />
          </ul>
        </MenuItem>
      )}
      {neodbEnabled && (
        <MenuItem label={_('NeoDB Sync')} detailsOpen={false} buttonClass='py-2'>
          <ul className='flex flex-col ps-1'>
            <MenuItem label={_('Push Progress')} noIcon onClick={handlePushNeoDBProgress} />
            <MenuItem label={_('Push Notes')} noIcon onClick={handlePushNeoDBNotes} />
            <MenuItem
              label={_('Link Book')}
              description={neodbLink?.title}
              noIcon
              onClick={handleLinkNeoDBBook}
            />
          </ul>
        </MenuItem>
      )}
      {anilistSeries && (
        <MenuItem label={_('AniList Sync')} detailsOpen={false} buttonClass='py-2'>
          <ul className='flex flex-col ps-1'>
            {anilistLink && (
              <MenuItem label={_('Push Progress')} noIcon onClick={handlePushAniListProgress} />
            )}
            <MenuItem
              label={_('Link Series')}
              description={anilistLink?.title}
              noIcon
              onClick={handleLinkAniListSeries}
            />
          </ul>
        </MenuItem>
      )}
      <hr aria-hidden='true' className='border-base-200 my-1' />
      <MenuItem label={_('Proofread')} onClick={showProofreadRulesWindow} />
      {showPairAudiobook && (
        <MenuItem
          label={bookConfig?.audiobook ? _('Manage Audiobook') : _('Pair Audiobook')}
          onClick={handleManageAudiobook}
        />
      )}
      <hr aria-hidden='true' className='border-base-200 my-1' />
      <MenuItem label={_('Export Annotations')} onClick={handleExportAnnotations} />
      <MenuItem label={_('Import Annotations')} onClick={handleImportAnnotations} />
      <MenuItem
        label={_('Clear Annotations')}
        disabled={annotationsToClear === 0}
        onClick={handleClearAnnotations}
      />
      <MenuItem
        label={_('Sort TOC by Page')}
        Icon={isSortedTOC ? MdCheck : undefined}
        onClick={handleToggleSortTOC}
      />
      {bookData?.bookDoc?.getPageThumbnail && (
        <MenuItem
          label={_('Show Page Thumbnails')}
          Icon={showTOCThumbnails ? MdCheck : undefined}
          onClick={handleToggleTOCThumbnails}
        />
      )}
      <MenuItem label={_('Reload Page')} shortcut='Shift+R' onClick={handleReloadPage} />
      <hr aria-hidden='true' className='border-base-200 my-1' />
      {isWebAppPlatform() && <MenuItem label={_('Download Readest')} onClick={downloadReadest} />}
      <MenuItem label={_('About Readest')} onClick={showAboutReadest} />
    </Menu>
  );
};

export default BookMenu;
