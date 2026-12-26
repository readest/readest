'use client';

import clsx from 'clsx';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  MdAdd,
  MdClose,
  MdOpenInFull,
  MdPause,
  MdPlayArrow,
  MdRemove,
  MdReplay,
} from 'react-icons/md';
import { Overlayer } from 'foliate-js/overlayer.js';
import { useEnv } from '@/context/EnvContext';
import { useReaderStore } from '@/store/readerStore';
import { useThemeStore } from '@/store/themeStore';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import { useTranslation } from '@/hooks/useTranslation';
import { eventDispatcher } from '@/utils/event';
import { RSVPController, RsvpState } from '@/services/rsvp';
import { ViewSettings } from '@/types/book';
import { Insets } from '@/types/misc';
import { FoliateView } from '@/types/view';
import {
  getAnnotationOverlayColor,
  getRangeWritingMode,
  isVerticalWritingMode,
} from '../../utils/annotatorUtil';
import { followInScrolledView, isRendered } from '../../utils/followRange';

export const RSVP_IN_PAGE_HIGHLIGHT_KEY = 'rsvp-in-page';
// Read Aloud's default highlight, so the word being read looks the same in both.
const HIGHLIGHT_COLOR = '#808080';
const INITIAL_SHOW_DURATION = 2500;
const HIDE_DELAY = 2000;

interface PageOverlayer {
  add: (
    key: string,
    range: Range,
    draw: typeof Overlayer.highlight,
    options: { color: string; vertical?: boolean },
  ) => void;
  remove: (key: string) => void;
}

const overlayerOf = (content: { overlayer?: unknown }) =>
  content.overlayer as PageOverlayer | undefined;

const clearHighlight = (view: FoliateView) => {
  for (const content of view.renderer.getContents()) {
    overlayerOf(content)?.remove(RSVP_IN_PAGE_HIGHLIGHT_KEY);
  }
};

// The page text of what RSVP shows now: the current word, or the chunk it starts.
const getChunkRange = (controller: RSVPController) => {
  const { words } = controller.currentState;
  const shown = controller.currentChunkIndices.map((i) => words[i]).filter((w) => w?.range);
  const first = shown[0];
  const last = shown[shown.length - 1];
  if (!first?.range || !last?.range || first.docIndex === undefined) return null;
  const range = first.range.cloneRange();
  range.setEnd(last.range.endContainer, last.range.endOffset);
  return { range, docIndex: first.docIndex };
};

// Turn the page or scroll once the range leaves the view, as Read Aloud
// follows the spoken word.
const followRange = (
  view: FoliateView,
  range: Range,
  viewSettings: ViewSettings,
  visibleRange?: Range | null,
) => {
  if (!isRendered(range)) return;
  const { renderer } = view;
  if (renderer.scrolled && view.book.rendition?.layout === 'pre-paginated') {
    // A scrolled PDF page has no scrollToAnchor, and its text is measured from
    // the page: centre the word once it leaves the view, as foliate centres a
    // search match.
    const el = range.startContainer.parentElement;
    const scroller = renderer as unknown as Element;
    const { scrollTop, scrollLeft } = scroller;
    el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (scroller.scrollTop !== scrollTop || scroller.scrollLeft !== scrollLeft) {
      el?.scrollIntoView({ block: 'center', inline: 'center' });
    }
    return;
  }
  if (renderer.scrolled) {
    followInScrolledView(view, range, viewSettings);
    return;
  }
  if (!visibleRange) return;
  try {
    const ahead = range.compareBoundaryPoints(Range.END_TO_START, visibleRange) > 0;
    const behind = range.compareBoundaryPoints(Range.START_TO_END, visibleRange) < 0;
    if (ahead || behind) renderer.scrollToAnchor?.(range);
  } catch {
    // The ranges belong to different sections while the next one loads.
  }
};

interface RSVPInPageProps {
  bookKey: string;
  controller: RSVPController;
  gridInsets: Insets;
  playing: boolean;
  onTogglePlay: () => void;
  /** Back to the full-screen display. */
  onShowOverlay: () => void;
  onClose: () => void;
  onRequestNextPage: () => void;
}

// Speed Reading in the page (#8182): the word RSVP would flash is highlighted
// in the book's own text, and the view follows it. The pill is Auto Scroll's:
// it fades while words advance, and a tap on the page pauses and brings it back.
const RSVPInPage: React.FC<RSVPInPageProps> = ({
  bookKey,
  controller,
  gridInsets,
  playing,
  onTogglePlay,
  onShowOverlay,
  onClose,
  onRequestNextPage,
}) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const { hoveredBookKey, getView, getViewState, getProgress, getViewSettings } = useReaderStore();
  const { isDarkMode } = useThemeStore();
  const iconSize = useResponsiveSize(18);
  const [wpm, setWpm] = useState(controller.currentState.wpm);
  const [countdown, setCountdown] = useState(controller.currentCountdown);

  useEffect(() => {
    // Follow only when the highlight moves, so changing the speed while paused
    // leaves a page the reader turned to alone. A new word list (a reloaded
    // section) draws again even on the same word.
    let shownKey = '';
    let shownWords: RsvpState['words'] | null = null;
    const show = () => {
      const view = getView(bookKey);
      if (!view) return;
      const chunk = getChunkRange(controller);
      const key = chunk ? `${chunk.docIndex}:${controller.currentChunkIndices.join(',')}` : '';
      const { words } = controller.currentState;
      if (key === shownKey && words === shownWords) return;
      shownKey = key;
      shownWords = words;
      clearHighlight(view);
      if (!chunk) return;
      const content = view.renderer.getContents().find((c) => c.index === chunk.docIndex);
      const viewSettings = getViewSettings(bookKey);
      if (!content || !viewSettings) return;
      const isBwEink = viewSettings.isEink && !viewSettings.isColorEink;
      const color = getAnnotationOverlayColor('highlight', HIGHLIGHT_COLOR, {
        isBwEink,
        isDarkMode,
      });
      const writingMode = getRangeWritingMode(content.doc, chunk.range);
      const vertical = writingMode
        ? isVerticalWritingMode(writingMode)
        : Boolean(viewSettings.vertical);
      overlayerOf(content)?.add(
        RSVP_IN_PAGE_HIGHLIGHT_KEY,
        chunk.range,
        Overlayer.highlight,
        vertical ? { color, vertical: true } : { color },
      );
      followRange(view, chunk.range, viewSettings, getProgress(bookKey)?.range as Range);
    };
    const handleStateChange = (e: Event) => {
      setWpm((e as CustomEvent<RsvpState>).detail.wpm);
      show();
    };
    const handleCountdownChange = (e: Event) => {
      setCountdown((e as CustomEvent<number | null>).detail);
    };
    show();
    controller.addEventListener('rsvp-state-change', handleStateChange);
    controller.addEventListener('rsvp-countdown-change', handleCountdownChange);
    return () => {
      controller.removeEventListener('rsvp-state-change', handleStateChange);
      controller.removeEventListener('rsvp-countdown-change', handleCountdownChange);
      const view = getView(bookKey);
      if (view) clearHighlight(view);
    };
  }, [bookKey, controller, isDarkMode, getView, getProgress, getViewSettings]);

  useEffect(() => {
    controller.addEventListener('rsvp-request-next-page', onRequestNextPage);
    return () => controller.removeEventListener('rsvp-request-next-page', onRequestNextPage);
  }, [controller, onRequestNextPage]);

  // A tap on the page pauses or resumes, instead of turning the page under the
  // highlight. Escape exits, from the page or from the window.
  useEffect(() => {
    const handleTap = (event: CustomEvent) => {
      const target = (event.detail as { bookKey?: string } | undefined)?.bookKey;
      if (target && target !== bookKey) return false;
      onTogglePlay();
      return true;
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    const handleMessage = (msg: MessageEvent) => {
      if (
        msg.data?.type === 'iframe-keydown' &&
        msg.data.bookKey === bookKey &&
        msg.data.key === 'Escape'
      ) {
        onClose();
      }
    };
    eventDispatcher.onSync('iframe-single-click', handleTap);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('message', handleMessage);
    return () => {
      eventDispatcher.offSync('iframe-single-click', handleTap);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('message', handleMessage);
    };
  }, [bookKey, onTogglePlay, onClose]);

  // Auto Scroll moves the same page: starting either one ends the other.
  const autoScrolling = useReaderStore((s) => !!s.viewStates[bookKey]?.autoScrollEnabled);
  const wasAutoScrollingRef = useRef(autoScrolling);
  useEffect(() => {
    if (getViewState(bookKey)?.autoScrollEnabled) {
      eventDispatcher.dispatch('autoscroll-toggle', { bookKey });
    }
  }, [bookKey, getViewState]);
  useEffect(() => {
    if (autoScrolling && !wasAutoScrollingRef.current) onClose();
    wasAutoScrollingRef.current = autoScrolling;
  }, [autoScrolling, onClose]);

  const [isBarVisible, setIsBarVisible] = useState(true);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isHoveredRef = useRef(false);
  const playingRef = useRef(playing);
  playingRef.current = playing;

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = null;
  }, []);

  const startHideTimer = useCallback(
    (delay: number = HIDE_DELAY) => {
      clearHideTimer();
      hideTimerRef.current = setTimeout(() => {
        if (!isHoveredRef.current && playingRef.current) setIsBarVisible(false);
      }, delay);
    },
    [clearHideTimer],
  );

  useEffect(() => {
    if (playing) {
      startHideTimer(INITIAL_SHOW_DURATION);
    } else {
      clearHideTimer();
      setIsBarVisible(true);
    }
    return clearHideTimer;
  }, [playing, startHideTimer, clearHideTimer]);

  useEffect(() => {
    let lastMoveTime = 0;
    const handleMouseMove = () => {
      const now = Date.now();
      if (now - lastMoveTime < 100) return;
      lastMoveTime = now;
      setIsBarVisible(true);
      startHideTimer();
    };
    window.addEventListener('mousemove', handleMouseMove, { passive: true });
    return () => window.removeEventListener('mousemove', handleMouseMove);
  }, [startHideTimer]);

  const isVisible = isBarVisible && hoveredBookKey !== bookKey;

  const buttonClass = clsx(
    'flex items-center justify-center rounded-full p-1.5',
    'transition-all duration-200 ease-out',
    'not-eink:hover:bg-base-200 active:scale-90',
  );

  return (
    <div
      className={clsx(
        'absolute bottom-6 left-1/2 z-50 in-data-under-toolbar:z-0 -translate-x-1/2',
        'transition-[opacity,filter,transform] duration-200 ease-out',
        isVisible
          ? 'pointer-events-auto translate-y-0 scale-100 opacity-100 blur-0'
          : 'pointer-events-none translate-y-4 scale-90 opacity-0 blur-xs',
      )}
      style={{
        paddingBottom: appService?.hasSafeAreaInset ? `${gridInsets.bottom * 0.33}px` : 0,
      }}
      onMouseEnter={() => {
        isHoveredRef.current = true;
        clearHideTimer();
        setIsBarVisible(true);
      }}
      onMouseLeave={() => {
        isHoveredRef.current = false;
        startHideTimer();
      }}
    >
      <div
        role='toolbar'
        aria-label={_('Speed Reading')}
        className={clsx(
          'text-base-content flex items-center gap-1 rounded-full px-3 py-1.5',
          'not-eink:bg-base-300 eink-bordered',
          'not-eink:border-base-content/10 not-eink:border',
          'shadow-xs backdrop-blur-md',
        )}
      >
        <button
          onClick={() => controller.decreaseSpeed()}
          className={buttonClass}
          title={_('Decrease speed')}
          aria-label={_('Decrease speed')}
        >
          <MdRemove size={iconSize} />
        </button>
        <div className='flex min-w-[3.5rem] items-center justify-center'>
          <span className='text-sm font-medium tabular-nums'>{wpm}</span>
        </div>
        <button
          onClick={() => controller.increaseSpeed()}
          className={buttonClass}
          title={_('Increase speed')}
          aria-label={_('Increase speed')}
        >
          <MdAdd size={iconSize} />
        </button>

        <div className='bg-base-content/10 mx-1 h-4 w-px' />

        <button
          onClick={() => controller.skipBackward(15)}
          className={buttonClass}
          title={_('Skip back 15 words')}
          aria-label={_('Skip back 15 words')}
        >
          <MdReplay size={iconSize} />
        </button>
        <button
          onClick={onTogglePlay}
          className={buttonClass}
          title={playing ? _('Pause') : _('Play')}
          aria-label={playing ? _('Pause') : _('Play')}
        >
          {countdown !== null ? (
            <span
              className='flex items-center justify-center text-sm font-semibold tabular-nums'
              style={{ width: iconSize, height: iconSize }}
            >
              {countdown}
            </span>
          ) : playing ? (
            <MdPause size={iconSize} />
          ) : (
            <MdPlayArrow size={iconSize} />
          )}
        </button>

        <div className='bg-base-content/10 mx-1 h-4 w-px' />

        <button
          onClick={onShowOverlay}
          className={buttonClass}
          title={_('Exit In-Page')}
          aria-label={_('Exit In-Page')}
        >
          <MdOpenInFull size={iconSize} />
        </button>
        <button
          onClick={onClose}
          className={buttonClass}
          title={_('Close Speed Reading')}
          aria-label={_('Close Speed Reading')}
        >
          <MdClose size={iconSize} />
        </button>
      </div>
    </div>
  );
};

export default RSVPInPage;
