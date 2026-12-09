import clsx from 'clsx';
import React, { useRef, useState } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { usePanelResize } from '@/hooks/usePanelResize';
import { useSettingsStore } from '@/store/settingsStore';
import { saveSysSettings } from '@/helpers/settings';
import { getDirFromUILanguage } from '@/utils/rtl';

/** Narrower, the details' action row and metadata grid break. */
export const MIN_BOOK_DETAILS_WIDTH = 400;
/** What the shelf keeps for the library header, window buttons included. */
export const MIN_SHELF_WIDTH = 440;

interface BookDetailSidebarProps {
  /** The panel Book Details renders into while pinned. */
  panelRef: (panel: HTMLDivElement | null) => void;
  style?: React.CSSProperties;
}

/** The library's sidebar for pinned Book Details (#7908), resizable beside the shelf. */
const BookDetailSidebar: React.FC<BookDetailSidebarProps> = ({ panelRef, style }) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const { settings } = useSettingsStore();
  const [width, setWidth] = useState(settings.libraryBookDetailsWidth);
  const widthRef = useRef(width);
  const uiRtl = getDirFromUILanguage() === 'rtl';

  const { handleResizeStart, handleResizeKeyDown } = usePanelResize({
    side: 'end',
    minWidth: 0,
    maxWidth: 1,
    getWidth: () => `${(widthRef.current / window.innerWidth) * 100}%`,
    onResize: (percent) => {
      const px = (parseFloat(percent) / 100) * window.innerWidth;
      const maxWidth = window.innerWidth - MIN_SHELF_WIDTH;
      widthRef.current = Math.round(Math.max(MIN_BOOK_DETAILS_WIDTH, Math.min(px, maxWidth)));
      setWidth(widthRef.current);
    },
    onResizeEnd: () => saveSysSettings(envConfig, 'libraryBookDetailsWidth', widthRef.current),
  });

  return (
    <aside
      aria-label={_('Book Details')}
      className='bg-base-100 border-base-300 eink:border-base-content relative flex shrink-0 flex-col border-s'
      style={{
        // The window can shrink after a resize: the shelf keeps its room.
        width: `clamp(${MIN_BOOK_DETAILS_WIDTH}px, ${width}px, calc(100% - ${MIN_SHELF_WIDTH}px))`,
        ...style,
      }}
    >
      <div
        className={clsx(
          'drag-bar absolute top-0 z-10 h-full w-0.5 cursor-col-resize bg-transparent p-2',
          uiRtl ? '-right-2' : '-left-2',
        )}
        role='slider'
        tabIndex={0}
        aria-label={_('Resize Book Details')}
        aria-orientation='horizontal'
        aria-valuenow={width}
        onMouseDown={handleResizeStart}
        onTouchStart={handleResizeStart}
        onKeyDown={handleResizeKeyDown}
      />
      <div ref={panelRef} className='flex min-h-0 grow flex-col' />
    </aside>
  );
};

export default BookDetailSidebar;
