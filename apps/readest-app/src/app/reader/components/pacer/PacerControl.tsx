'use client';

import clsx from 'clsx';
import React, { useEffect, useRef, useState } from 'react';
import { MdClose, MdPause, MdPlayArrow, MdReplay, MdRemove, MdAdd } from 'react-icons/md';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useReaderStore } from '@/store/readerStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { eventDispatcher } from '@/utils/event';
import { Insets } from '@/types/misc';
import { FoliateView } from '@/types/view';
import {
  PacerHighlightDraw,
  advancePacerSection,
  clearPacerHighlight,
  followPacerHighlight,
  showPacerHighlight,
} from '@/services/pacer/view';
import type {
  PacerController,
  PacerState,
  PacerWordDetail,
} from '@/services/pacer/PacerController';

const MIN_WPM = 40;
const MAX_WPM = 1000;
// One tap moves the speed by this much. The engine itself snaps to steps of 5.
const WPM_TAP = 25;

interface PacerControlProps {
  bookKey: string;
  gridInsets: Insets;
}

const PacerControl: React.FC<PacerControlProps> = ({ bookKey, gridInsets }) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const getView = useReaderStore((s) => s.getView);
  const getProgress = useReaderStore((s) => s.getProgress);
  const getViewSettings = useReaderStore((s) => s.getViewSettings);
  const getViewState = useReaderStore((s) => s.getViewState);
  const hoveredBookKey = useReaderStore((s) => s.hoveredBookKey);
  const getBookData = useBookDataStore((s) => s.getBookData);

  const [active, setActive] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [wpm, setWpm] = useState(250);

  const controllerRef = useRef<PacerController | null>(null);
  const activeRef = useRef(false);
  const sessionRef = useRef(0);
  const advancingRef = useRef(false);
  const followLockRef = useRef(false);
  const releaseFollowRef = useRef<(() => void) | null>(null);
  const drawRef = useRef<PacerHighlightDraw | null>(null);

  const getViewRef = useRef(getView);
  const getProgressRef = useRef(getProgress);
  const getViewSettingsRef = useRef(getViewSettings);
  const getViewStateRef = useRef(getViewState);
  const getBookDataRef = useRef(getBookData);
  const tRef = useRef(_);
  getViewRef.current = getView;
  getProgressRef.current = getProgress;
  getViewSettingsRef.current = getViewSettings;
  getViewStateRef.current = getViewState;
  getBookDataRef.current = getBookData;
  tRef.current = _;

  const releaseFollow = () => {
    releaseFollowRef.current?.();
    releaseFollowRef.current = null;
    followLockRef.current = false;
  };

  // A page turn takes a moment. Until it lands, the visible range is still the
  // old page, and following again would turn a second time.
  const lockFollow = (view: FoliateView) => {
    releaseFollow();
    followLockRef.current = true;
    const release = () => {
      followLockRef.current = false;
      clearTimeout(timer);
      view.removeEventListener('relocate', release);
      if (releaseFollowRef.current === release) releaseFollowRef.current = null;
    };
    const timer = setTimeout(release, 1000);
    releaseFollowRef.current = release;
    view.addEventListener('relocate', release);
  };

  useEffect(() => {
    const end = () => {
      sessionRef.current += 1;
      advancingRef.current = false;
      releaseFollow();
      activeRef.current = false;
      const view = getViewRef.current?.(bookKey);
      const controller = controllerRef.current;
      controllerRef.current = null;
      if (view) clearPacerHighlight(view);
      if (controller) controller.stop();
      setActive(false);
      setPlaying(false);
    };

    const onWord = (event: Event) => {
      const view = getViewRef.current?.(bookKey);
      const draw = drawRef.current;
      if (!view || !draw) return;
      const { range, docIndex } = (event as CustomEvent<PacerWordDetail>).detail;
      const painted = showPacerHighlight(view, range, docIndex, draw);
      if (!painted || followLockRef.current) return;
      const settings = getViewSettingsRef.current?.(bookKey);
      if (!settings) return;
      const visible = view.lastLocation?.range ?? getProgressRef.current?.(bookKey)?.range;
      const moved = followPacerHighlight(view, painted, visible, settings);
      if (moved && !view.renderer.scrolled) lockFollow(view);
    };

    const onState = (event: Event) => {
      const state = (event as CustomEvent<PacerState>).detail;
      setPlaying(state.playing);
      setWpm(state.wpm);
    };

    const onNext = async () => {
      const view = getViewRef.current?.(bookKey);
      const controller = controllerRef.current;
      if (!view || !controller || advancingRef.current) return;
      const session = sessionRef.current;
      advancingRef.current = true;
      releaseFollow();
      clearPacerHighlight(view);
      const moved = await advancePacerSection(view);
      advancingRef.current = false;
      if (session !== sessionRef.current || controllerRef.current !== controller) return;
      if (!moved) {
        end();
        return;
      }
      controller.start();
    };

    const onStop = () => {
      if (!controllerRef.current) return;
      // stop() itself fired this. Drop the controller before end() calls stop() again.
      controllerRef.current = null;
      end();
    };

    const onStart = async (event: CustomEvent) => {
      if (event.detail?.bookKey !== bookKey || activeRef.current) return;
      const view = getViewRef.current?.(bookKey);
      if (!view) {
        eventDispatcher.dispatch('toast', {
          message: tRef.current('Unable to start Pacer'),
          type: 'error',
        });
        return;
      }
      activeRef.current = true;
      await eventDispatcher.dispatch('tts-stop', { bookKey });
      await eventDispatcher.dispatch('rsvp-stop', { bookKey });
      if (getViewStateRef.current?.(bookKey)?.autoScrollEnabled) {
        await eventDispatcher.dispatch('autoscroll-toggle', { bookKey });
      }
      if (!activeRef.current) return;

      let PacerController: typeof import('@/services/pacer/PacerController').PacerController;
      let Overlayer: typeof import('foliate-js/overlayer.js').Overlayer;
      try {
        [{ PacerController }, { Overlayer }] = await Promise.all([
          import('@/services/pacer/PacerController'),
          import('foliate-js/overlayer.js'),
        ]);
      } catch (error) {
        console.error('Failed to start Pacer', error);
        activeRef.current = false;
        eventDispatcher.dispatch('toast', {
          message: tRef.current('Unable to start Pacer'),
          type: 'error',
        });
        return;
      }
      if (!activeRef.current) return;

      const book = getBookDataRef.current?.(bookKey)?.book;
      const language = book?.primaryLanguage || view.language?.canonical;
      const controller = new PacerController(view, language);
      drawRef.current = (rects, options) => Overlayer.highlight(rects, options);
      controllerRef.current = controller;
      sessionRef.current += 1;

      controller.addEventListener('pacer-word', onWord);
      controller.addEventListener('pacer-state-change', onState);
      controller.addEventListener('pacer-request-next-page', onNext);
      controller.addEventListener('pacer-stop', onStop);

      const progress = getProgressRef.current?.(bookKey);
      controller.start(progress?.location || undefined);
      if (!controller.state.playing) {
        end();
        eventDispatcher.dispatch('toast', {
          message: tRef.current('Unable to start Pacer'),
          type: 'error',
        });
        return;
      }
      setActive(true);
      setPlaying(true);
      setWpm(controller.state.wpm);
    };

    const onOtherMode = (event: CustomEvent) => {
      if (event.detail?.bookKey !== bookKey || !activeRef.current) return;
      end();
    };

    eventDispatcher.on('pacer-start', onStart);
    eventDispatcher.on('pacer-stop', onOtherMode);
    eventDispatcher.on('rsvp-start', onOtherMode);
    eventDispatcher.on('tts-speak', onOtherMode);

    return () => {
      eventDispatcher.off('pacer-start', onStart);
      eventDispatcher.off('pacer-stop', onOtherMode);
      eventDispatcher.off('rsvp-start', onOtherMode);
      eventDispatcher.off('tts-speak', onOtherMode);
      if (activeRef.current) end();
    };
    // The handlers read the latest view through refs. bookKey is the session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey]);

  if (!active) return null;

  // The footer claims this book while the pointer is over it. Step aside so
  // the bar is not drawn on top of the footer controls.
  const overFooter = hoveredBookKey === bookKey;

  const buttonClass = clsx(
    'flex items-center justify-center rounded-full p-1.5',
    'transition-all duration-200 ease-out',
    'not-eink:hover:bg-base-200 active:scale-90',
  );

  return (
    <div
      className={clsx(
        'absolute bottom-6 left-1/2 z-50 -translate-x-1/2',
        'transition-opacity duration-200',
        overFooter ? 'pointer-events-none opacity-0' : 'opacity-100',
      )}
      style={{
        paddingBottom: appService?.hasSafeAreaInset ? `${gridInsets.bottom * 0.33}px` : 0,
      }}
    >
      <div
        role='toolbar'
        aria-label={_('Pacer')}
        className={clsx(
          'text-base-content flex items-center gap-1 rounded-full px-3 py-1.5',
          'not-eink:bg-base-300 eink-bordered',
          'not-eink:border-base-content/10 not-eink:border',
          'shadow-xs backdrop-blur-md',
        )}
      >
        <button
          onClick={() => controllerRef.current?.setWpm(wpm - WPM_TAP)}
          disabled={wpm <= MIN_WPM}
          className={clsx(buttonClass, wpm <= MIN_WPM && 'opacity-30')}
          title={_('Slower')}
          aria-label={_('Slower')}
        >
          <MdRemove size={18} />
        </button>
        <div className='flex min-w-[3.5rem] items-center justify-center'>
          <span className='text-sm font-medium tabular-nums'>{wpm}</span>
        </div>
        <button
          onClick={() => controllerRef.current?.setWpm(wpm + WPM_TAP)}
          disabled={wpm >= MAX_WPM}
          className={clsx(buttonClass, wpm >= MAX_WPM && 'opacity-30')}
          title={_('Faster')}
          aria-label={_('Faster')}
        >
          <MdAdd size={18} />
        </button>

        <div className='bg-base-content/10 mx-1 h-4 w-px' />

        <button
          onClick={() => controllerRef.current?.backSentence()}
          className={buttonClass}
          title={_('Back One Sentence')}
          aria-label={_('Back One Sentence')}
        >
          <MdReplay size={18} />
        </button>

        <button
          onClick={() => {
            const controller = controllerRef.current;
            if (!controller) return;
            if (playing) controller.pause();
            else controller.resume();
          }}
          className={buttonClass}
          title={playing ? _('Pause') : _('Play')}
          aria-label={playing ? _('Pause') : _('Play')}
        >
          {playing ? <MdPause size={18} /> : <MdPlayArrow size={18} />}
        </button>

        <div className='bg-base-content/10 mx-1 h-4 w-px' />

        <button
          onClick={() => eventDispatcher.dispatch('pacer-stop', { bookKey })}
          className={buttonClass}
          title={_('Exit Pacer')}
          aria-label={_('Exit Pacer')}
        >
          <MdClose size={18} />
        </button>
      </div>
    </div>
  );
};

export default PacerControl;
