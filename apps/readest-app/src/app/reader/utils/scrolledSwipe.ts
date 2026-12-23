import { viewPagination } from '@/app/reader/hooks/usePagination';
import type { ViewSettings } from '@/types/book';
import type { FoliateView } from '@/types/view';
import { claimScroller, type TurnPage } from '@/utils/swipePaging';

/** In e-ink mode, a swipe along a scrolled book turns its page as the page keys do. */
export const claimScrolledBook = (
  view: FoliateView | null,
  viewSettings: ViewSettings | null | undefined,
  target: Element,
  dx: number,
  dy: number,
): TurnPage | undefined => {
  if (!view || !viewSettings?.isEink || !view.renderer.scrolled) return;
  // The finger may be on its way to select more.
  if (target.ownerDocument.getSelection()?.isCollapsed === false) return;
  const inner = claimScroller(target, dx, dy);
  if (inner) return inner;
  const isSideways =
    viewSettings.vertical ||
    (viewSettings.scrolledDirection === 'horizontal' &&
      view.book.rendition?.layout === 'pre-paginated');
  if (Math.abs(dx) > Math.abs(dy) !== isSideways) return;
  const on = isSideways && viewSettings.rtl ? -1 : 1;
  return (direction) => void viewPagination(view, viewSettings, direction === on ? 'down' : 'up');
};
