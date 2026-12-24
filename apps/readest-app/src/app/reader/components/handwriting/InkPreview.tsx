import React, { useMemo } from 'react';

import type { BookNote } from '@/types/book';
import { inkPreviewOf } from '@/services/handwriting/inkPreview';

interface InkPreviewProps {
  drawing: Pick<BookNote, 'ink' | 'inkMeta'>;
  maxHeight: number;
}

/** A drawing on paper, light in every theme since its ink is dark in every theme. */
const InkPreview: React.FC<InkPreviewProps> = ({ drawing, maxHeight }) => {
  const { ink, inkMeta } = drawing;
  const preview = useMemo(() => inkPreviewOf({ ink, inkMeta }), [ink, inkMeta]);
  if (!preview) return null;
  const { viewBox, width, height, strokes } = preview;
  return (
    <div className='border-base-300 eink:border-base-content w-fit max-w-full rounded-md border bg-white p-1.5'>
      <svg
        viewBox={viewBox}
        width={width}
        height={height}
        preserveAspectRatio='xMinYMid meet'
        className='max-w-full'
        style={{ maxHeight }}
        fill='none'
        strokeLinejoin='round'
        aria-hidden='true'
      >
        {strokes.map(({ d, color, width: strokeWidth, marker }, i) => (
          <path
            key={i}
            d={d}
            stroke={color}
            strokeWidth={strokeWidth}
            strokeLinecap={marker ? 'butt' : 'round'}
            opacity={marker ? 0.45 : undefined}
          />
        ))}
      </svg>
    </div>
  );
};

export default InkPreview;
