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
}

/** Swatches of the pen's or marker's colors. B&W e-ink has no colors to offer. */
const InkColors: React.FC<InkColorsProps> = ({ marker, color, onSelectColor }) => {
  const _ = useTranslation();
  const { settings } = useSettingsStore();
  const { isEink, isColorEink } = settings.globalViewSettings;
  const swatchSize = useResponsiveSize(20);
  const checkSize = useResponsiveSize(10);
  if (isEink && !isColorEink) return null;

  return (
    <div className='flex items-center gap-1.5'>
      {(marker ? MARKER_COLORS : HANDWRITING_COLORS).map((hex) => (
        <button
          key={hex}
          type='button'
          aria-label={_('Ink Color')}
          aria-pressed={color === hex}
          onClick={() => onSelectColor(hex)}
          style={{ width: swatchSize, height: swatchSize, backgroundColor: hex }}
          className='flex shrink-0 items-center justify-center rounded-full p-0'
        >
          {color === hex && <FaCheck size={checkSize} className='text-white' />}
        </button>
      ))}
    </div>
  );
};

export default InkColors;
