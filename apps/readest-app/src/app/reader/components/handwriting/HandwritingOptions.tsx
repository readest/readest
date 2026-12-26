import React, { useRef } from 'react';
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

/** The active tool's colors and widths. B&W e-ink has no colors to offer. */
const HandwritingOptions: React.FC<HandwritingOptionsProps> = ({
  tool,
  color,
  width,
  onSelectColor,
  onSelectWidth,
}) => {
  const _ = useTranslation();
  const slider = useRef<HTMLInputElement>(null);
  const marker = tool === 'marker';
  const min = marker ? 0.005 : HANDWRITING_WIDTHS[0];
  const max = (marker ? MARKER_WIDTHS : HANDWRITING_WIDTHS).at(-1)!;

  const stepButton = (increase: boolean) => (
    <button
      type='button'
      aria-label={increase ? _('Increase') : _('Decrease')}
      disabled={increase ? width >= max : width <= min}
      className='btn btn-circle btn-ghost eink-bordered size-11 shrink-0'
      onClick={() => {
        const input = slider.current!;
        input.stepUp(increase ? 1 : -1);
        onSelectWidth(input.valueAsNumber);
      }}
    >
      {increase ? <FiPlus /> : <FiMinus />}
    </button>
  );

  return (
    <div className='flex flex-col gap-3'>
      <div className='flex flex-wrap items-center empty:hidden'>
        <InkColors marker={marker} color={color} onSelectColor={onSelectColor} />
      </div>
      <div className='flex flex-wrap items-center justify-between'>
        {marker && stepButton(false)}
        <input
          ref={slider}
          type='range'
          aria-label={_('Pen Size')}
          min={min}
          max={max}
          step={0.0005}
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
