import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { RiDeleteBinLine } from 'react-icons/ri';

import type { Insets } from '@/types/misc';
import type { PageRect } from '@/services/handwriting/coords';
import { useTranslation } from '@/hooks/useTranslation';
import type { InkSelection } from '../../utils/inkSelection';
import { getDrawingDockClearance } from '../../utils/drawingDock';
import AnnotationToolButton from '../annotator/AnnotationToolButton';
import InkColors from './InkColors';

/** Space (CSS px) between the bar and the selection, and the bar and the cell's edges. */
const GAP = 8;

interface HandwritingSelectionProps {
  cellRect: PageRect;
  gridInsets: Insets;
  /** The box being dragged, in viewport coordinates. */
  box: PageRect | null;
  selection: InkSelection | null;
  onSelectColor: (color: string) => void;
  onDelete: () => void;
  /** The area the bar covers changed: it moved, came or went. */
  onLayoutChange: () => void;
}

/** The box dragged over ink, then the ink it selected with its colors and Delete beside it. */
const HandwritingSelection: React.FC<HandwritingSelectionProps> = ({
  cellRect,
  gridInsets,
  box,
  selection,
  onSelectColor,
  onDelete,
  onLayoutChange,
}) => {
  const _ = useTranslation();
  const barRef = useRef<HTMLDivElement | null>(null);
  const [bar, setBar] = useState({ left: 0, top: 0 });
  // The selection stays out of the way of the next box.
  const shown = box ? null : selection;
  const outline = box ?? shown?.rect;

  useLayoutEffect(() => {
    if (!barRef.current || !shown) return;
    const { offsetWidth, offsetHeight } = barRef.current;
    const x = shown.rect.left - cellRect.left + (shown.rect.width - offsetWidth) / 2;
    const above = shown.rect.top - cellRect.top - offsetHeight - GAP;
    const below = above + shown.rect.height + offsetHeight + GAP * 2;
    // Over the ink, or under it near the top; never under the notch, the dock or
    // Android's navigation buttons.
    const leftmost = gridInsets.left + GAP;
    const rightmost = cellRect.width - gridInsets.right - offsetWidth - GAP;
    const left = Math.round(Math.max(leftmost, Math.min(x, rightmost)));
    const highest = gridInsets.top + GAP;
    const lowest = cellRect.height - getDrawingDockClearance(gridInsets).bottom - offsetHeight;
    const beside = above >= highest ? above : below;
    const top = Math.round(Math.max(highest, Math.min(beside, lowest)));
    setBar((prev) => (prev.left === left && prev.top === top ? prev : { left, top }));
  }, [shown, cellRect, gridInsets]);

  const hasBar = !!shown;
  useEffect(() => onLayoutChange(), [hasBar, bar, onLayoutChange]);

  if (!outline) return null;
  return (
    <>
      <div
        className='border-primary eink:border-base-content pointer-events-none absolute z-20 in-data-under-toolbar:z-0 border border-dashed'
        style={{
          left: outline.left - cellRect.left,
          top: outline.top - cellRect.top,
          width: outline.width,
          height: outline.height,
        }}
      >
        {/* Not `bg-primary/10`: engines without color-mix() paint that solid, over the ink. */}
        <div className='bg-primary eink:hidden h-full opacity-10' />
      </div>
      {shown && (
        <div
          ref={barRef}
          data-ink-exclude
          className='eink-bordered bg-base-100 border-base-300/50 not-eink:shadow-md absolute z-30 in-data-under-toolbar:z-0 flex w-max flex-wrap items-center rounded-2xl border px-3 py-1'
          // A split can leave the book narrower than the bar, which wraps then.
          style={{
            ...bar,
            maxWidth: cellRect.width - gridInsets.left - gridInsets.right - GAP * 2,
          }}
        >
          <InkColors marker={shown.marker} color={shown.color} onSelectColor={onSelectColor} />
          <div className='not-first:ms-2'>
            <AnnotationToolButton
              showTooltip
              tooltipText={_('Delete')}
              Icon={DeleteIcon}
              onClick={onDelete}
            />
          </div>
        </div>
      )}
    </>
  );
};

const DeleteIcon = () => <RiDeleteBinLine className='text-error eink:text-base-content' />;

export default HandwritingSelection;
