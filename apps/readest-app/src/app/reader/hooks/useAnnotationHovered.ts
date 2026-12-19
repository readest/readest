import { useCallback, useSyncExternalStore } from 'react';
import { FoliateView } from '@/types/view';

// Whether the mouse is over a highlight in the book. The strips that reveal the
// bars on hover let the pointer through while it is, so a highlight under them
// still takes the click. It changes without a render, so a bar that read it
// while rendering kept its strip off after the pointer had left (#8596).
export const useAnnotationHovered = (view: FoliateView | null) => {
  const subscribe = useCallback(
    (onChange: () => void) => {
      view?.addEventListener('hover-annotation', onChange);
      return () => view?.removeEventListener('hover-annotation', onChange);
    },
    [view],
  );
  return useSyncExternalStore(subscribe, () => !!view?.annotationHovered);
};
