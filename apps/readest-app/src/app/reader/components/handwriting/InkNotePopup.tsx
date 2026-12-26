import React from 'react';

import type { Insets } from '@/types/misc';
import type { PageRect } from '@/services/handwriting/coords';
import { useKeyDownActions } from '@/hooks/useKeyDownActions';
import { useTranslation } from '@/hooks/useTranslation';
import type { PlacedNote } from '../../utils/inkNotes';
import InkPreview from './InkPreview';

/** Space (CSS px) between the note and its mark, and the note and the book's edges. */
const GAP = 8;

interface InkNotePopupProps {
  /** A folded margin note. */
  note: PlacedNote;
  cellRect: PageRect;
  gridInsets: Insets;
  onClose: () => void;
}

/** A folded margin note as it was written, over the text until the next tap. */
const InkNotePopup: React.FC<InkNotePopupProps> = ({ note, cellRect, gridInsets, onClose }) => {
  const _ = useTranslation();
  const ref = useKeyDownActions({ onCancel: onClose });
  const top = note.rect.top - cellRect.top;
  const below = top + note.rect.height + GAP;
  const upper = top < cellRect.height / 2;
  const maxHeight = upper
    ? cellRect.height - gridInsets.bottom - below - GAP
    : top - gridInsets.top - 2 * GAP;

  return (
    <div ref={ref} data-ink-exclude className='absolute inset-0 z-40'>
      <button
        type='button'
        aria-label={_('Close')}
        className='absolute inset-0 h-full w-full cursor-default'
        onClick={onClose}
      />
      <div
        role='dialog'
        aria-label={_('Drawing')}
        className='not-eink:shadow-lg pointer-events-none absolute'
        style={{
          ...(upper ? { top: below } : { bottom: cellRect.height - top + GAP }),
          maxWidth: cellRect.width - gridInsets.left - gridInsets.right - 2 * GAP,
          ...(note.frame.side === 'L'
            ? { left: gridInsets.left + GAP }
            : { right: gridInsets.right + GAP }),
        }}
      >
        <InkPreview drawing={{ ink: note.strokes }} maxHeight={maxHeight - 2 * GAP} />
      </div>
    </div>
  );
};

export default InkNotePopup;
