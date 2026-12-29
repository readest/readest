import clsx from 'clsx';
import { useEffect, useId, useRef, useState } from 'react';
import type { Book } from '@/types/book';
import type { Insets } from '@/types/misc';
import type { FoliateView } from '@/types/view';
import BookCover from '@/components/BookCover';
import { useEnv } from '@/context/EnvContext';
import { useBookTransferActions } from '@/app/library/hooks/useBookTransferActions';
import { useKeyDownActions } from '@/hooks/useKeyDownActions';
import { useMakeBookAvailable } from '@/hooks/useMakeBookAvailable';
import { useTranslation } from '@/hooks/useTranslation';
import { getBookshelfField } from '@/services/bookshelves/fields';
import { useBookDataStore } from '@/store/bookDataStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useReaderStore } from '@/store/readerStore';
import { formatTitle, seriesLabel } from '@/utils/book';
import { eventDispatcher } from '@/utils/event';
import { missingBetween, nextInSeries, otherEdition } from '@/utils/series';
import { applyPageTurnAttributes, hasActiveSelection } from '../hooks/useCapturedTurn';
import { useTouchInterceptor } from '../hooks/useTouchInterceptor';
import { isTurnTaken } from '../utils/readerTurn';
import {
  getTTSMiniPlayerBottomOffset,
  TTS_MINI_PLAYER_HEIGHT,
} from '../utils/ttsMiniPlayerPosition';
import { createWheelGestureDetector, getEventTime } from '../utils/wheelGesture';

// Turns that follow one another faster than this come from one held key.
const HELD_KEY_MS = 200;
// The second tap of a quick pair doesn't open the book the first one offered.
const SEEN_MS = 600;
const SWIPE_MIN_PX = 30;

const noop = () => {};

/**
 * Offers the next book of the series to a reader who turns forward on the last
 * page. Turning forward once more opens it, turning back puts the card away.
 */
export default function NextBookCard({
  bookKey,
  gridInsets,
}: {
  bookKey: string;
  gridInsets: Insets;
}) {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const view = useReaderStore((s) => s.getView(bookKey));
  const viewState = useReaderStore((s) => s.viewStates[bookKey]);
  const isToolbarShown = useReaderStore((s) => s.hoveredBookKey === bookKey);
  const setHoveredBookKey = useReaderStore((s) => s.setHoveredBookKey);
  const getBookData = useBookDataStore((s) => s.getBookData);
  const updateBook = useLibraryStore((s) => s.updateBook);
  const { handleBookDownload } = useBookTransferActions(envConfig, appService, updateBook, noop);
  const makeBookAvailable = useMakeBookAvailable({ setLoading: noop, handleBookDownload });
  const [next, setNext] = useState<Book | null>(null);
  const [isOpening, setIsOpening] = useState(false);
  const nextRef = useRef(next);
  const isOpeningRef = useRef(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const shownAtRef = useRef(0);
  const lastForwardAtRef = useRef(0);
  const swipeFromEndRef = useRef(false);
  const labelId = useId();

  const settings = viewState?.viewSettings;
  const isFixedLayout = !!getBookData(bookKey)?.isFixedLayout;

  const show = (book: Book | null) => {
    nextRef.current = book;
    setNext(book);
  };

  const close = () => {
    if (cardRef.current?.contains(document.activeElement)) view?.renderer.focusView?.();
    show(null);
  };

  const openNext = async () => {
    const book = nextRef.current;
    if (!book || isOpeningRef.current || Date.now() - shownAtRef.current < SEEN_MS) return;
    isOpeningRef.current = true;
    setIsOpening(true);
    const shownAt = shownAtRef.current;
    try {
      // Put away or left while it was downloading: the reader stays where it is.
      if ((await makeBookAvailable(book)) && nextRef.current && shownAtRef.current === shownAt) {
        await eventDispatcher.dispatch('read-next-book', { bookHash: book.hash });
      }
    } finally {
      isOpeningRef.current = false;
      setIsOpening(false);
    }
  };

  const takeTurn = (turn: { view: FoliateView; forward: boolean }): boolean => {
    if (!view || turn.view !== view) return false;
    const now = Date.now();
    const isHeld = now - lastForwardAtRef.current < HELD_KEY_MS;
    if (turn.forward) lastForwardAtRef.current = now;
    if (nextRef.current) {
      if (!turn.forward) close();
      else if (!isHeld) void openNext();
      return true;
    }
    if (!turn.forward || isHeld || !view.renderer.atEnd || viewState?.drawingEnabled) return false;
    if (useReaderStore.getState().bookKeys.length !== 1) return false;
    const { book } = getBookData(bookKey) ?? {};
    const following = book && nextInSeries(book, useLibraryStore.getState().visibleLibrary);
    if (!following) return false;
    shownAtRef.current = now;
    setHoveredBookKey('');
    show(following);
    return true;
  };
  const takeTurnRef = useRef(takeTurn);
  takeTurnRef.current = takeTurn;

  useEffect(() => {
    const onTurn = (event: CustomEvent) => takeTurnRef.current(event.detail);
    eventDispatcher.onSync('reader-turn', onTurn);
    return () => {
      eventDispatcher.offSync('reader-turn', onTurn);
      nextRef.current = null;
    };
  }, []);

  // A drag on the last page has nowhere to go, so the page views announce no
  // turn for it, nor for a scroll that goes on past the bottom. Both count only
  // when they start there: the one that gets there is just reading.
  useTouchInterceptor(
    `next-book-${bookKey}`,
    (key, { phase, deltaX, deltaY }) => {
      if (key !== bookKey || !view || !settings) return false;
      const { renderer } = view;
      if (phase === 'start') swipeFromEndRef.current = renderer.atEnd;
      if (phase !== 'end' || !swipeFromEndRef.current) return false;
      // A paged fixed-layout book turns its own swipes (see usePagination).
      if (!settings.scrolled && (isFixedLayout || settings.disableSwipe)) return false;
      if (renderer.scrollLocked || hasActiveSelection(view)) return false;
      const isUpright =
        settings.scrolled && !settings.vertical && settings.scrolledDirection !== 'horizontal';
      const along = isUpright ? deltaY : settings.rtl ? -deltaX : deltaX;
      const across = isUpright ? deltaX : deltaY;
      if (Math.abs(along) < SWIPE_MIN_PX || Math.abs(along) < Math.abs(across)) return false;
      return isTurnTaken(view, along < 0);
    },
    1,
  );

  useEffect(() => {
    if (!view) return;
    const gesture = createWheelGestureDetector();
    const onWheel = ({ deltaX, deltaY, deltaMode, ctrlKey }: WheelEvent, eventTime: number) => {
      if (!view.renderer.scrolled || ctrlKey) return;
      const timeStamp = Date.now();
      if (!view.renderer.atEnd) return gesture.suppress(timeStamp, eventTime);
      const flip = gesture.feed({ deltaX, deltaY, deltaMode, timeStamp, eventTime });
      if (flip && flip.deltaY > 0) isTurnTaken(view, true);
    };
    // Scrolled pages get the wheel themselves, or their view while they move.
    const onMessage = ({ data }: MessageEvent) => {
      if (data?.type === 'iframe-wheel' && data.bookKey === bookKey) onWheel(data, data.eventTime);
    };
    const onViewWheel = (event: WheelEvent) => onWheel(event, getEventTime(event));
    view.addEventListener('wheel', onViewWheel, { passive: true });
    window.addEventListener('message', onMessage);
    return () => {
      view.removeEventListener('wheel', onViewWheel);
      window.removeEventListener('message', onMessage);
    };
  }, [view, bookKey]);

  useKeyDownActions({ onCancel: close, enabled: !!next });

  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!next || !view) return;
    buttonRef.current?.focus({ preventScroll: true });
    // What is tapped on the page itself comes as a turn.
    const onPointerDown = (event: PointerEvent) => {
      const cell = document.getElementById(`gridcell-${bookKey}`);
      if (!cell?.contains(event.target as Node)) closeRef.current();
    };
    const onRelocate = () => {
      if (!view.renderer.atEnd) closeRef.current();
    };
    // The ruler takes a turn back for itself while it can move up the page.
    const onRulerMove = (event: CustomEvent) =>
      event.detail.direction === 'backward' && isTurnTaken(view, false);
    document.addEventListener('pointerdown', onPointerDown, true);
    view.addEventListener('relocate', onRelocate);
    eventDispatcher.onSync('reading-ruler-move', onRulerMove);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      view.removeEventListener('relocate', onRelocate);
      eventDispatcher.offSync('reading-ruler-move', onRulerMove);
    };
  }, [next, view, bookKey]);

  // A swipe back closes the card, so the page views must not turn on it too.
  const holdsSwipes = !!next && !isFixedLayout && !settings?.scrolled;
  useEffect(() => {
    if (!holdsSwipes || !view || !settings) return;
    view.renderer.setAttribute('no-swipe', '');
    return () => applyPageTurnAttributes(view, settings, false);
  }, [holdsSwipes, view, settings]);

  const { book } = getBookData(bookKey) ?? {};
  if (!next || !book || !settings) return null;

  const missing = missingBetween(book, next);
  const { translator, publisher } = otherEdition(book, next);
  const isInCloud = getBookshelfField('availability')?.read(next) === 'cloud';
  // Above the toolbar and the Read Aloud player while they show.
  const barTop = getTTSMiniPlayerBottomOffset(settings, {
    barVisible: isToolbarShown,
    usesMobileBar: true,
  });
  const bottomOffset = viewState?.ttsEnabled
    ? barTop + TTS_MINI_PLAYER_HEIGHT + 8
    : isToolbarShown
      ? barTop
      : 16;
  const bottomInset = appService?.hasSafeAreaInset ? gridInsets.bottom * 0.33 : 0;
  const notes = [
    missing &&
      (missing[0] === missing[1]
        ? _("#{{number}} isn't in your library", { number: missing[0] })
        : _("#{{first}}–#{{last}} aren't in your library", {
            first: missing[0],
            last: missing[1],
          })),
    translator && _('Translator: {{translator}}', { translator }),
    publisher && _('Publisher: {{publisher}}', { publisher }),
    isInCloud && _('In the cloud'),
  ].filter(Boolean);

  return (
    <div
      className='clear-navigation-buttons pointer-events-none absolute z-20 in-data-under-toolbar:z-0 flex justify-center px-4 sm:mb-2'
      style={{
        left: gridInsets.left,
        right: gridInsets.right,
        bottom: bottomInset + bottomOffset,
      }}
    >
      <div
        ref={cardRef}
        role='dialog'
        aria-labelledby={labelId}
        // A key held down on the button would go on to open the book.
        onKeyDown={(event) => event.repeat && event.preventDefault()}
        className='eink-bordered bg-base-100 border-base-300 pointer-events-auto flex w-full max-w-[415px] items-center gap-3 rounded-2xl border p-3 shadow-lg'
      >
        <div aria-hidden className='relative h-[78px] w-[52px] shrink-0 overflow-hidden rounded-md'>
          <BookCover book={next} mode='list' coverFit='crop' imageClassName='rounded-md' />
        </div>
        <div id={labelId} className='flex min-w-0 flex-1 flex-col items-start'>
          <p className='text-base-content/70 max-w-full truncate text-sm'>
            {_('Next in {{series}}', { series: book.metadata?.series })}
          </p>
          <p dir='auto' className='max-w-full truncate font-semibold'>
            {`#${seriesLabel(next)} ${formatTitle(next.title)}`}
          </p>
          {notes.map((note) => (
            <p key={note as string} className='text-base-content/70 max-w-full text-sm break-words'>
              {note}
            </p>
          ))}
        </div>
        <button
          ref={buttonRef}
          type='button'
          aria-busy={isOpening}
          onClick={openNext}
          className='btn btn-contrast relative h-11 min-h-11 shrink-0 px-5'
        >
          <span className={clsx(isOpening && 'invisible')}>
            {isInCloud ? _('Download') : _('Read')}
          </span>
          {isOpening && <span className='loading loading-spinner loading-sm absolute' />}
        </button>
      </div>
    </div>
  );
}
