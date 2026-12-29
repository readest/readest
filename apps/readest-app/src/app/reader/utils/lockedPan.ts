import type { ViewSettings } from '@/types/book';
import type { FoliateView } from '@/types/view';
import { panelRenderers } from './pageOverflow';

// The `BookConfig.panX` to keep for a view: where a zoomed fixed-layout page is
// panned while the horizontal pan lock holds it, so reopening the book can put
// it back instead of making the reader crop the side margins out again.
export const getLockedPanX = (
  view: FoliateView | null,
  viewSettings: ViewSettings | null,
): number | undefined => {
  if (!view || !viewSettings?.lockHorizontalPan || panelRenderers.has(view.renderer))
    return undefined;
  return view.renderer.panX ?? undefined;
};
