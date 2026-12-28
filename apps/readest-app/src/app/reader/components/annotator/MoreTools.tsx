import clsx from 'clsx';
import React from 'react';
import { PositionDir, Rect } from '@/utils/sel';
import { useTranslation } from '@/hooks/useTranslation';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import { getMorePanelBox } from '@/utils/annotationToolbar';

interface MoreToolsProps {
  buttons: Array<{
    tooltipText: string;
    Icon: React.ElementType;
    onClick: () => void;
    disabled?: boolean;
  }>;
  /** The toolbar it opens from, whose popup box it is drawn in. */
  toolbar: Rect;
  /** The room it stays inside, in the toolbar's coordinates. */
  bounds: Rect;
  dir: PositionDir;
  onClose: () => void;
}

/** The panel of tools behind the selection toolbar's More button. */
const MoreTools: React.FC<MoreToolsProps> = ({ buttons, toolbar, bounds, dir, onClose }) => {
  const _ = useTranslation();
  const rowHeight = useResponsiveSize(36);
  const iconSize = useResponsiveSize(16);
  const pagePadding = useResponsiveSize(10);
  const box = getMorePanelBox(toolbar, bounds, dir, buttons.length, rowHeight, pagePadding);
  return (
    <div
      role='group'
      aria-label={_('More')}
      className={clsx(
        'more-tools popup-container text-base-content absolute rounded-lg border',
        'grid content-start overflow-y-auto overscroll-contain p-[7px]',
        'not-eink:border-base-content/20 not-eink:shadow-2xl',
        'bg-base-300 theme-dark:bg-base-100',
      )}
      // -1px steps over the border of the toolbar's popup box.
      style={{
        left: `${box.left - toolbar.left - 1}px`,
        top: `${box.top - toolbar.top - 1}px`,
        width: `${box.width}px`,
        height: `${box.height}px`,
        gridTemplateColumns: `repeat(${box.columns}, minmax(0, 1fr))`,
      }}
    >
      {buttons.map(({ tooltipText, Icon, onClick, disabled }) => (
        <button
          key={tooltipText}
          type='button'
          disabled={disabled}
          onClick={() => {
            onClose();
            onClick();
          }}
          className={clsx(
            'flex min-w-0 items-center gap-2 rounded-md px-2 text-start text-sm leading-tight',
            disabled
              ? 'cursor-not-allowed opacity-50'
              : 'not-eink:hover:bg-base-200 eink:hover:border',
          )}
          style={{ minHeight: `${rowHeight}px` }}
        >
          <Icon size={iconSize} className='shrink-0' />
          <span className='min-w-0 [overflow-wrap:anywhere]'>{tooltipText}</span>
        </button>
      ))}
    </div>
  );
};

export default MoreTools;
