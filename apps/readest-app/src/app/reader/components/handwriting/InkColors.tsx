import React from 'react';
import { FaCheck } from 'react-icons/fa';

import { HANDWRITING_COLORS, MARKER_COLORS } from '@/services/handwriting/model';
import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';

interface InkColorsProps {
  marker: boolean;
  /** The color in use; no swatch is checked without one. */
  color?: string;
  onSelectColor: (color: string) => void;
  /** Offers only this many, the one in use among them. */
  count?: number;
  /** What follows the swatches, and goes with them. */
  children?: React.ReactNode;
}

/** Swatches of the pen's or marker's colors, for a flex row. B&W e-ink has none to offer. */
const InkColors: React.FC<InkColorsProps> = ({ marker, color, onSelectColor, count, children }) => {
  const _ = useTranslation();
  const { settings } = useSettingsStore();
  const { isEink, isColorEink } = settings.globalViewSettings;
  const swatchSize = useResponsiveSize(20);
  const checkSize = useResponsiveSize(10);
  if (isEink && !isColorEink) return null;

  const colors: readonly string[] = marker ? MARKER_COLORS : HANDWRITING_COLORS;
  const offered = colors.slice(0, count);
  if (color && colors.includes(color) && !offered.includes(color)) offered.splice(-1, 1, color);
  return (
    <>
      {offered.map((hex) => (
        <button
          key={hex}
          type='button'
          aria-label={_('Ink Color')}
          aria-pressed={color === hex}
          onClick={() => onSelectColor(hex)}
          className='flex h-8 w-8 shrink-0 items-center justify-center p-0'
        >
          <span
            style={{ width: swatchSize, height: swatchSize, backgroundColor: hex }}
            className='flex items-center justify-center rounded-full'
          >
            {color === hex && <FaCheck size={checkSize} className='text-white' />}
          </span>
        </button>
      ))}
      {children}
    </>
  );
};

export default InkColors;
