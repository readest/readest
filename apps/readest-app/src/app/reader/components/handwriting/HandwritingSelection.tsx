import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { RiDeleteBinLine } from 'react-icons/ri';

import type { Insets } from '@/types/misc';
import type { PageRect } from '@/services/handwriting/coords';
import { useTranslation } from '@/hooks/useTranslation';
import type { InkSelection } from '../../utils/inkSelection';
import { insideDrawingBars } from './HandwritingBars';
import AnnotationToolButton from '../annotator/AnnotationToolButton';
import InkColors from './InkColors';

/** Space (CSS px) between the bar and the selection, and the bar and the cell's edges. */
const GAP = 8;
/** How wide the width handle is to grab (CSS px). */
const GRIP = 32;

interface HandwritingSelectionProps {
  cellRect: PageRect;
  gridInsets: Insets;
  /** The box being dragged, in viewport coordinates. */
  box: PageRect | null;
  selection: InkSelection | null;
  /** The width of a margin note selected whole, and how far it goes. In CSS px. */
  noteWidth: { side: 'L' | 'R'; value: number; min: number; max: number } | null;
  /** `done` once a drag ends, or for each press of a key. */
  onSetNoteWidth: (width: number, done: boolean) => void;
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
  noteWidth,
  onSetNoteWidth,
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
    // Over the ink, or under it near the top; never under the notch, the drawing
    // bars or Android's navigation buttons.
    const inside = insideDrawingBars(cellRect, gridInsets);
    const leftmost = inside.left + GAP;
    const rightmost = cellRect.width - inside.right - offsetWidth - GAP;
    const left = Math.round(Math.max(leftmost, Math.min(x, rightmost)));
    const highest = inside.top + GAP;
    const lowest = cellRect.height - inside.bottom - offsetHeight - GAP;
    const beside = above >= highest ? above : below;
    const top = Math.round(Math.max(highest, Math.min(beside, lowest)));
    setBar((prev) => (prev.left === left && prev.top === top ? prev : { left, top }));
  }, [shown, cellRect, gridInsets]);

  const dragRef = useRef<{ pointerId: number; x: number; width: number } | null>(null);
  // A drag ends with the note it is for: selected no more, or another in its place.
  const dragged = noteWidth ? shown?.ids.join() : undefined;
  useEffect(
    () => () => {
      dragRef.current = null;
    },
    [dragged],
  );
  /** Out from the text is wider. */
  const out = noteWidth?.side === 'L' ? -1 : 1;
  const dragTo = (event: React.PointerEvent, done: boolean) => {
    const start = dragRef.current;
    if (start?.pointerId !== event.pointerId) return;
    onSetNoteWidth(start.width + (event.clientX - start.x) * out, done);
    if (done) dragRef.current = null;
  };

  // The width handle is beside the note, or over its edge where the page ends.
  const gripFor = ({ left, top, width, height }: PageRect) => {
    const beside = (out > 0 ? left + width : left - GRIP) - cellRect.left;
    return {
      left: Math.max(0, Math.min(beside, cellRect.width - GRIP)),
      top: top - cellRect.top + Math.min(0, (height - 44) / 2),
      height: Math.max(44, height),
    };
  };
  const grip = shown && noteWidth ? gripFor(shown.rect) : null;

  const hasBar = !!shown;
  useEffect(
    () => onLayoutChange(),
    [hasBar, bar, grip?.left, grip?.top, grip?.height, onLayoutChange],
  );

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
      {noteWidth && grip && (
        <div
          data-ink-exclude
          role='slider'
          tabIndex={0}
          aria-label={_('Note Width')}
          aria-valuemin={Math.round(noteWidth.min)}
          aria-valuemax={Math.round(noteWidth.max)}
          aria-valuenow={Math.round(noteWidth.value)}
          className='absolute z-20 in-data-under-toolbar:z-0 flex cursor-ew-resize touch-none items-center justify-center'
          style={{ ...grip, width: GRIP }}
          onPointerDown={(event) => {
            if (dragRef.current) return;
            const { pointerId, clientX } = event;
            event.currentTarget.setPointerCapture(pointerId);
            dragRef.current = { pointerId, x: clientX, width: noteWidth.value };
          }}
          onPointerMove={(event) => dragTo(event, false)}
          onPointerUp={(event) => dragTo(event, true)}
          onPointerCancel={(event) => dragTo(event, true)}
          onKeyDown={(event) => {
            const step = { ArrowLeft: -out, ArrowRight: out }[event.key];
            if (!step) return;
            event.preventDefault();
            event.stopPropagation();
            onSetNoteWidth(noteWidth.value + step * 12, true);
          }}
        >
          <span className='bg-base-content h-8 w-1.5 rounded-full' />
        </div>
      )}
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
