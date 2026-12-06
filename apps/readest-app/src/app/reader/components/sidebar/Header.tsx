import clsx from 'clsx';
import React, { useRef } from 'react';
import { FiSearch } from 'react-icons/fi';
import { MdOutlineMenu, MdOutlinePushPin, MdPushPin } from 'react-icons/md';
import { MdArrowBackIosNew } from 'react-icons/md';
import { useTranslation } from '@/hooks/useTranslation';
import { useTrafficLight } from '@/hooks/useTrafficLight';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import { getDirFromUILanguage } from '@/utils/rtl';
import Dropdown from '@/components/Dropdown';
import BookMenu from './BookMenu';
import SidebarToggler from '../SidebarToggler';

const SidebarHeader: React.FC<{
  bookKey: string;
  isPinned: boolean;
  isSearchBarVisible: boolean;
  showBookDetails?: boolean;
  onClose: () => void;
  onTogglePin: () => void;
  onToggleSearchBar: () => void;
}> = ({
  bookKey,
  isPinned,
  isSearchBarVisible,
  showBookDetails,
  onClose,
  onTogglePin,
  onToggleSearchBar,
}) => {
  const _ = useTranslation();
  const headerRef = useRef<HTMLDivElement>(null);
  const uiRtl = getDirFromUILanguage() === 'rtl';
  const { isTrafficLightVisible } = useTrafficLight(headerRef);
  const iconSize15 = useResponsiveSize(15);
  const iconSize18 = useResponsiveSize(18);
  const iconSize22 = useResponsiveSize(22);

  return (
    <div
      dir={uiRtl ? 'rtl' : 'ltr'}
      ref={headerRef}
      className={clsx(
        'sidebar-header flex h-11 items-center justify-between pe-2',
        // Room for the macOS traffic lights at the window's top left, which an
        // RTL UI gives to the notebook.
        isTrafficLightVisible && !uiRtl ? 'ps-1.5 sm:ps-20' : 'ps-1.5',
      )}
    >
      <div className='flex items-center gap-x-8'>
        <button
          title={_('Close')}
          onClick={onClose}
          className={'btn btn-ghost btn-circle flex h-6 min-h-6 w-6 hover:bg-transparent sm:hidden'}
        >
          <MdArrowBackIosNew size={iconSize22} className={uiRtl ? 'rotate-180' : undefined} />
        </button>
        {/* ms-1.5 matches the px-1.5 of the header bar's tool scroller, so the
            toggler does not shift when the sidebar opens over it. */}
        <div className='hidden sm:ms-1.5 sm:flex'>
          <SidebarToggler bookKey={bookKey} />
        </div>
      </div>
      <div className='flex min-w-24 max-w-32 items-center justify-between sm:size-[70%]'>
        <button
          title={isSearchBarVisible ? _('Hide Search Bar') : _('Show Search Bar')}
          onClick={onToggleSearchBar}
          className={clsx(
            'btn btn-ghost start-0 h-8 min-h-8 w-8 p-0',
            isSearchBarVisible ? 'bg-base-300' : '',
          )}
        >
          <FiSearch size={iconSize18} className='text-base-content' />
        </button>
        <Dropdown
          label={_('Book Menu')}
          showTooltip={false}
          className={clsx(
            window.innerWidth < 640 ? 'dropdown-end' : 'dropdown-center',
            'dropdown-bottom',
          )}
          menuClassName={clsx('no-triangle mt-1', window.innerWidth < 640 ? '' : 'relative!')}
          buttonClassName='btn btn-ghost h-8 min-h-8 w-8 p-0'
          containerClassName='h-8'
          toggleButton={<MdOutlineMenu className='fill-base-content' />}
        >
          <BookMenu showBookDetails={showBookDetails} />
        </Dropdown>
        <div className='end-0 hidden h-8 w-8 items-center justify-center sm:flex'>
          <button
            title={isPinned ? _('Unpin Sidebar') : _('Pin Sidebar')}
            onClick={onTogglePin}
            className={clsx(
              'sidebar-pin-btn btn btn-ghost btn-circle hidden h-6 min-h-6 w-6 sm:flex',
              isPinned ? 'bg-base-300' : 'bg-base-300/65',
              'eink:bg-transparent',
            )}
          >
            {isPinned ? <MdPushPin size={iconSize15} /> : <MdOutlinePushPin size={iconSize15} />}
          </button>
        </div>
      </div>
    </div>
  );
};

export default SidebarHeader;
