import clsx from 'clsx';
import React, { useEffect, useRef, useState } from 'react';
import {
  RiEraserLine,
  RiArrowGoBackLine,
  RiArrowGoForwardLine,
  RiArrowLeftSLine,
  RiArrowRightSLine,
  RiPencilLine,
  RiMarkPenLine,
} from 'react-icons/ri';
import { PiSelectionAll, PiSelectionAllFill } from 'react-icons/pi';

import type { IconType } from 'react-icons';

import type { Insets } from '@/types/misc';
import { MARKER_WIDTHS, type InkTool } from '@/services/handwriting/model';
import { useTranslation } from '@/hooks/useTranslation';
import HandwritingOptions from './HandwritingOptions';
import InkColors from './InkColors';

const TOOLS: { tool: InkTool; label: string; Icon: IconType }[] = [
  { tool: 'pen', label: 'Pen', Icon: RiPencilLine },
  { tool: 'marker', label: 'Marker', Icon: RiMarkPenLine },
];

/** The widths at hand; the slider in the options has the rest. */
const WIDTHS = { pen: [0.002, 0.006, 0.012], marker: MARKER_WIDTHS };

/** A bar's thickness, and its distance from the edge and from what it opens (CSS px). */
const BAR = 48;
const GAP = 8;

/** Between the insets at the sides, no wider than that; its margins say where. */
const between = ({ left, right }: Insets) => ({
  left: left + GAP,
  right: right + GAP,
  maxWidth: `calc(100% - ${left + right + GAP * 2}px)`,
});

const FLOATING =
  'eink-bordered bg-base-100 border-base-300/50 not-eink:shadow-md absolute z-30 in-data-under-toolbar:z-0 border';

/** How the bars fit a book's size: a phone's is narrow, or low in landscape. */
export const drawingBarsFor = ({ width, height }: { width: number; height: number }) => ({
  /** The tools stand at the start edge, rather than lie along the bottom. */
  vertical: width >= 600,
  /** The color and width in use stand for all of them. */
  compact: width < 600 || height < 520,
});

/** The space inside the drawing bars, for what goes beside the ink. */
export const insideDrawingBars = (cell: { width: number; height: number }, insets: Insets) => {
  const { vertical } = drawingBarsFor(cell);
  // A split can leave a book narrower than the bars, which take more rows then.
  const room = cell.width - insets.left - insets.right;
  const rows = room < 150 ? 3 : room < 320 ? 2 : 1;
  const side = vertical ? BAR + GAP : 0;
  return {
    top: insets.top + BAR * rows + GAP,
    bottom: insets.bottom + (vertical ? 0 : BAR * rows + GAP),
    left: insets.left + side,
    right: insets.right + side,
  };
};

interface BarButtonProps {
  label: string;
  onClick: () => void;
  /** Set on a choice that stays on. */
  active?: boolean;
  expanded?: boolean;
  disabled?: boolean;
  children: React.ReactNode;
}

const BarButton: React.FC<BarButtonProps> = ({
  label,
  onClick,
  active,
  expanded,
  disabled,
  children,
}) => (
  <button
    type='button'
    title={label}
    aria-label={label}
    aria-pressed={active}
    aria-expanded={expanded}
    disabled={disabled}
    onClick={onClick}
    className={clsx(
      'relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full p-0 text-lg disabled:opacity-40',
      active ? 'bg-base-300 eink:border' : 'not-eink:hover:not-disabled:bg-base-200',
    )}
  >
    {children}
  </button>
);

/** A pen width, drawn about as thick as the ink; a marker's band is several times that. */
const WidthLine: React.FC<{ tool: InkTool; width: number }> = ({ tool, width }) => (
  <span
    className='bg-base-content w-5 rounded-full'
    style={{ height: Math.max(1, Math.round(width * (tool === 'marker' ? 300 : 600))) }}
  />
);

interface HandwritingToolsProps {
  /** The size of the book the bar floats over. */
  cell: { width: number; height: number };
  insets: Insets;
  tool: InkTool;
  onSelectTool: (tool: InkTool) => void;
  erasing: boolean;
  onToggleErase: () => void;
  selecting: boolean;
  onToggleSelect: () => void;
  penColor: string;
  penWidth: number;
  onSelectColor: (color: string) => void;
  onSelectWidth: (width: number) => void;
  /** The area the bar covers changed: it moved, or its options opened or closed. */
  onLayoutChange: () => void;
}

/**
 * The drawing tools, floating over the page: a strip at the start edge, or a
 * bar at the bottom of a phone. The page never moves for them.
 */
export const HandwritingTools: React.FC<HandwritingToolsProps> = ({
  cell,
  insets,
  tool,
  onSelectTool,
  erasing,
  onToggleErase,
  selecting,
  onToggleSelect,
  penColor,
  penWidth,
  onSelectColor,
  onSelectWidth,
  onLayoutChange,
}) => {
  const _ = useTranslation();
  const barRef = useRef<HTMLDivElement>(null);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const { vertical, compact } = drawingBarsFor(cell);

  useEffect(() => {
    onLayoutChange();
  }, [optionsOpen, vertical, compact, cell.width, cell.height, insets, onLayoutChange]);
  // The next stroke puts the options away.
  useEffect(() => {
    if (!optionsOpen) return;
    const onDown = (event: PointerEvent) => {
      if (!barRef.current?.contains(event.target as Node)) setOptionsOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [optionsOpen]);

  const rule = (
    <span className={clsx('bg-base-300 shrink-0', vertical ? 'h-px w-7' : 'h-7 w-px')} />
  );
  return (
    <div
      ref={barRef}
      data-ink-exclude
      role='toolbar'
      aria-orientation={vertical ? 'vertical' : 'horizontal'}
      className={clsx(
        FLOATING,
        'flex items-center gap-0.5 rounded-3xl p-0.75',
        vertical ? 'top-1/2 -translate-y-1/2 flex-col' : 'mx-auto w-max flex-wrap justify-center',
      )}
      style={
        vertical
          ? { insetInlineStart: Math.max(insets.left, insets.right) + GAP }
          : { bottom: insets.bottom + GAP, ...between(insets) }
      }
    >
      {TOOLS.map(({ tool: value, label, Icon }) => {
        const active = !erasing && !selecting && tool === value;
        return (
          <BarButton
            key={value}
            label={_(label)}
            active={active}
            expanded={active ? optionsOpen : undefined}
            onClick={() => {
              setOptionsOpen(active && !optionsOpen);
              if (!active) onSelectTool(value);
            }}
          >
            <Icon />
          </BarButton>
        );
      })}
      <BarButton label={_('Eraser')} active={erasing} onClick={onToggleErase}>
        <RiEraserLine />
      </BarButton>
      <BarButton label={_('Select')} active={selecting} onClick={onToggleSelect}>
        {selecting ? <PiSelectionAllFill /> : <PiSelectionAll />}
      </BarButton>
      {rule}
      {compact ? (
        <BarButton
          label={_('Pen Size')}
          expanded={optionsOpen}
          onClick={() => setOptionsOpen(!optionsOpen)}
        >
          <span className='flex flex-col items-center gap-1'>
            <span className='h-3.5 w-3.5 rounded-full' style={{ backgroundColor: penColor }} />
            <WidthLine tool={tool} width={penWidth} />
          </span>
        </BarButton>
      ) : (
        <>
          <InkColors
            marker={tool === 'marker'}
            color={penColor}
            onSelectColor={onSelectColor}
            count={3}
          />
          {rule}
          {WIDTHS[tool].map((width, i) => (
            <BarButton
              key={width}
              label={`${_('Pen Size')} ${i + 1}`}
              active={penWidth === width}
              onClick={() => onSelectWidth(width)}
            >
              <WidthLine tool={tool} width={width} />
            </BarButton>
          ))}
        </>
      )}
      {optionsOpen && (
        <div
          data-ink-exclude
          className={clsx(
            FLOATING,
            'rounded-2xl px-3 py-2',
            vertical ? 'start-full top-0 ms-2' : 'bottom-full left-1/2 mb-2 -translate-x-1/2',
          )}
          style={
            vertical
              ? undefined
              : {
                  width: 'max-content',
                  maxWidth: cell.width - insets.left - insets.right - GAP * 2,
                }
          }
        >
          <HandwritingOptions
            tool={tool}
            color={penColor}
            width={penWidth}
            onSelectColor={(color) => {
              onSelectColor(color);
              setOptionsOpen(false);
            }}
            onSelectWidth={onSelectWidth}
          />
        </div>
      )}
    </div>
  );
};

interface HandwritingActionsProps {
  insets: Insets;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  /** Fingers turn the page once a pen draws; until then it takes these buttons. */
  turnsBySwipe: boolean;
  /** Whether the book goes from right to left. */
  rtl: boolean;
  onTurnLeft: () => void;
  onTurnRight: () => void;
  /** Leaves drawing mode; every stroke is already saved as it is drawn. */
  onDone: () => void;
  onLayoutChange: () => void;
}

/** What goes for the whole page, at its top end: paging, history and Done. */
export const HandwritingActions: React.FC<HandwritingActionsProps> = ({
  insets,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  turnsBySwipe,
  rtl,
  onTurnLeft,
  onTurnRight,
  onDone,
  onLayoutChange,
}) => {
  const _ = useTranslation();
  useEffect(() => {
    onLayoutChange();
  }, [turnsBySwipe, insets, onLayoutChange]);
  return (
    <div
      data-ink-exclude
      className={clsx(
        FLOATING,
        'ms-auto flex w-max flex-wrap items-center justify-end gap-0.5 rounded-3xl p-0.75',
      )}
      style={{ top: insets.top + GAP, ...between(insets) }}
    >
      {!turnsBySwipe && (
        // Pages turn by their on-screen side, like the reader's own buttons.
        <div className='flex' dir='ltr'>
          <BarButton label={rtl ? _('Next Page') : _('Previous Page')} onClick={onTurnLeft}>
            <RiArrowLeftSLine />
          </BarButton>
          <BarButton label={rtl ? _('Previous Page') : _('Next Page')} onClick={onTurnRight}>
            <RiArrowRightSLine />
          </BarButton>
        </div>
      )}
      <BarButton label={_('Undo')} disabled={!canUndo} onClick={onUndo}>
        <RiArrowGoBackLine />
      </BarButton>
      <BarButton label={_('Redo')} disabled={!canRedo} onClick={onRedo}>
        <RiArrowGoForwardLine />
      </BarButton>
      <button
        type='button'
        className='btn btn-contrast h-10 min-h-10 shrink-0 rounded-full px-4'
        onClick={onDone}
      >
        {_('Done')}
      </button>
    </div>
  );
};
