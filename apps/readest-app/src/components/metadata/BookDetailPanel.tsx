import clsx from 'clsx';
import React, { useRef } from 'react';
import { MdClose, MdOutlinePushPin, MdPushPin } from 'react-icons/md';
import { useTranslation } from '@/hooks/useTranslation';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import WindowButtons from '@/components/WindowButtons';

interface BookDetailHeaderProps {
  title: string;
  isPinned: boolean;
  onTogglePin?: () => void;
  onClose?: () => void;
}

/** The Book Details title bar, with the pin that moves it beside the library shelf (#7908). */
export const BookDetailHeader: React.FC<BookDetailHeaderProps> = ({
  title,
  isPinned,
  onTogglePin,
  onClose,
}) => {
  const _ = useTranslation();
  const headerRef = useRef<HTMLDivElement>(null);
  const iconSize15 = useResponsiveSize(15);
  const pinLabel = isPinned ? _('Unpin Book Details') : _('Pin Book Details');

  return (
    <div ref={headerRef} className='relative flex h-11 w-full items-center'>
      {/* Pinned, it runs the window's full height beside the library header and
          moves the window as the header does: mounted without buttons for that. */}
      {isPinned && (
        <WindowButtons
          headerRef={headerRef}
          showMinimize={false}
          showMaximize={false}
          showClose={false}
        />
      )}
      {onTogglePin && (
        <button
          type='button'
          title={pinLabel}
          aria-label={pinLabel}
          onClick={onTogglePin}
          className={clsx(
            'btn btn-ghost btn-circle touch-target z-10 h-6 min-h-6 w-6',
            isPinned ? 'bg-base-300' : 'bg-base-300/65',
            'eink:bg-transparent',
          )}
        >
          {isPinned ? <MdPushPin size={iconSize15} /> : <MdOutlinePushPin size={iconSize15} />}
        </button>
      )}
      <div className='pointer-events-none absolute inset-0 flex items-center justify-center'>
        <span className='line-clamp-1 text-center font-bold'>{title}</span>
      </div>
      {onClose && (
        <button
          type='button'
          aria-label={_('Close')}
          onClick={onClose}
          className='bg-base-300/65 eink:bg-transparent btn btn-ghost btn-circle touch-target z-10 ms-auto h-6 min-h-6 w-6'
        >
          <MdClose />
        </button>
      )}
    </div>
  );
};

interface BookDetailPanelProps {
  title: string;
  onTogglePin?: () => void;
  children: React.ReactNode;
}

/** Pinned Book Details: its title bar over a scrolling body, filling the sidebar it sits in. */
const BookDetailPanel: React.FC<BookDetailPanelProps> = ({ title, onTogglePin, children }) => (
  <div className='flex h-full min-h-0 flex-col'>
    <div className='shrink-0 pe-3 ps-2'>
      <BookDetailHeader title={title} isPinned onTogglePin={onTogglePin} />
    </div>
    <div className='text-base-content min-h-0 grow overflow-y-auto px-6 py-4'>{children}</div>
  </div>
);

export default BookDetailPanel;
