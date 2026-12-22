import clsx from 'clsx';
import React, { useEffect, useState } from 'react';
import {
  RiEraserLine,
  RiArrowGoBackLine,
  RiArrowGoForwardLine,
  RiArrowLeftSLine,
  RiArrowRightSLine,
  RiSave3Line,
  RiCloseLine,
  RiPencilLine,
  RiMarkPenLine,
} from 'react-icons/ri';
import { PiSelectionBold } from 'react-icons/pi';

import type { IconType } from 'react-icons';

import type { Insets } from '@/types/misc';
import type { InkTool } from '@/services/handwriting/model';
import { useTranslation } from '@/hooks/useTranslation';
import AnnotationToolButton from '../annotator/AnnotationToolButton';
import HandwritingOptions from './HandwritingOptions';

const TOOLS: { tool: InkTool; label: string; Icon: IconType }[] = [
  { tool: 'pen', label: 'Pen', Icon: RiPencilLine },
  { tool: 'marker', label: 'Marker', Icon: RiMarkPenLine },
];

const BAR =
  'eink-bordered bg-base-100 border-base-300/50 absolute inset-x-0 z-30 flex items-center';

// Phones have room for the ten buttons, and none between them. Half of a small
// phone in landscape, less Android's navigation buttons, narrows them a little.
const ROW = 'flex min-w-0 items-center @md:gap-2 [&>*]:min-w-0 [&_button]:max-w-full';

interface HandwritingDockProps {
  erasing: boolean;
  onToggleErase: () => void;
  selecting: boolean;
  onToggleSelect: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onTurnLeft: () => void;
  onTurnRight: () => void;
  penColor: string;
  penWidth: number;
  onSelectColor: (color: string) => void;
  onSelectWidth: (width: number) => void;
  /** Finishes the drawing as one annotation and keeps drawing. */
  onSave: () => void;
  /** Leaves drawing mode; every stroke is already saved as it is drawn. */
  onClose: () => void;
  tool: InkTool;
  onSelectTool: (tool: InkTool) => void;
  /** Bottom safe-area inset, filled with the dock's own background. */
  bottomInset?: number;
  /** What Android's navigation buttons cover at the sides while they show. */
  buttonInsets?: Insets;
  /** The area the dock covers changed: it moved, or its options opened or closed. */
  onLayoutChange?: () => void;
}

/** Replaces the reader footer while drawing: tools, history, paging, save and close. */
export const HandwritingDock: React.FC<HandwritingDockProps> = ({
  erasing,
  onToggleErase,
  selecting,
  onToggleSelect,
  onUndo,
  onRedo,
  onTurnLeft,
  onTurnRight,
  penColor,
  penWidth,
  onSelectColor,
  onSelectWidth,
  onSave,
  onClose,
  tool,
  onSelectTool,
  bottomInset = 0,
  buttonInsets,
  onLayoutChange,
}) => {
  const _ = useTranslation();
  const [optionsOpen, setOptionsOpen] = useState(false);
  useEffect(() => {
    onLayoutChange?.();
  }, [optionsOpen, bottomInset, buttonInsets, onLayoutChange]);
  const choose =
    <T,>(select: (value: T) => void) =>
    (value: T) => {
      select(value);
      setOptionsOpen(false);
    };

  return (
    <div
      data-ink-exclude
      className={clsx(BAR, '@container bottom-0 box-content h-13 justify-between border-t')}
      style={{ paddingBottom: bottomInset, left: buttonInsets?.left, right: buttonInsets?.right }}
    >
      {optionsOpen && (
        <div
          data-ink-exclude
          className='eink-bordered bg-base-100 border-base-300/50 not-eink:shadow-md absolute bottom-full start-3 mb-2 rounded-2xl border px-3 py-2'
        >
          <HandwritingOptions
            tool={tool}
            color={penColor}
            width={penWidth}
            onSelectColor={choose(onSelectColor)}
            onSelectWidth={onSelectWidth}
          />
        </div>
      )}
      <div className={clsx(ROW, '@md:ms-3')}>
        {TOOLS.map(({ tool: value, label, Icon }) => {
          const active = !erasing && !selecting && tool === value;
          return (
            <button
              key={value}
              type='button'
              aria-label={_(label)}
              aria-pressed={active}
              aria-expanded={active ? optionsOpen : undefined}
              onClick={() => {
                if (active) {
                  setOptionsOpen((open) => !open);
                } else {
                  setOptionsOpen(false);
                  onSelectTool(value);
                }
              }}
              className={clsx(
                'relative flex h-8 min-h-8 w-8 items-center justify-center rounded-md p-0',
                active ? 'bg-base-300 eink:border' : 'not-eink:hover:bg-base-200',
              )}
            >
              <Icon />
              {/* The active tool's ink color, like the band on a Notes tool. */}
              {active && (
                <span
                  className='absolute bottom-1 h-0.5 w-3.5 rounded-full'
                  style={{ backgroundColor: penColor }}
                />
              )}
            </button>
          );
        })}
        <div className={clsx('rounded-md', erasing && 'bg-base-300 eink:border')}>
          <AnnotationToolButton
            showTooltip
            tooltipText={_('Eraser')}
            Icon={RiEraserLine}
            onClick={onToggleErase}
          />
        </div>
        <div className={clsx('rounded-md', selecting && 'bg-base-300 eink:border')}>
          <AnnotationToolButton
            showTooltip
            tooltipText={_('Select')}
            Icon={PiSelectionBold}
            onClick={onToggleSelect}
          />
        </div>
        <AnnotationToolButton
          showTooltip
          tooltipText={_('Undo')}
          Icon={RiArrowGoBackLine}
          onClick={onUndo}
        />
        <AnnotationToolButton
          showTooltip
          tooltipText={_('Redo')}
          Icon={RiArrowGoForwardLine}
          onClick={onRedo}
        />
      </div>
      {/* Pages turn by their on-screen side, like the reader's own buttons. */}
      <div className={clsx(ROW, '@md:me-3')} dir='ltr'>
        <AnnotationToolButton
          showTooltip
          tooltipText={_('Previous Page')}
          Icon={RiArrowLeftSLine}
          onClick={onTurnLeft}
        />
        <AnnotationToolButton
          showTooltip
          tooltipText={_('Next Page')}
          Icon={RiArrowRightSLine}
          onClick={onTurnRight}
        />
        <AnnotationToolButton
          showTooltip
          tooltipText={_('Save')}
          Icon={RiSave3Line}
          onClick={onSave}
        />
        <AnnotationToolButton
          showTooltip
          tooltipText={_('Close')}
          Icon={RiCloseLine}
          onClick={onClose}
        />
      </div>
    </div>
  );
};
