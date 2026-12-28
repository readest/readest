import React from 'react';

/** The grip in the bottom-end corner of a popup or panel, for its `gripProps`. */
const ResizeGrip: React.FC<React.HTMLAttributes<HTMLDivElement>> = (props) => (
  // The container is its containing block. The 16px icon sits 4px in from the
  // corner, and its 32px hit area (DESIGN.md's minimum) reaches 12px past the
  // edges, so inside it takes the lowest 20px.
  <div
    {...props}
    aria-hidden
    className='text-base-content/40 absolute -bottom-3 -end-3 z-20 h-8 w-8 cursor-nwse-resize touch-none rtl:cursor-nesw-resize'
  >
    <svg viewBox='0 0 16 16' className='absolute bottom-4 end-4 h-4 w-4 rtl:-scale-x-100'>
      <path
        d='M15 6 6 15M15 11l-4 4'
        stroke='currentColor'
        strokeWidth='1.5'
        strokeLinecap='round'
      />
    </svg>
  </div>
);

export default ResizeGrip;
