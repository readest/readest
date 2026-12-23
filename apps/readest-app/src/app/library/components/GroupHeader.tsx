import React, { useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { MdArrowBack } from 'react-icons/md';
import { useEnv } from '@/context/EnvContext';
import { useKeyDownActions } from '@/hooks/useKeyDownActions';
import { useTranslation } from '@/hooks/useTranslation';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import { isAbsBookOrphaned, useABSServerStore } from '@/store/absServerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { navigateToLibrary } from '@/utils/nav';
import { formatLanguage, seriesLabel } from '@/utils/book';
import { comicReleaseKind } from '@/utils/comicFilename';
import { seriesProgress } from '@/utils/series';
import type { Book } from '@/types/book';
import { LibraryGroupByType } from '@/types/settings';
import ChapterTracker from './ChapterTracker';
import SeriesOffline from './SeriesOffline';

interface GroupHeaderProps {
  groupBy: LibraryGroupByType;
  groupName: string;
  /** True when `groupName` is an i18n key (status groups) rather than user text. */
  localized?: boolean;
  /** The Calibre column's own name when grouping by one; user text, never translated. */
  columnName?: string;
  /** A series' books. The header then shows how far it is read and continues it. */
  books?: Book[];
  onOpenBook?: (book: Book) => void;
  onRemoveCopies?: (books: Book[]) => Promise<void>;
}

/**
 * Header component displayed when viewing books inside a virtual group.
 * Shows the group type, group name, and a back button to return to the main bookshelf.
 */
const GroupHeader: React.FC<GroupHeaderProps> = ({
  groupBy,
  groupName,
  localized,
  columnName,
  books,
  onOpenBook,
  onRemoveCopies,
}) => {
  const _ = useTranslation();
  const router = useRouter();
  const { appService } = useEnv();
  const iconSize = useResponsiveSize(20);
  // The shelf hides audiobooks whose server isn't on this device.
  const absServers = useABSServerStore((state) => state.servers);
  const savedServers = useSettingsStore((state) => state.settings.absServers);
  const progress = useMemo(
    () => books && seriesProgress(books.filter((book) => !isAbsBookOrphaned(book))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [books, absServers, savedServers],
  );
  const next = progress?.upcoming[0];
  const number = next && seriesLabel(next);
  const edition = formatLanguage(progress?.language);
  const chapters = useMemo(
    () =>
      progress?.release.filter(
        (book) =>
          book.format === 'CBZ' && comicReleaseKind(book.originalFilename ?? '') !== 'volume',
      ),
    [progress],
  );

  const handleBack = () => {
    const params = new URLSearchParams(window.location.search);
    // Set `group` to an empty string instead of deleting it. After a cold start
    // the URL inside a series/author folder is just `?group=X` (groupBy comes
    // from settings, not the URL), so deleting `group` would leave an empty
    // search string — and `router.replace('/library')` with an empty search
    // silently no-ops under the Next.js 16.2 static export, leaving the back
    // button dead (#4437). This mirrors the workaround in
    // `handleLibraryNavigation` (see page.tsx, originally #3782/#3832): the
    // resulting `/library?group=` does commit, and the trailing empty `group=`
    // is stripped cosmetically by the cleanup effect in page.tsx.
    params.set('group', '');
    params.delete('shelf');
    navigateToLibrary(router, params.toString());
  };

  // Android system Back leaves the group like the arrow does (#7773). The
  // page's breadcrumb Back handler only covers folder groups.
  useKeyDownActions({ onCancel: handleBack, enabled: !!appService?.isAndroidApp });

  // Get localized label for the group type
  const getGroupTypeLabel = (): string => {
    if (columnName) return columnName;
    switch (groupBy) {
      case LibraryGroupByType.Series:
        return _('Series');
      case LibraryGroupByType.Author:
        return _('Author');
      case LibraryGroupByType.Tag:
        return _('Tag');
      case LibraryGroupByType.Subject:
        return _('Subject');
      case LibraryGroupByType.Status:
        return _('Status');
      default:
        return _('Group');
    }
  };

  return (
    <div className='flex items-center gap-2 px-4 py-2 sm:px-6'>
      <button
        onClick={handleBack}
        className='btn btn-ghost btn-sm h-8 min-h-8 shrink-0 px-2'
        // The arrow, not its button, starts on the edge of the search bar and the
        // covers: past the button's border and padding, and the icon's own margin.
        style={{ marginInlineStart: -(9 + iconSize / 6) }}
        aria-label={_('Back to library')}
      >
        <MdArrowBack size={iconSize} className='rtl:-scale-x-100' />
      </button>
      {progress ? (
        <>
          <div className='flex min-w-0 flex-1 flex-col'>
            <span
              dir='auto'
              className='line-clamp-2 text-base leading-tight font-medium [text-align:-webkit-match-parent] [text-align:match-parent]'
            >
              {groupName}
            </span>
            <span className='text-neutral-content text-xs'>
              {_('{{finished}} of {{total}} finished', {
                finished: progress.finished,
                total: progress.total,
              })}
            </span>
          </div>
          {chapters && chapters.length > 0 && (
            <ChapterTracker
              key={JSON.stringify([groupName.trim(), edition])}
              books={chapters}
              edition={edition}
            />
          )}
          {books && onRemoveCopies && (
            <SeriesOffline series={groupName} books={books} onRemoveCopies={onRemoveCopies} />
          )}
          {next && (
            <button
              onClick={() => onOpenBook?.(next)}
              title={next.title}
              className='btn btn-contrast h-11 min-h-11 shrink-0 px-4'
            >
              {number === undefined
                ? _('Continue')
                : progress.started
                  ? _('Continue #{{number}}', { number })
                  : _('Start #{{number}}', { number })}
            </button>
          )}
        </>
      ) : (
        <div className='flex items-center gap-2 overflow-hidden'>
          <span className='text-neutral-content text-sm'>{getGroupTypeLabel()}:</span>
          <span className='truncate text-base font-medium'>
            {localized ? _(groupName) : groupName}
          </span>
        </div>
      )}
    </div>
  );
};

export default GroupHeader;
