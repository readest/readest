import React from 'react';
import { FiMinus, FiPlus } from 'react-icons/fi';

import { HANDWRITING_WIDTHS, MARKER_WIDTHS, type InkTool } from '@/services/handwriting/model';
import { useTranslation } from '@/hooks/useTranslation';
import InkColors from './InkColors';

interface HandwritingOptionsProps {
  tool: InkTool;
  color: string;
  width: number;
  onSelectColor: (color: string) => void;
  onSelectWidth: (width: number) => void;
}

const WIDTH_STEP = 0.0005;

/** The active tool's colors and widths. B&W e-ink has no colors to offer. */
const HandwritingOptions: React.FC<HandwritingOptionsProps> = ({
  tool,
  color,
  width,
  onSelectColor,
  onSelectWidth,
}) => {
  const _ = useTranslation();
  const marker = tool === 'marker';
  const min = marker ? 0.005 : HANDWRITING_WIDTHS[0];
  const max = (marker ? MARKER_WIDTHS : HANDWRITING_WIDTHS).at(-1)!;

  const stepButton = (increase: boolean) => {
    const atLimit = increase ? width >= max : width <= min;
    return (
      <button
        type='button'
        aria-label={increase ? _('Increase') : _('Decrease')}
        // `disabled` would drop the focus, and the next Space would turn the page.
        aria-disabled={atLimit}
        className='btn btn-circle btn-ghost eink-bordered size-11 shrink-0 eink:aria-disabled:opacity-40'
        onClick={() => {
          if (atLimit) return;
          onSelectWidth(Number((width + (increase ? WIDTH_STEP : -WIDTH_STEP)).toFixed(4)));
        }}
      >
        {increase ? <FiPlus /> : <FiMinus />}
      </button>
    );
  };

  return (
    <div className='flex flex-col gap-3'>
      <div className='flex flex-wrap items-center empty:hidden'>
        <InkColors marker={marker} color={color} onSelectColor={onSelectColor} />
      </div>
      <div className='flex flex-wrap items-center justify-between'>
        {marker && stepButton(false)}
        <input
          type='range'
          aria-label={_('Pen Size')}
          min={min}
          max={max}
          step={WIDTH_STEP}
          value={width}
          onChange={(event) => onSelectWidth(event.target.valueAsNumber)}
          className={`range range-xs eink-bordered max-w-full ${marker ? 'w-28' : 'w-40'}`}
        />
        {marker && stepButton(true)}
      </div>
    </div>
  );
};

export default HandwritingOptions;
