import type { FoliateView } from '@/types/view';
import { eventDispatcher } from '@/utils/event';

/**
 * Announces a page turn the reader asks for, before it is made. True when the
 * card that offers the next book of a series takes it (see NextBookCard). The
 * turns Read Aloud, Auto Scroll and the auto page turn make aren't announced.
 */
export const isTurnTaken = (view: FoliateView, forward: boolean) =>
  eventDispatcher.dispatchSync('reader-turn', { view, forward });
