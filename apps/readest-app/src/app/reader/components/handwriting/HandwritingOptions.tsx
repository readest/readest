import React from 'react';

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
  const widths = tool === 'marker' ? MARKER_WIDTHS : HANDWRITING_WIDTHS;

  return (
    <div className='flex flex-col gap-3'>
      <div className='flex flex-wrap items-center empty:hidden'>
        <InkColors marker={tool === 'marker'} color={color} onSelectColor={onSelectColor} />
      </div>
      <input
        type='range'
        aria-label={_('Pen Size')}
        min={widths[0]}
        max={widths[widths.length - 1]}
        step={0.0005}
        value={width}
        onChange={(event) => onSelectWidth(Number(event.target.value))}
        className='range range-xs eink-bordered w-40 max-w-full'
      />
    </div>
  );
};

export default HandwritingOptions;
