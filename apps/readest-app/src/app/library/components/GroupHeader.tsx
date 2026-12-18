import React from 'react';
import { useRouter } from 'next/navigation';
import { MdArrowBack } from 'react-icons/md';
import { useEnv } from '@/context/EnvContext';
import { useKeyDownActions } from '@/hooks/useKeyDownActions';
import { useTranslation } from '@/hooks/useTranslation';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import { navigateToLibrary } from '@/utils/nav';
import { LibraryGroupByType } from '@/types/settings';

interface GroupHeaderProps {
  groupBy: LibraryGroupByType;
  groupName: string;
  /** True when `groupName` is an i18n key (status groups) rather than user text. */
  localized?: boolean;
  /** The Calibre column's own name when grouping by one; user text, never translated. */
  columnName?: string;
}

/**
 * Header component displayed when viewing books inside a virtual group.
 * Shows the group type, group name, and a back button to return to the main bookshelf.
 */
const GroupHeader: React.FC<GroupHeaderProps> = ({ groupBy, groupName, localized, columnName }) => {
  const _ = useTranslation();
  const router = useRouter();
  const { appService } = useEnv();
  const iconSize = useResponsiveSize(20);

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
    <div className='flex items-center gap-2 px-4 py-2'>
      <button
        onClick={handleBack}
        className='btn btn-ghost btn-sm h-8 min-h-8 px-2'
        aria-label={_('Back to library')}
      >
        <MdArrowBack size={iconSize} className='rtl:-scale-x-100' />
      </button>
      <div className='flex items-center gap-2 overflow-hidden'>
        <span className='text-neutral-content text-sm'>{getGroupTypeLabel()}:</span>
        <span className='truncate text-base font-medium'>
          {localized ? _(groupName) : groupName}
        </span>
      </div>
    </div>
  );
};

export default GroupHeader;
