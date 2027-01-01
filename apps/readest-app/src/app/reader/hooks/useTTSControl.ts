import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useAuth } from '@/context/AuthContext';
import { useThemeStore } from '@/store/themeStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { useReaderStore } from '@/store/readerStore';
import { getEnabledCustomTTSServices } from '@/store/customTTSStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useBookProgress } from '@/store/readerProgressStore';
import { useProofreadStore } from '@/store/proofreadStore';
import { TransformContext } from '@/services/transformers/types';
import { proofreadTransformer } from '@/services/transformers/proofread';
import { useTranslation } from '@/hooks/useTranslation';
import {
  ensureSharedAudioContext,
  TTSController,
  TTSHighlightOptions,
  TTSVoicesGroup,
} from '@/services/tts';
import { DEFAULT_SENTENCE_GAP_SEC } from '@/services/tts/EdgeTTSClient';
import { loadOverlayRecording } from '@/services/audiobookshelf/overlayRecording';
import { getTTSTargetLang } from '@/services/translators/utils';
import { DEFAULT_PARAGRAPH_GAP_SEC, TTSLoopState } from '@/services/tts/TTSController';
import { scaleGapForRate } from '@/services/tts/gap';
import { MEDIA_OVERLAY_VOICE_ID } from '@/services/tts/mediaOverlay';
import { eventDispatcher } from '@/utils/event';
import { MEDIA_HIGHLIGHT_KEY } from '@/utils/shortcutKeys';
import { genSSMLRaw, parseSSMLLang } from '@/utils/ssml';
import { throttle } from '@/utils/throttle';
import { isCfiInLocation, startInNextText } from '@/utils/cfi';
import { getLocale } from '@/utils/misc';
import { isBookLanguageSet } from '@/utils/book';
import { getPDFSpeechLang, speechLangCode } from '@/utils/lang';
import { estimateTTSTime } from '@/utils/ttsTime';
import { pageAxisOffset, pageBreakFraction } from '@/utils/ttsPageFollow';
import { getTextSubRange, rangeTextExcludingInert } from '@/services/tts/wordHighlight';
import { releaseUnblockAudio, ttsMediaBridge, unblockAudio } from '@/services/tts/ttsMediaBridge';
import { ttsDownloadManager } from '@/services/tts/ttsDownloadManager';
import {
  asTTSController,
  getBookHashFromKey,
  ttsSessionManager,
  TTS_STOP_AT_CHAPTER_END,
} from '@/services/tts/TTSSessionManager';
import { getAnnotationOverlayColor } from '../utils/annotatorUtil';
import {
  followedContent,
  followInScrolledView,
  glideToPage,
  isAtFollowPosition,
  isFollowGliding,
  isRendered,
  placesScrolledFollow,
  showsPagesAround,
} from '../utils/followRange';
import {
  getNarrationProblemMessage,
  isLastingNarrationProblem,
  isPassingNarrationProblem,
} from '../utils/narrationProblem';

interface UseTTSControlProps {
  bookKey: string;
  onRequestHidePanel?: () => void;
}

// How often to re-check whether the voice has read past the visible page while
// one sentence is sounding. Fine enough that the turn is not noticeably late,
// coarse enough to cost nothing next to the audio clock it reads.
const PAGE_FOLLOW_INTERVAL_MS = 200;

// The lasting narration problems told since the app started, by book, pairing
// and problem: a reader who leaves the book as it is hears of one once.
const toldNarrationProblems = new Set<string>();

// A wheel tick's scroll starts within a frame or two, even under load.
const WHEEL_SCROLL_MS = 300;

// Cadence of the buffering probe. Fast enough that a spinner appears with the
// stall rather than after it, slow enough to cost nothing over a long session.
const TTS_BUFFERING_POLL_MS = 400;

// Following the voice turns the page, and a page turn closes the note popup
// (#6837). The view holds still while a marked note editor has focus; the next
// mark catches up once it loses focus. The Notebook is left unmarked: it stays
// open beside the page, so the page keeps up with the voice (#7663).
const isTypingNote = () => !!document.activeElement?.hasAttribute('data-note-editor');

export const useTTSControl = ({ bookKey, onRequestHidePanel }: UseTTSControlProps) => {
  const _ = useTranslation();
  const { appService, envConfig } = useEnv();
  const { user } = useAuth();
  const { isDarkMode, themeCode } = useThemeStore();
  const getBookData = useBookDataStore((s) => s.getBookData);
  const getView = useReaderStore((s) => s.getView);
  const getProgress = useReaderStore((s) => s.getProgress);
  const getViewSettings = useReaderStore((s) => s.getViewSettings);
  const setViewSettings = useReaderStore((s) => s.setViewSettings);
  const setTTSLocation = useReaderStore((s) => s.setTTSLocation);
  const setTTSEnabled = useReaderStore((s) => s.setTTSEnabled);
  const viewInited = useReaderStore((s) => !!s.viewStates[bookKey]?.inited);
  const { getMergedRules } = useProofreadStore();

  const [ttsLang, setTtsLang] = useState<string>('en');
  const [ttsSectionIndex, setTtsSectionIndex] = useState<number | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [showIndicator, setShowIndicator] = useState(false);
  // The engine has taken an utterance but no audio is out yet: synthesis,
  // network, decode, or a recording still loading. Polled, because unlike a
  // sentence boundary it has no event of its own — and cheap enough to poll,
  // being two property reads whose result usually does not change.
  const [buffering, setBuffering] = useState(false);
  // The voice the engine reads with. It resolves on the first utterance and
  // nothing announces it, so the buffering probe reads it too (#7787).
  const [voiceId, setVoiceId] = useState('');
  const [showBackToCurrentTTSLocation, setShowBackToCurrentTTSLocation] = useState(false);

  const [timeoutOption, setTimeoutOption] = useState(0);
  const [timeoutTimestamp, setTimeoutTimestamp] = useState(0);

  const followingTTSLocationRef = useRef(true);
  const sectionChangingTimestampRef = useRef(0);
  // Set when Read Aloud moves the view itself: the next follow jumps (see
  // followInScrolledView).
  const jumpNextFollowRef = useRef(false);
  const pageFollowTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const previousSectionLabelRef = useRef<string | undefined>(undefined);
  const ttsControllerRef = useRef<TTSController | null>(null);
  const isStartingTTSRef = useRef(false);
  // Each start takes a generation; stopping moves it on, so a start still
  // initializing when the user turns read aloud off is cancelled (and never
  // blocks the next start).
  const startGenerationRef = useRef(0);
  // Counts the voices picked, so that a slow narration retry gives way to one.
  const voicePickRef = useRef(0);
  // Whether the start under way is to wait for Play. The player shows before
  // the voices are ready, and there is nothing yet for the controller to pause.
  // null once it has the text, and without a start.
  const pausedStartRef = useRef<boolean | null>(null);
  // Last broadcast playback state, so a follower engaging mid-session can be
  // replayed the current state on demand (see handleTTSSyncRequest).
  const playbackStateRef = useRef<'playing' | 'paused' | 'stopped'>('stopped');
  const [ttsController, setTtsController] = useState<TTSController | null>(null);
  const [ttsClientsInited, setTtsClientsInitialized] = useState(false);
  // Whether the transport steps by recording time and audiobook chapter
  // (paired audiobook) rather than by sentence and paragraph. State, not a
  // per-render read of the controller: an adopted session flips
  // ttsClientsInited before its attach resolves, and the mini player would
  // otherwise keep that first render's sentence labels.
  const [audioTransport, setAudioTransport] = useState(false);
  // Whether the large step moves by page (a PDF) rather than by paragraph.
  const [stepsByPage, setStepsByPage] = useState(false);
  // These flags read the active client's capabilities, which change with the
  // voice (a book's own narrator is a voice), so they are state rather than a
  // render-time probe: switching voices has to redraw the player.
  const [supportsLyrics, setSupportsLyrics] = useState(false);
  const [supportsNarrationTimeSkip, setSupportsNarrationTimeSkip] = useState(false);
  const [loopState, setLoopState] = useState<TTSLoopState>('off');
  const syncClientCapabilities = useCallback(() => {
    const controller = ttsControllerRef.current;
    setAudioTransport(controller?.usesAudioTransport() ?? false);
    setStepsByPage(controller?.stepsByPage() ?? false);
    setSupportsLyrics(controller?.supportsLyrics() ?? false);
    setSupportsNarrationTimeSkip(controller?.supportsNarrationTimeSkip() ?? false);
  }, []);

  // Broadcast playback transitions on the app-wide bus so consumers that
  // can't read the hook-local isPlaying flag (RSVP, paragraph mode) can react.
  const emitPlaybackState = (state: 'playing' | 'paused' | 'stopped') => {
    playbackStateRef.current = state;
    eventDispatcher.dispatch('tts-playback-state', { bookKey, state });
  };

  // A follower (paragraph / RSVP mode) that engages mid-session asks the
  // controller to re-broadcast its current playback state and position, so it
  // can sync immediately instead of waiting for the next word/sentence boundary
  // (or forcing the user to stop and restart TTS inside the mode). Replays only
  // when a session actually exists (playing or paused).
  const handleTTSSyncRequest = (event: CustomEvent) => {
    const detail = event.detail as { bookKey?: string } | undefined;
    if (detail?.bookKey !== bookKey) return;
    const state = playbackStateRef.current;
    if (state !== 'playing' && state !== 'paused') return;
    if (!ttsControllerRef.current) return;
    // Position first, then state: RSVP's 'paused' handler drops following, which
    // would discard a position arriving after it. Position-first lets the
    // follower sync the current word/paragraph before a (possibly paused) state
    // lands. Only the entering mode listens to these events, so the order is
    // deterministic. The live flow (separate emits) is unaffected.
    ttsControllerRef.current.redispatchPosition();
    emitPlaybackState(state);
  };

  const handleTTSForward = async (event: CustomEvent) => {
    const detail = event.detail as { bookKey: string; byMark?: boolean } | undefined;
    if (detail?.bookKey !== bookKey) return;
    const ttsController = ttsControllerRef.current;
    if (ttsController) {
      await ttsController.forward(detail?.byMark ?? false);
    }
  };

  const handleTTSBackward = async (event: CustomEvent) => {
    const detail = event.detail as { bookKey: string; byMark?: boolean } | undefined;
    if (detail?.bookKey !== bookKey) return;
    const ttsController = ttsControllerRef.current;
    if (ttsController) {
      await ttsController.backward(detail?.byMark ?? false);
    }
  };

  const handleTTSHighlight = (event: CustomEvent) => {
    const detail = event.detail as { bookKey: string; unit: 'sentence' | 'paragraph' } | undefined;
    if (detail?.bookKey !== bookKey) return;
    const controller = ttsControllerRef.current;
    const passage =
      detail.unit === 'paragraph'
        ? controller?.getSpokenParagraph()
        : controller?.getSpokenSentence();
    if (!passage) return;
    eventDispatcher.dispatch('create-tts-highlight', { bookKey, ...passage });
  };

  // The player's highlight button is the media notification's: it runs the
  // action the button is bound to in Keyboard Shortcuts (#6060).
  const handleHighlight = () => {
    eventDispatcher.dispatch('shortcut-button', { key: MEDIA_HIGHLIGHT_KEY, bookKey });
  };

  // Set the TTS rate from the app bus. The RSVP overlay is full-screen, so its
  // rate picker can't reach the TTS panel; it dispatches `tts-set-rate` and we
  // reuse the same controller rate-change path the panel uses (handleSetRate,
  // defined below — stop→setRate→start while playing, throttled). Also persists
  // the value to viewSettings so it survives like a panel change.
  const handleTTSSetRate = (event: CustomEvent) => {
    const detail = event.detail as { bookKey: string; rate?: number } | undefined;
    if (detail?.bookKey !== bookKey || typeof detail.rate !== 'number') return;
    const viewSettings = getViewSettings(bookKey);
    if (viewSettings) {
      viewSettings.ttsRate = detail.rate;
      setViewSettings(bookKey, viewSettings);
    }
    handleSetRate(detail.rate);
  };

  // A voice picked in Settings for the language being read. Settings has saved
  // it: one this session doesn't have is used when Read Aloud next starts.
  const handleTTSDefaultVoice = async (event: CustomEvent) => {
    const { engine, lang, voiceId } = event.detail as Record<'engine' | 'lang' | 'voiceId', string>;
    const ttsController = ttsControllerRef.current;
    if (!ttsController || ttsController.narrationActive) return;
    const readingLang = ttsController.ttsTargetLang || ttsController.ttsLang;
    if (speechLangCode(lang) !== speechLangCode(readingLang)) return;
    const pick = ++voicePickRef.current;
    // Not for a preview that starts while this pick is on its way.
    const { suspension } = ttsController;
    const voice = (await ttsController.getVoices(lang))
      .flatMap((group) => (group.engine === engine ? group.voices : []))
      .find((v) => v.id === voiceId && !v.disabled);
    // Another voice picked meanwhile, or Read Aloud stopped, comes first.
    if (pick !== voicePickRef.current || ttsControllerRef.current !== ttsController) return;
    if (!voice || !ttsController.hasEngine(engine)) return;
    handleSetVoice(voice.id, voice.lang, suspension === ttsController.suspension, engine);
  };

  const toggleStart = () => {
    const wasPaused = pausedStartRef.current;
    if (wasPaused === null) return false;
    pausedStartRef.current = !wasPaused;
    setIsPlaying(wasPaused);
    setIsPaused(!wasPaused);
    emitPlaybackState(wasPaused ? 'playing' : 'paused');
    return true;
  };

  const handleTTSTogglePlay = async (event: CustomEvent) => {
    const detail = event.detail as { bookKey: string } | undefined;
    if (detail?.bookKey !== bookKey || toggleStart()) return;
    const ttsController = ttsControllerRef.current;
    if (!ttsController) return;
    if (ttsController.state === 'playing') {
      setIsPlaying(false);
      setIsPaused(true);
      emitPlaybackState('paused');
      await ttsController.pause();
    } else {
      setIsPlaying(true);
      setIsPaused(false);
      emitPlaybackState('playing');
      if (ttsController.state === 'paused') {
        await ttsController.resume();
      } else {
        await ttsController.start();
      }
    }
  };

  useEffect(() => {
    eventDispatcher.on('tts-speak', handleTTSSpeak);
    eventDispatcher.on('tts-stop', handleTTSStop);
    eventDispatcher.on('tts-close-book', handleTTSCloseBook);
    eventDispatcher.on('tts-forward', handleTTSForward);
    eventDispatcher.on('tts-backward', handleTTSBackward);
    eventDispatcher.on('tts-toggle-play', handleTTSTogglePlay);
    eventDispatcher.on('tts-set-rate', handleTTSSetRate);
    eventDispatcher.on('tts-default-voice', handleTTSDefaultVoice);
    eventDispatcher.on('tts-highlight', handleTTSHighlight);
    eventDispatcher.on('tts-sync-request', handleTTSSyncRequest);
    return () => {
      eventDispatcher.off('tts-speak', handleTTSSpeak);
      eventDispatcher.off('tts-stop', handleTTSStop);
      eventDispatcher.off('tts-close-book', handleTTSCloseBook);
      eventDispatcher.off('tts-forward', handleTTSForward);
      eventDispatcher.off('tts-backward', handleTTSBackward);
      eventDispatcher.off('tts-toggle-play', handleTTSTogglePlay);
      eventDispatcher.off('tts-set-rate', handleTTSSetRate);
      eventDispatcher.off('tts-default-voice', handleTTSDefaultVoice);
      eventDispatcher.off('tts-highlight', handleTTSHighlight);
      eventDispatcher.off('tts-sync-request', handleTTSSyncRequest);
      if (ttsControllerRef.current) {
        const controller = ttsControllerRef.current;
        const bookHash = getBookHashFromKey(bookKey);
        const session = ttsSessionManager.getSessionByHash(bookHash);
        if (session?.controller === controller && !controller.terminated) {
          // Ownership transfers to the manager: the session keeps playing
          // headless (route unmount, deep-link book switch, split-view pane
          // close all funnel through this cleanup).
          ttsSessionManager.detach(bookHash);
        } else {
          void ttsSessionManager.stopController(bookHash, controller, 'user');
        }
        ttsControllerRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Manager-driven stops (sleep timer, end of book, headless error, replaced
  // by another book) must reconcile this reader's UI when it is mounted.
  useEffect(() => {
    const onSessionChanged = (e: Event) => {
      const { reason, session } = (
        e as CustomEvent<{
          reason: string;
          session: { controller: TTSController } | null;
        }>
      ).detail;
      if (
        reason !== 'stopped' ||
        !ttsControllerRef.current ||
        session?.controller !== ttsControllerRef.current
      ) {
        return;
      }
      ttsControllerRef.current = null;
      setTtsController(null);
      setIsPlaying(false);
      setIsPaused(false);
      setShowIndicator(false);
      setShowBackToCurrentTTSLocation(false);
      setTTSEnabled(bookKey, false);
      setTimeoutOption(0);
      setTimeoutTimestamp(0);
      onRequestHidePanel?.();
    };
    ttsSessionManager.addEventListener('session-changed', onSessionChanged);
    return () => ttsSessionManager.removeEventListener('session-changed', onSessionChanged);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey]);

  // Opening a book whose hash doesn't match the active session stops it —
  // unless that session's book is still mounted elsewhere (split view).
  useEffect(() => {
    const active = ttsSessionManager.getActiveSession();
    if (!active) return;
    const mountedHashes = useReaderStore.getState().bookKeys.map(getBookHashFromKey);
    if (!mountedHashes.includes(active.bookHash)) {
      void ttsSessionManager.stopActive('replaced');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey]);

  // Seamless reattach: adopt a live background session for this book (same
  // hash, fresh bookKey) once its view is ready. Audio never stops; the view
  // catches up. Adoption runs only in the primary pane for the hash.
  useEffect(() => {
    const bookHash = getBookHashFromKey(bookKey);
    const session = ttsSessionManager.getSessionByHash(bookHash);
    // TTS only: the reader adopts a live session by attaching its own view to
    // the controller, which no other playback source has.
    const sessionController = asTTSController(session?.controller);
    if (!sessionController || sessionController.terminated) return;
    if (ttsControllerRef.current === sessionController) return;
    const primaryKey = useReaderStore
      .getState()
      .bookKeys.find((k) => getBookHashFromKey(k) === bookHash);
    if (primaryKey !== bookKey) return;

    let cancelled = false;
    const tryAdopt = async (): Promise<boolean> => {
      if (cancelled || isStartingTTSRef.current) return false;
      // Stopped while the book was opening: there is nothing left to adopt.
      const live = ttsSessionManager.getSessionByHash(bookHash);
      if (asTTSController(live?.controller) !== sessionController) return true;
      const view = getView(bookKey);
      // A remount under the same key (back from another route) still holds the
      // previous, detached view until the new one opens: highlights drawn
      // there never show.
      if (!view?.isConnected) return false;
      // A PDF page's text comes with the drawn page: before that there is
      // nothing on it to place a highlight by.
      if (
        getBookData(bookKey)?.book?.format === 'PDF' &&
        !useReaderStore.getState().viewStates[bookKey]?.inited
      )
        return false;
      isStartingTTSRef.current = true;
      try {
        const controller = sessionController;
        ttsControllerRef.current = controller;
        setTtsController(controller);
        // Indicator on at adoption START so it never flickers in after the
        // async attach resolves.
        setShowIndicator(true);
        setTtsClientsInitialized(true);
        setTTSEnabled(bookKey, true);
        const paused = controller.state.includes('paused');
        setIsPlaying(!paused);
        setIsPaused(paused);
        emitPlaybackState(paused ? 'paused' : 'playing');
        if (ttsSessionManager.getStopAtChapterEnd()) {
          setTimeoutOption(TTS_STOP_AT_CHAPTER_END);
          setTimeoutTimestamp(0);
        } else {
          const timer = ttsSessionManager.getSleepTimer();
          setTimeoutOption(timer?.timeoutSec ?? 0);
          setTimeoutTimestamp(timer?.firesAt ?? 0);
        }
        const bookData = getBookData(bookKey);
        if (bookData?.book) {
          ttsSessionManager.adopt(bookKey, {
            bookKey,
            title: bookData.book.title,
            author: bookData.book.author,
            coverImageUrl: bookData.book.coverImageUrl || null,
            metadataMode: getViewSettings(bookKey)?.ttsMediaMetadata ?? 'sentence',
            nameBookWithAuthor: true,
            getSectionLabel: () => getProgress(bookKey)?.sectionLabel,
          });
        }
        controller.setSkipInlineAnnotations(
          getViewSettings(bookKey)?.ttsSkipInlineAnnotations ?? false,
        );
        controller.setSkipEmbeddedTranslation(
          getViewSettings(bookKey)?.hideEmbeddedTranslation ?? false,
        );
        await controller.attachView(view, {
          bookKey,
          preprocessCallback: preprocessSSMLForTTS,
          onSectionChange: handleSectionChange,
          getRoles: () => getViewSettings(bookKey)?.ttsRoles,
        });
        ttsMediaBridge.refreshPlaybackState(controller);
        const speakingLang = controller.getSpeakingLang();
        if (speakingLang) setTtsLang(speakingLang);
        syncClientCapabilities();
      } catch (err) {
        console.warn('TTS session adoption failed:', err);
      } finally {
        isStartingTTSRef.current = false;
      }
      return true;
    };

    const interval = setInterval(() => {
      void tryAdopt().then((done) => {
        if (done) clearInterval(interval);
      });
    }, 300);
    void tryAdopt().then((done) => {
      if (done) clearInterval(interval);
    });
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey]);

  // Trim White Margins opens a PDF in a new view under this same reader. Read
  // on in it once its page is drawn.
  useEffect(() => {
    const controller = ttsControllerRef.current;
    const view = getView(bookKey);
    if (!viewInited || !view || !controller || controller.view === view) return;
    controller
      .attachView(view, {
        bookKey,
        preprocessCallback: preprocessSSMLForTTS,
        onSectionChange: handleSectionChange,
        getRoles: () => getViewSettings(bookKey)?.ttsRoles,
      })
      .catch((err) => console.warn('TTS view swap failed:', err));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewInited]);

  // Controller event listeners (re-registered when ttsController changes)
  useEffect(() => {
    if (!ttsController || !bookKey) {
      setTtsSectionIndex(null);
      return;
    }
    const handleNeedAuth = () => {
      eventDispatcher.dispatch('toast', {
        message: _('Please log in to use advanced TTS features'),
        type: 'error',
        timeout: 5000,
      });
    };
    const handleQuotaExceeded = () => {
      eventDispatcher.dispatch('toast', {
        message: _('Daily TTS limit reached. Upgrade your plan or try again tomorrow.'),
        type: 'error',
        timeout: 5000,
      });
    };

    const stopPageFollow = () => {
      if (pageFollowTimerRef.current === null) return;
      clearInterval(pageFollowTimerRef.current);
      pageFollowTimerRef.current = null;
    };

    // A sentence can be laid out across a page break, and its mark fires only
    // once, at the start. Word-reporting engines follow each word onto the next
    // page; a recorded narration is timed per phrase, so between two marks there
    // was nothing to follow and the reader sat on the first page while the voice
    // read the rest.
    //
    // Where the page stops showing the sentence is measured from the live layout
    // for this screen, font size and column width, then expressed as a fraction
    // of the sentence's text and compared against how far through its audio we
    // are. Nothing invents a word position, so the highlight still follows the
    // recording exactly.
    const followSentenceAcrossPages = (sentenceRange: Range) => {
      stopPageFollow();
      const ttsController = ttsControllerRef.current;
      if (!ttsController || ttsController.getSentenceProgress() === null) return;

      const view = getView(bookKey);
      if (!view || view.renderer.scrolled) return;

      const axis = view.renderer.sideProp === 'height' ? 'y' : 'x';
      // The paginator sets dir="rtl" on itself only for pages read right to left.
      const rtl = view.renderer.getAttribute('dir') === 'rtl';
      const docElement = sentenceRange.startContainer.ownerDocument?.documentElement;
      const text = rangeTextExcludingInert(sentenceRange);

      // Is the character at `offset` laid out past the trailing edge of the
      // page now showing? An offset that cannot be mapped or measured counts as
      // still on the page, so an unreadable probe can never turn the page early.
      const isBeyondPage = (offset: number) => {
        const charRange = getTextSubRange(sentenceRange, offset, offset + 1);
        const rect = charRange?.getBoundingClientRect();
        if (!rect || !docElement || (rect.width === 0 && rect.height === 0)) return false;
        const docRect = docElement.getBoundingClientRect();
        return pageAxisOffset(rect, docRect, axis, rtl) >= view.renderer.end;
      };

      const breakAt = () => pageBreakFraction(text.length, isBeyondPage);
      // Nothing of this sentence is off the page: no follow needed.
      if (breakAt() === null) return;

      pageFollowTimerRef.current = setInterval(() => {
        const controller = ttsControllerRef.current;
        const currentView = getView(bookKey);
        if (!controller || !currentView || controller.state !== 'playing') {
          stopPageFollow();
          return;
        }
        // The user paging away or selecting text owns the view, exactly as in
        // the mark and word handlers.
        if (!followingTTSLocationRef.current) {
          stopPageFollow();
          return;
        }
        const contents = currentView.renderer.getContents();
        if (contents.some(({ doc }) => (doc.getSelection()?.toString().length ?? 0) > 0)) return;
        if (isTypingNote()) return;

        const progress = controller.getSentenceProgress();
        if (progress === null) {
          stopPageFollow();
          return;
        }
        // Re-measured rather than cached: a page turn moves the break, and so
        // does anything that reflows the section mid-sentence.
        const breakFraction = breakAt();
        if (breakFraction === null) {
          // The rest of the sentence is on this page now.
          stopPageFollow();
          return;
        }
        if (progress >= breakFraction) currentView.renderer.next();
      }, PAGE_FOLLOW_INTERVAL_MS);
    };

    const handleHighlightMark = (e: Event) => {
      const { cfi, sentenceCfi, preview } = (
        e as CustomEvent<{ cfi: string; sentenceCfi?: string; preview?: boolean }>
      ).detail;
      const view = getView(bookKey);
      const progress = getProgress(bookKey);
      const viewSettings = getViewSettings(bookKey);
      const { location } = progress || {};
      if (!cfi || !view || !location || !viewSettings) return;
      // This mark supersedes any follow still running for the previous sentence.
      stopPageFollow();

      // A scrubber-drag preview navigates the view but must not move the
      // session's saved location — only a committed seek (which fires a
      // non-preview mark) does that.
      if (!preview) {
        setTTSLocation(bookKey, cfi);
        if (isTypingNote()) return;
      }

      const hlContents = view.renderer.getContents();
      // getContents() is empty when the mark fires mid-relocate (the section is
      // still loading, or the view was torn down). Bail instead of destructuring
      // `doc` off undefined (READEST-19).
      if (!hlContents.length) return;
      const { anchor, index: ttsSectionIndex } = view.resolveCFI(cfi);
      const { doc, index: viewSectionIndex } = followedContent(view, hlContents, ttsSectionIndex)!;

      if (viewSectionIndex !== ttsSectionIndex) {
        if (!preview && !followingTTSLocationRef.current) return;
        // TTS crossed into a new section before the view caught up. The
        // `await onSectionChange` path in TTSController fires renderer.goTo
        // via handleSectionChange, but the new paginator's #goTo can resolve
        // before the visible page actually flips when the target section is
        // already preloaded as an adjacent view — leaving the user stuck on
        // the last page of the previous chapter while audio continues. Drive
        // navigation from the highlight cfi directly, stamping the timestamp
        // so the "back-to-TTS" button stays suppressed while progress.location
        // catches up. Skip only when the user is actively selecting text.
        if (hlContents.some(({ doc }) => (doc.getSelection()?.toString().length ?? 0) > 0)) {
          return;
        }
        sectionChangingTimestampRef.current = Date.now();
        followingTTSLocationRef.current = true;
        jumpNextFollowRef.current = true;
        view.goTo?.(cfi);
        return;
      }

      // A drag preview is an explicit "show me there" gesture: it navigates
      // even when auto-follow was suppressed by the user paging away.
      if (!preview && !followingTTSLocationRef.current) return;

      if (hlContents.some(({ doc }) => (doc.getSelection()?.toString().length ?? 0) > 0)) {
        return;
      }

      const range = anchor(doc);
      // The cfi may not resolve to a range in this doc (stale/cross-realm doc,
      // detached node). A null range would crash scrollToAnchor (foliate reads
      // range.startContainer) or getBoundingClientRect below (READEST-21).
      if (!range || !isRendered(range)) return;
      const jump = jumpNextFollowRef.current;
      jumpNextFollowRef.current = false;
      if (!view.renderer.scrolled) {
        view.renderer.scrollToAnchor?.(range);
        // Page-follow measures where the page cuts the whole sounding sentence.
        // A chapter-only pairing highlights a one-character reading dot, so
        // follow its separate full-sentence range when the mark carries one.
        const followRange =
          sentenceCfi && sentenceCfi !== cfi
            ? (view.resolveCFI(sentenceCfi).anchor(doc) ?? range)
            : range;
        followSentenceAcrossPages(followRange);
      } else {
        followInScrolledView(
          view,
          range,
          viewSettings,
          jump,
          ttsController.followsWords,
          ttsController.loopState !== 'ab',
        );
      }
    };

    // Word-level page following: turn the page as soon as the spoken word
    // moves off the visible page, instead of waiting for the next sentence's
    // mark. Only navigates when the word is outside the visible range, so
    // on-page words don't trigger relocations.
    const handleHighlightWord = (e: Event) => {
      const { cfi } = (e as CustomEvent<{ cfi: string }>).detail;
      const view = getView(bookKey);
      if (!cfi || !view || !followingTTSLocationRef.current || isTypingNote()) return;

      const hlContents = view.renderer.getContents();
      if (!hlContents.length) return;
      const { anchor, index: ttsSectionIndex } = view.resolveCFI(cfi);
      const { doc, index: viewSectionIndex } = followedContent(view, hlContents, ttsSectionIndex)!;

      // Cross-section navigation is driven by the sentence-level mark handler.
      if (viewSectionIndex !== ttsSectionIndex) return;
      if (hlContents.some(({ doc }) => (doc.getSelection()?.toString().length ?? 0) > 0)) return;

      const wordRange = anchor(doc);
      if (!wordRange || !isRendered(wordRange)) return;
      const jump = jumpNextFollowRef.current;
      jumpNextFollowRef.current = false;
      if (placesScrolledFollow(view)) {
        const viewSettings = getViewSettings(bookKey);
        if (viewSettings) {
          followInScrolledView(
            view,
            wordRange,
            viewSettings,
            jump,
            false,
            ttsController.loopState !== 'ab',
          );
        }
        return;
      }
      const visibleRange = getProgress(bookKey)?.range as Range | undefined;
      if (!visibleRange) return;

      try {
        const ahead = wordRange.compareBoundaryPoints(Range.END_TO_START, visibleRange) > 0;
        const behind = wordRange.compareBoundaryPoints(Range.START_TO_END, visibleRange) < 0;
        if (ahead || behind) {
          view.renderer.scrollToAnchor?.(wordRange);
        }
      } catch {
        // Ranges may briefly belong to different documents during a section
        // change; the mark handler takes over in that case.
      }
    };

    // Republish the controller's canonical position signal onto the app-wide
    // bus so paragraph mode + RSVP can follow TTS without touching the
    // controller. This MUST be its own listener: handleHighlightMark /
    // handleHighlightWord early-return on following-suppression and text
    // selection, which would silently stop the modes from following. The
    // forward fires on every controller 'tts-position', gated only by the
    // listener's lifecycle (it exists only while the controller does).
    const handlePosition = (e: Event) => {
      eventDispatcher.dispatch('tts-position', {
        bookKey,
        ...(e as CustomEvent).detail,
      });
    };

    // Lock-screen play/pause acts on the controller through the media
    // bridge; the panel derives its state from the controller, not from
    // local optimistic taps. Transit 'stopped' (every paragraph advance) is
    // ignored; terminal stops arrive via explicit stop paths.
    const handleStateChange = (e: Event) => {
      // Setting up a start passes through paused states nobody asked for.
      if (pausedStartRef.current !== null) return;
      const { state } = (e as CustomEvent<{ state: string }>).detail;
      if (state === 'playing') {
        setIsPlaying(true);
        setIsPaused(false);
        playbackStateRef.current = 'playing';
      } else if (state.includes('paused')) {
        setIsPlaying(false);
        setIsPaused(true);
        playbackStateRef.current = 'paused';
      }
    };

    const handleSectionIndexChange = (e: Event) => {
      const { sectionIndex } = (e as CustomEvent<{ sectionIndex: number }>).detail;
      setTtsSectionIndex(sectionIndex);
    };

    ttsController.addEventListener('tts-need-auth', handleNeedAuth);
    ttsController.addEventListener('tts-quota-exceeded', handleQuotaExceeded);
    ttsController.addEventListener('tts-highlight-mark', handleHighlightMark);
    ttsController.addEventListener('tts-highlight-word', handleHighlightWord);
    ttsController.addEventListener('tts-position', handlePosition);
    ttsController.addEventListener('tts-state-change', handleStateChange);
    ttsController.addEventListener('tts-section-change', handleSectionIndexChange);
    // The controller may have initialized its section before this effect was
    // registered, so hydrate from the same canonical source as the event.
    setTtsSectionIndex(ttsController.getSectionIndex());
    return () => {
      stopPageFollow();
      ttsController.removeEventListener('tts-need-auth', handleNeedAuth);
      ttsController.removeEventListener('tts-quota-exceeded', handleQuotaExceeded);
      ttsController.removeEventListener('tts-highlight-mark', handleHighlightMark);
      ttsController.removeEventListener('tts-highlight-word', handleHighlightWord);
      ttsController.removeEventListener('tts-position', handlePosition);
      ttsController.removeEventListener('tts-state-change', handleStateChange);
      ttsController.removeEventListener('tts-section-change', handleSectionIndexChange);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ttsController, bookKey]);

  // Location tracking — re-highlight when progress changes.
  // Reactive subscription via readerProgressStore so the effect below
  // re-runs on page turns without dragging in the whole readerStore.
  const progress = useBookProgress(bookKey);
  useEffect(() => {
    const ttsController = ttsControllerRef.current;
    if (!ttsController) return;
    // A page turn can render a section afresh, without the A-B tint.
    ttsController.drawLoopRange();

    const viewSettings = getViewSettings(bookKey);
    const ttsLocation = viewSettings?.ttsLocation;
    const { location } = progress || {};
    if (!location || !ttsLocation) return;

    // The reader scrolled into another chapter than the one being read. The
    // voice can still show below it, or read as shown when measured against
    // that chapter, but following from there turns back to the voice's
    // chapter at once, undoing the scroll: it has been left behind (#8310).
    // Read Aloud's own follow isn't that: at a chapter's top, the lines it
    // keeps above the voice are the previous chapter's end.
    const view = getView(bookKey);
    const ttsSectionIndex = ttsController.getSectionIndex();
    const inOtherSection =
      !!view?.renderer.scrolled &&
      !isAtFollowPosition(view) &&
      view.book.rendition?.layout !== 'pre-paginated' &&
      ttsSectionIndex !== null &&
      ttsSectionIndex !== view.renderer.primaryIndex;

    // Check the actual highlighted position against the view. During
    // word-by-word playback the word can sit on a different page than the
    // sentence's ttsLocation (a sentence spanning a page break), so the word
    // position is the correct reference — otherwise the back-to-TTS button
    // wrongly appears after the view follows the word onto the next page.
    const highlightCfi =
      ttsController.getCurrentPlaybackCfi() ??
      ttsController.getCurrentHighlightCfi() ??
      ttsLocation;
    if (highlightCfi !== ttsLocation) setTTSLocation(bookKey, highlightCfi);
    // ...and a sentence that straddles a page break keeps its start cfi on the
    // page behind once the view follows the voice, so a recording — which has no
    // word cfi to fall back on — needs the layout asked directly.
    // The ref is set with the state: the reader's scroll below sets it at once,
    // and a state update merged with that one must not leave the two apart.
    if (
      !inOtherSection &&
      (isCfiInLocation(highlightCfi, location) || ttsController.isSoundingSentenceOnScreen())
    ) {
      followingTTSLocationRef.current = true;
      setShowBackToCurrentTTSLocation(false);
      // Word-aware re-apply: re-draws the current word during word-by-word
      // playback instead of redrawing the whole sentence over it.
      ttsController.reapplyCurrentHighlight();
    } else {
      const msSinceSectionChange = Date.now() - sectionChangingTimestampRef.current;
      if (msSinceSectionChange < 2000) return;
      // The view is still gliding to the voice: it hasn't been left behind.
      if (view && isFollowGliding(view)) return;
      followingTTSLocationRef.current = false;
      setShowBackToCurrentTTSLocation(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [progress]);

  // A page drawn again in place, as a PDF page is on a resize, rotation or
  // zoom, gets a new overlayer with no relocate, so the effect above doesn't
  // redraw the voice's marks on it (#8582). foliate emits create-overlay just
  // before it attaches that overlayer: draw once it is attached.
  useEffect(() => {
    const view = getView(bookKey);
    if (!ttsController || !view) return;
    const redraw = () =>
      queueMicrotask(() => {
        ttsController.drawLoopRange();
        ttsController.reapplyCurrentHighlight();
      });
    view.addEventListener('create-overlay', redraw);
    return () => view.removeEventListener('create-overlay', redraw);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ttsController, bookKey, viewInited]);

  // Turning the phone or resizing the window keeps a scrolled view's top edge
  // where it was on its page. That can leave the voice off screen, and in a PDF
  // put a page the voice isn't on under the view's middle: the location foliate
  // reports once the view settles read as the reader leaving the voice. Follow
  // it again first. This observer runs after foliate's, which keeps the top edge.
  // Vertical text and pages scrolled sideways wait for the next sentence.
  useEffect(() => {
    const view = getView(bookKey);
    if (!ttsController || !view) return;
    const { renderer } = view;
    const observer = new ResizeObserver(() => {
      const viewSettings = getViewSettings(bookKey);
      const cfi = ttsController.getCurrentPlaybackCfi();
      if (!placesScrolledFollow(view) || !followingTTSLocationRef.current) return;
      if (!cfi || !viewSettings) return;
      const contents = renderer.getContents();
      if (contents.some(({ doc }) => (doc.getSelection()?.toString().length ?? 0) > 0)) return;
      if (isTypingNote()) return;
      const { anchor, index } = view.resolveCFI(cfi);
      // At a chapter's top, the chapter named as shown can be the one before,
      // and text is measured from that one: go to the voice, as its mark does.
      if (!showsPagesAround(view) && index !== renderer.primaryIndex) {
        sectionChangingTimestampRef.current = Date.now();
        jumpNextFollowRef.current = true;
        view.goTo?.(cfi);
        return;
      }
      // The voice's own page: the one named as shown can be another.
      const doc = contents.find((x) => x.index === index)?.doc;
      const range = doc && anchor(doc);
      if (range && isRendered(range)) {
        followInScrolledView(
          view,
          range,
          viewSettings,
          true,
          ttsController.followsWords,
          ttsController.loopState !== 'ab',
        );
      }
    });
    observer.observe(renderer);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ttsController, bookKey, viewInited]);

  // Location tracking — keep followingTTSLocationRef in sync with showBackToCurrentTTSLocation
  useEffect(() => {
    if (showBackToCurrentTTSLocation) {
      followingTTSLocationRef.current = false;
    } else {
      followingTTSLocationRef.current = true;
    }
  }, [showBackToCurrentTTSLocation]);

  // The reader scrolling the view leaves follow mode as they scroll (#8310).
  // Foliate reports a scrolled position only once the scroll has paused for
  // 250 ms. Until then each highlight could pull the view back mid-swipe, or
  // chase the voice out of the chapter the reader scrolled into. A scroll is
  // the reader's while a finger is on the page or just after a wheel tick,
  // unless it lands where Read Aloud's follow put the view. The progress effect
  // decides once the view settles: following resumes with the sounding sentence
  // on screen.
  useEffect(() => {
    const view = getView(bookKey);
    if (!ttsController || !view) return;
    const { renderer } = view;
    let touching = false;
    let wheelAt = 0;
    const handleInput = (msg: MessageEvent) => {
      if (msg.data?.bookKey !== bookKey) return;
      const { type } = msg.data;
      if (type === 'iframe-touchstart') touching = true;
      else if (type === 'iframe-touchend' || type === 'iframe-touchcancel') touching = false;
      else if (type === 'iframe-wheel' && !msg.data.ctrlKey) wheelAt = Date.now();
    };
    const handleScroll = () => {
      if (!renderer.scrolled || !followingTTSLocationRef.current || isAtFollowPosition(view))
        return;
      if (!touching && Date.now() - wheelAt > WHEEL_SCROLL_MS) return;
      followingTTSLocationRef.current = false;
      setShowBackToCurrentTTSLocation(true);
    };
    window.addEventListener('message', handleInput);
    renderer.addEventListener('scroll', handleScroll);
    return () => {
      window.removeEventListener('message', handleInput);
      renderer.removeEventListener('scroll', handleScroll);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ttsController, bookKey, viewInited]);

  // Location tracking — handleBackToCurrentTTSLocation
  const handleBackToCurrentTTSLocation = () => {
    const view = getView(bookKey);
    const viewSettings = getViewSettings(bookKey);
    const ttsLocation =
      ttsControllerRef.current?.getCurrentPlaybackCfi() ?? viewSettings?.ttsLocation;
    if (!view || !ttsLocation) return;

    const resolved = view.resolveNavigation(ttsLocation);
    jumpNextFollowRef.current = true;
    view.renderer.goTo?.(resolved);
  };

  const viewSettings = getViewSettings(bookKey);
  const bookData = getBookData(bookKey);
  const ttsTime = useMemo(() => {
    const rate = viewSettings?.ttsRate ?? 1;
    return estimateTTSTime(progress, rate);
  }, [progress, viewSettings?.ttsRate]);

  const ttsTargetLang = getTTSTargetLang(viewSettings, bookData?.book);
  useEffect(() => {
    ttsControllerRef.current?.setTargetLang(ttsTargetLang);
  }, [bookKey, ttsTargetLang]);

  // SSML preprocessing
  const transformCtx: TransformContext = useMemo(
    () => ({
      bookKey,
      viewSettings: getViewSettings(bookKey)!,
      userLocale: getLocale(),
      isFixedLayout: bookData?.isFixedLayout || false,
      content: '',
      transformers: [],
      reversePunctuationTransform: true,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const preprocessSSMLForTTS = useCallback(
    async (ssml: string) => {
      const rules = getMergedRules(bookKey);
      const viewSettings = getViewSettings(bookKey)!;
      const ttsOnlyRules = rules.filter(
        (rule) =>
          rule.enabled && rule.onlyForTTS && (rule.scope === 'book' || rule.scope === 'library'),
      );
      if (ttsOnlyRules.length === 0) return ssml;

      transformCtx['content'] = ssml;
      transformCtx['viewSettings'] = viewSettings;
      ssml = await proofreadTransformer.transform(transformCtx, {
        docType: 'text/xml',
        onlyForTTS: true,
      });
      return ssml;
    },
    [bookKey, getMergedRules, getViewSettings, transformCtx],
  );

  // Section change callback
  const handleSectionChange = useCallback(
    async (sectionIndex: number) => {
      if (!followingTTSLocationRef.current || isTypingNote()) return;
      const view = getView(bookKey);
      const sections = view?.book.sections;
      if (!sections || sectionIndex < 0 || sectionIndex >= sections.length) return;
      sectionChangingTimestampRef.current = Date.now();
      // Reading on into the next page of a scrolled strip, which loads pages
      // screens ahead: glide there, or on from a page with little or nothing to
      // read that the view is still gliding to. The first words are followed
      // from where the glide leaves the view, so it is one move.
      const page = view.renderer.getContents().find((x) => x.index === sectionIndex);
      const pagesAhead = sectionIndex - view.renderer.primaryIndex;
      if (
        page &&
        showsPagesAround(view) &&
        (pagesAhead === 1 || (pagesAhead > 1 && isFollowGliding(view))) &&
        view.renderer.hasAttribute('animated') &&
        !document.hidden
      ) {
        jumpNextFollowRef.current = false;
        glideToPage(view, page.doc);
        return;
      }
      jumpNextFollowRef.current = true;
      const resolved = view.resolveNavigation(sectionIndex);
      // Await so TTSController's `await onSectionChange` doesn't proceed to
      // speak the new section before the view has finished navigating to it.
      await view.renderer.goTo?.(resolved);
    },
    [bookKey, getView],
  );

  // TTS highlight options
  const getTTSHighlightOptions = useCallback(
    (ttsHighlightOptions: TTSHighlightOptions, isBwEink: boolean) => ({
      ...ttsHighlightOptions,
      color: getAnnotationOverlayColor(ttsHighlightOptions.style, ttsHighlightOptions.color, {
        isBwEink,
        isDarkMode,
      }),
    }),
    [isDarkMode],
  );

  useEffect(() => {
    const ttsHighlightOptions = viewSettings?.ttsHighlightOptions;
    if (ttsControllerRef.current && ttsHighlightOptions) {
      ttsControllerRef.current.sentenceTint = !viewSettings!.isEink;
      ttsControllerRef.current.updateHighlightOptions(
        getTTSHighlightOptions(
          ttsHighlightOptions,
          viewSettings!.isEink && !viewSettings!.isColorEink,
        ),
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    viewSettings?.ttsHighlightOptions,
    viewSettings?.isEink,
    viewSettings?.isColorEink,
    getTTSHighlightOptions,
  ]);

  useEffect(() => {
    if (ttsControllerRef.current && viewSettings?.ttsHighlightGranularity) {
      ttsControllerRef.current.setHighlightGranularity(viewSettings.ttsHighlightGranularity);
    }
  }, [viewSettings?.ttsHighlightGranularity]);

  // The mask is painted in the page's color, which these settings change.
  useEffect(() => {
    ttsController?.setHideTextAhead(!!viewSettings?.ttsHideTextAhead, {
      maskColor: themeCode?.bg,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    ttsController,
    viewSettings?.ttsHideTextAhead,
    viewSettings?.overrideColor,
    viewSettings?.invertImgColorInDark,
    viewSettings?.applyThemeToPDF,
    viewSettings?.contrast,
    themeCode?.bg,
    isDarkMode,
  ]);

  // Keyed on the controller too, so a new or adopted session picks it up.
  useEffect(() => {
    if (!ttsController) return;
    ttsController.pauseAfterSentence = viewSettings?.ttsPauseAfterSentence ?? false;
  }, [ttsController, viewSettings?.ttsPauseAfterSentence]);

  useEffect(() => {
    setLoopState(ttsController?.loopState ?? 'off');
  }, [ttsController]);

  useEffect(() => {
    ttsControllerRef.current?.setSkipInlineAnnotations(
      viewSettings?.ttsSkipInlineAnnotations ?? false,
    );
  }, [viewSettings?.ttsSkipInlineAnnotations]);

  useEffect(() => {
    ttsControllerRef.current?.setSkipEmbeddedTranslation(
      viewSettings?.hideEmbeddedTranslation ?? false,
    );
  }, [viewSettings?.hideEmbeddedTranslation]);

  // handleStop (defined before handleTTSSpeak/handleTTSStop which reference it)
  const handleStop = useCallback(
    async (bookKey: string) => {
      const ttsController = ttsControllerRef.current;
      // Reset all UI/session state up front — including the TTS toggle
      // (ttsEnabled) and indicator that color the TTS icon — so disabling TTS
      // always takes effect immediately. The teardown below is best-effort and
      // must never block or skip these resets if it hangs or throws, which was
      // observed with iOS system TTS (Edge TTS was unaffected). See #4676.
      ttsControllerRef.current = null;
      // Cancels a start still initializing, and lets the next one through.
      startGenerationRef.current++;
      isStartingTTSRef.current = false;
      pausedStartRef.current = null;
      setTtsController(null);
      setIsPlaying(false);
      emitPlaybackState('stopped');
      onRequestHidePanel?.();
      setShowIndicator(false);
      setShowBackToCurrentTTSLocation(false);
      previousSectionLabelRef.current = undefined;
      setTTSEnabled(bookKey, false);
      getView(bookKey)?.deselect();
      releaseUnblockAudio();

      // Unbind immediately: controller shutdown can stall on iOS system TTS,
      // but lock-screen Now Playing must still disappear at once (#4676).
      // The manager owns the joinable teardown so deletion cannot race its
      // still-open cache database.
      ttsMediaBridge.unbind();
      if (ttsController) {
        await ttsSessionManager.stopController(getBookHashFromKey(bookKey), ttsController, 'user');
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [appService],
  );

  // The book's narration can't be used, and another voice has started (#9711).
  const tellNarrationProblem = (
    ttsController: TTSController,
    playsAudiobook = ttsController.narrationActive,
  ) => {
    const problem = ttsController.narrationProblem;
    if (!problem) return;
    if (isLastingNarrationProblem(problem)) {
      const { book, config } = getBookData(bookKey) ?? {};
      const told = `${book?.hash}-${config?.audiobook?.createdAt}-${problem}`;
      if (toldNarrationProblems.has(told)) return;
      toldNarrationProblems.add(told);
    }
    const canRetry = isPassingNarrationProblem(problem) && !playsAudiobook;
    eventDispatcher.dispatch('toast', {
      type: 'warning',
      message: getNarrationProblemMessage(_, problem, playsAudiobook),
      ...(canRetry
        ? { action: { label: _('Retry'), onClick: () => retryNarration(ttsController) } }
        : {}),
    });
  };

  const retryNarration = async (ttsController: TTSController) => {
    const voicePick = voicePickRef.current;
    const found = await ttsController.retryNarration();
    // Stopped, the book closed, or another voice picked, meanwhile.
    if (ttsControllerRef.current !== ttsController || !ttsController.isViewAttached) return;
    if (voicePickRef.current !== voicePick) return;
    if (found) handleSetVoice(MEDIA_OVERLAY_VOICE_ID, ttsController.ttsLang);
    tellNarrationProblem(ttsController, found);
  };

  // handleTTSSpeak / handleTTSStop (plain functions, registered once at mount via closure)
  const handleTTSSpeak = async (event: CustomEvent) => {
    const { bookKey: ttsBookKey, range, index, oneTime = false } = event.detail;
    if (bookKey !== ttsBookKey) return;
    // Guard against concurrent starts (e.g. rapid double-clicks on the TTS
    // icon). Without this, both invocations race past the `await`s below and
    // end up creating two TTSController instances that speak simultaneously.
    if (isStartingTTSRef.current) return;
    isStartingTTSRef.current = true;
    const generation = ++startGenerationRef.current;

    try {
      const view = getView(bookKey);
      const progress = getProgress(bookKey);
      const viewSettings = getViewSettings(bookKey);
      const bookData = getBookData(bookKey);
      const { location } = progress || {};
      if (!view || !progress || !viewSettings || !bookData || !bookData.book) return;
      const ttsSpeakRange = range as Range | null;
      let ttsFromRange = ttsSpeakRange;
      let ttsFromIndex = typeof index === 'number' ? index : null;
      if (!ttsFromRange && viewSettings.ttsLocation) {
        const ttsCfi = viewSettings.ttsLocation;
        if (isCfiInLocation(ttsCfi, location)) {
          const { index, anchor } = view.resolveCFI(ttsCfi);
          const { doc } = view.renderer.getContents().find((x) => x.index === index) || {};
          if (doc) {
            const anchored = anchor(doc);
            ttsFromRange = anchored && startInNextText(anchored);
            ttsFromIndex = index;
          }
        }
      }

      if (!ttsFromIndex) {
        ttsFromIndex = progress.index;
      }

      if (!ttsFromRange && !bookData.isFixedLayout) {
        ttsFromRange = progress.range;
      }

      const currentSection = view.renderer.getContents().find((x) => x.index === ttsFromIndex);
      if (ttsFromRange && currentSection) {
        const ttsLocation = view.getCFI(currentSection?.index || 0, ttsFromRange);
        viewSettings.ttsLocation = ttsLocation;
        setViewSettings(bookKey, viewSettings);
        if (isCfiInLocation(ttsLocation, location)) {
          setShowBackToCurrentTTSLocation(false);
        }
      }

      if (ttsControllerRef.current) {
        ttsControllerRef.current.stop();
        ttsControllerRef.current = null;
      }

      try {
        // Gesture-path audio unlocks, BEFORE any network/plugin await: WebKit
        // rejects AudioContext.resume() outside the user-gesture window, and
        // speak() itself only runs after preprocessing and preload fetches.
        // The silent keep-alive element runs in browsers only (the apps'
        // native media sessions replace it) — desktop Chromium only surfaces
        // hardware media keys while an HTMLMediaElement is playing, and Edge
        // playback no longer has one.
        unblockAudio();
        void ensureSharedAudioContext();
        // No use_background_audio here: on iOS the native-tts media session
        // claims the audio session itself on activation (non-mixable
        // .playback/.spokenAudio). The old call set .mixWithOthers, which
        // disqualifies the app from Now Playing and fought the claim.
        setTtsClientsInitialized(false);
        setAudioTransport(false);
        setStepsByPage(false);
        setSupportsLyrics(false);
        setVoiceId('');

        // Show the mini player immediately, in the "playing" state: client
        // init below can take a while and the session is conceptually already
        // starting. The catch handler rolls both back if the start fails.
        setShowIndicator(true);
        setIsPlaying(true);
        pausedStartRef.current = false;
        const ttsController = new TTSController(
          appService,
          view,
          !!user?.id,
          preprocessSSMLForTTS,
          handleSectionChange,
        );
        ttsController.setSkipInlineAnnotations(viewSettings.ttsSkipInlineAnnotations ?? false);
        ttsController.setSkipEmbeddedTranslation(viewSettings.hideEmbeddedTranslation ?? false);
        ttsController.setCustomTTSServices(getEnabledCustomTTSServices);
        ttsController.getRoles = () => getViewSettings(bookKey)?.ttsRoles;
        // The constructor takes the view directly (attachView, which also binds
        // this, only runs on the background-session reattach path), so set the
        // book key here or the per-book audio cache never gets a hash to open.
        ttsController.bookKey = bookKey;
        ttsController.pairedAudiobook = bookData.config?.audiobook;
        const { book } = bookData;
        ttsController.loadOverlayRecording = (askServer) =>
          loadOverlayRecording(appService, book, view.book, bookData.config?.audiobook, askServer);
        ttsControllerRef.current = ttsController;
        setTtsController(ttsController);
        ttsSessionManager.claim(bookKey, ttsController, {
          bookKey,
          title: bookData.book.title,
          author: bookData.book.author,
          coverImageUrl: bookData.book.coverImageUrl || null,
          metadataMode: viewSettings.ttsMediaMetadata ?? 'sentence',
          nameBookWithAuthor: true,
          getSectionLabel: () => getProgress(bookKey)?.sectionLabel,
        });
        // Reflect a standing "End of Chapter" preference (or an already-armed
        // numeric timer) on the button immediately, rather than waiting for
        // the next stop/reattach cycle to notice it.
        if (ttsSessionManager.getStopAtChapterEnd()) {
          setTimeoutOption(TTS_STOP_AT_CHAPTER_END);
          setTimeoutTimestamp(0);
        } else {
          const timer = ttsSessionManager.getSleepTimer();
          if (timer) {
            setTimeoutOption(timer.timeoutSec);
            setTimeoutTimestamp(timer.firesAt);
          }
        }

        // Must precede init(): it decides whether this session plays the book's
        // own narration or a synthesized voice.
        ttsController.useNarration = viewSettings.ttsUseNarration ?? true;
        await ttsController.init(bookData.book.primaryLanguage);
        // Turned off while the engines initialized: never touch the view a
        // newer session may own.
        if (startGenerationRef.current !== generation) {
          void ttsController.shutdown();
          return;
        }
        await ttsController.initViewTTS(ttsFromIndex);
        if (startGenerationRef.current !== generation) {
          void ttsController.shutdown();
          return;
        }
        const speechSection = view.renderer.getContents().find((x) => x.index === ttsFromIndex);
        const isPDF = bookData.book.format === 'PDF';
        const primaryLang = isPDF
          ? getPDFSpeechLang(
              bookData.book.primaryLanguage,
              speechSection?.doc.body?.textContent || '',
              isBookLanguageSet(bookData.book, bookData.bookDoc?.metadata.language),
            )
          : bookData.book.primaryLanguage;
        ttsController.sentenceTint = !viewSettings.isEink;
        // Registered at mount: read the theme as it is now.
        const theme = useThemeStore.getState();
        ttsController.setHideTextAhead(!!viewSettings.ttsHideTextAhead, {
          maskColor: theme.themeCode?.bg,
        });
        ttsController.updateHighlightOptions(
          getTTSHighlightOptions(
            viewSettings.ttsHighlightOptions,
            viewSettings.isEink && !viewSettings.isColorEink,
          ),
        );
        ttsController.setHighlightGranularity(viewSettings.ttsHighlightGranularity ?? 'word');
        // A recording has no audio for arbitrary text: it only exists as the
        // clips the publisher timed. Reading a selection aloud from one
        // therefore means starting the narration where that passage is
        // narrated, rather than handing it text it cannot synthesize — which
        // ended the utterance immediately and killed the session.
        const speakSelection = oneTime && !!ttsSpeakRange;
        // The sentence a PDF starts on can be in another script than its page.
        // Its page is split into sentences in this language, so set it first.
        const pdfLang = isPDF && !speakSelection ? parseSSMLLang('', primaryLang) : '';
        if (pdfLang) await ttsController.setLang(pdfLang);
        if (startGenerationRef.current !== generation) {
          void ttsController.shutdown();
          return;
        }
        const narrateSelection = speakSelection && ttsController.narrationActive;
        const ssml =
          speakSelection && !narrateSelection
            ? genSSMLRaw(ttsSpeakRange!.toString().trim())
            : narrateSelection
              ? ttsController.startFromRange(ttsSpeakRange!, ttsFromIndex)
              : ttsFromRange
                ? ttsController.startFromRange(ttsFromRange, ttsFromIndex)
                : view.tts?.start();
        if (ssml) {
          const lang = pdfLang || parseSSMLLang(ssml, primaryLang) || 'en';
          if (!pausedStartRef.current) emitPlaybackState('playing');
          setTtsLang(lang);

          if (!pdfLang) await ttsController.setLang(lang);
          if (startGenerationRef.current !== generation) {
            void ttsController.shutdown();
            return;
          }
          ttsController.setRate(viewSettings.ttsRate);
          ttsController.setSentenceGap(viewSettings.ttsSentenceGap ?? DEFAULT_SENTENCE_GAP_SEC);
          ttsController.setParagraphGap(viewSettings.ttsParagraphGap ?? DEFAULT_PARAGRAPH_GAP_SEC);
          // Narrating a selection is an ordinary session started at that point,
          // so it must not be treated as a one-shot utterance that stops the
          // session the moment the first clip ends.
          ttsController.speak(
            ssml,
            oneTime && !narrateSelection,
            () => handleStop(bookKey),
            () => {
              if (startGenerationRef.current !== generation) return false;
              const paused = !!pausedStartRef.current;
              pausedStartRef.current = null;
              return paused;
            },
          );
          ttsController.setTargetLang(getTTSTargetLang(getViewSettings(bookKey), bookData.book));
          tellNarrationProblem(ttsController);
        } else {
          // Nothing to speak: roll back the optimistic playing state.
          setIsPlaying(false);
          pausedStartRef.current = null;
        }
        setTtsClientsInitialized(true);
        syncClientCapabilities();
        setTTSEnabled(bookKey, true);
      } catch (error) {
        // A start the user cancelled must not touch the session after it.
        if (startGenerationRef.current !== generation) return;
        // The full player may already be open (it opens before init): close
        // it with the mini player rather than leave dead controls up.
        onRequestHidePanel?.();
        setShowIndicator(false);
        setIsPlaying(false);
        pausedStartRef.current = null;
        eventDispatcher.dispatch('toast', {
          message: _('TTS not available for this page'),
          type: 'error',
        });
        console.error(error);
      }
    } finally {
      if (startGenerationRef.current === generation) isStartingTTSRef.current = false;
    }
  };

  const handleTTSStop = async (event: CustomEvent) => {
    const { bookKey: ttsBookKey } = event.detail;
    if (bookKey !== ttsBookKey) return;
    if (ttsControllerRef.current) {
      await handleStop(bookKey);
    } else {
      await ttsSessionManager.stopBook(getBookHashFromKey(bookKey), 'user');
    }
  };

  // Book close (back to library): a live session goes headless instead of
  // dying. Gate on `terminated`, NOT the state value — chapter transitions
  // sit in transit 'stopped' for seconds and closing during one must detach.
  const handleTTSCloseBook = async (event: CustomEvent) => {
    const { bookKey: closingKey } = event.detail;
    if (bookKey !== closingKey) return;
    const controller = ttsControllerRef.current;
    if (!controller) return;
    if (!controller.terminated) {
      ttsSessionManager.detach(getBookHashFromKey(bookKey));
    } else {
      await handleStop(bookKey);
    }
  };

  // Sentence-snapped seek used by the lock-screen scrubber and the panel.
  const handleSeekTo = useCallback(async (seconds: number) => {
    const ttsController = ttsControllerRef.current;
    if (!ttsController) return;
    await ttsController.seekToTime(seconds);
  }, []);

  // Throttled by the scrubber: preview the location under an in-flight drag
  // (navigate + highlight) without moving the session.
  const handleSeekRelative = useCallback(async (seconds: number) => {
    await ttsControllerRef.current?.seekBy(seconds);
  }, []);

  const handleSeekPreview = useCallback((seconds: number) => {
    ttsControllerRef.current?.previewSeekTime(seconds);
  }, []);

  const handleGetPlaybackInfo = useCallback(() => {
    const ttsController = ttsControllerRef.current;
    if (!ttsController) return null;
    // Kick the lazy timeline build (off the playback critical path); the
    // first polls return null until it lands and the UI shows a
    // disabled/reserved row for that state.
    void ttsController.ensureTimeline();
    return ttsController.getPlaybackInfo();
  }, []);

  const handleSupportsPlaybackInfo = useCallback(() => {
    return ttsControllerRef.current?.supportsPlaybackInfo() ?? false;
  }, []);

  // Lyric view (#5755). getLyrics builds the section's line list once per
  // chapter; the state probe is polled, so it stays a plain read.
  const handleGetLyrics = useCallback(async () => {
    return (await ttsControllerRef.current?.getLyrics()) ?? null;
  }, []);

  const handleListDialogue = useCallback(
    async (section: number) => (await ttsControllerRef.current?.listDialogue(section)) ?? null,
    [],
  );

  const handleGetLyricActiveIndex = useCallback(() => {
    return ttsControllerRef.current?.getCurrentLyricIndex() ?? -1;
  }, []);

  // Only while a session exists; an idle reader polls nothing.
  useEffect(() => {
    if (!showIndicator) {
      setBuffering(false);
      setVoiceId('');
      return;
    }
    const poll = () => {
      // Optional call on purpose: this runs in an effect, and a purely
      // cosmetic ring must never be able to throw the reader subtree down if a
      // session hands back something that is not a full controller.
      const next = ttsControllerRef.current?.isBuffering?.() ?? false;
      setBuffering((prev) => (prev === next ? prev : next));
      setVoiceId(ttsControllerRef.current?.getVoiceId?.() ?? '');
    };
    poll();
    const interval = setInterval(poll, TTS_BUFFERING_POLL_MS);
    return () => clearInterval(interval);
  }, [showIndicator]);

  const handleGetLyricPage = useCallback(async (index: number) => {
    return (await ttsControllerRef.current?.getLyricPage(index)) ?? null;
  }, []);

  // The lyric play button means "read from here", so this both moves and plays.
  const handlePlayFromLyric = useCallback(async (index: number) => {
    const ttsController = ttsControllerRef.current;
    if (!ttsController) return;
    await ttsController.seekToLyric(index);
  }, []);

  // Stable handle for the download/chapters surface (reads the cache and
  // drives headless pre-synthesis off the playback path). MUST be memoized:
  // an inline arrow here changes identity every render, which would cascade
  // through useTTSDownloads' refresh callback into its effect and spin an
  // infinite render loop the moment the sheet opens.
  const getController = useCallback(() => ttsControllerRef.current, []);

  // Playback callbacks
  const handleTogglePlay = useCallback(async () => {
    const ttsController = ttsControllerRef.current;
    if (!ttsController || toggleStart()) return;

    if (isPlaying) {
      setIsPlaying(false);
      setIsPaused(true);
      emitPlaybackState('paused');
      await ttsController.pause();
    } else if (isPaused) {
      setIsPlaying(true);
      setIsPaused(false);
      emitPlaybackState('playing');
      // start for forward/backward/setvoice-paused
      // set rate don't pause the tts
      if (ttsController.state === 'paused') {
        await ttsController.resume();
      } else {
        await ttsController.start();
      }
    }
  }, [isPlaying, isPaused]);

  const handleBackward = useCallback(async (byMark = false) => {
    const ttsController = ttsControllerRef.current;
    if (ttsController) {
      await ttsController.backward(byMark);
    }
  }, []);

  const handleForward = useCallback(async (byMark = false) => {
    const ttsController = ttsControllerRef.current;
    if (ttsController) {
      await ttsController.forward(byMark);
    }
  }, []);

  const handleGetLyricLoopRange = useCallback(
    () => ttsControllerRef.current?.getLyricLoopRange() ?? null,
    [],
  );

  const handleToggleLoop = useCallback(() => {
    const ttsController = ttsControllerRef.current;
    if (ttsController) setLoopState(ttsController.toggleLoopPoint());
  }, []);

  const handlePause = useCallback(async () => {
    const ttsController = ttsControllerRef.current;
    if (ttsController) {
      setIsPlaying(false);
      setIsPaused(true);
      emitPlaybackState('paused');
      await ttsController.pause();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The pauses between sentences and between paragraphs are derived from the
  // playback rate, so every entry point that changes the rate has to re-derive
  // them or they stay scaled for the previous one. They all funnel through
  // handleSetRate, which makes this the single owner: scaling the gap here AND
  // again at schedule time gave base/rate^1.6 (#5750).
  const applyRateScaledGaps = useCallback(
    (rate: number) => {
      const sentenceGap = scaleGapForRate(DEFAULT_SENTENCE_GAP_SEC, rate);
      const paragraphGap = scaleGapForRate(DEFAULT_PARAGRAPH_GAP_SEC, rate);
      // Live: both are read at schedule time, so neither needs a restart.
      ttsControllerRef.current?.setSentenceGap(sentenceGap);
      ttsControllerRef.current?.setParagraphGap(paragraphGap);
      const viewSettings = getViewSettings(bookKey);
      if (viewSettings) {
        viewSettings.ttsSentenceGap = sentenceGap;
        viewSettings.ttsParagraphGap = paragraphGap;
        setViewSettings(bookKey, viewSettings);
      }
      // Read the store fresh at call time: a `settings` captured at render goes
      // stale if anything else persisted settings since this hook mounted.
      const { settings, setSettings, saveSettings } = useSettingsStore.getState();
      settings.globalViewSettings.ttsSentenceGap = sentenceGap;
      settings.globalViewSettings.ttsParagraphGap = paragraphGap;
      setSettings(settings);
      saveSettings(envConfig, settings);
    },
    [bookKey, envConfig, getViewSettings, setViewSettings],
  );

  // Rate/voice/timeout/bar controls
  // rate range: 0.5 - 3, 1.0 is normal speed.
  // Short throttle: live AVPlayer rate changes are cheap; the old 3s window
  // dropped trailing slider commits so the UI showed a new speed while audio
  // kept the previous one.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const handleSetRate = useCallback(
    throttle(async (rate: number) => {
      // Before the controller check: the rate is persisted whether or not a
      // session is running (the RSVP overlay can set it with Read Aloud
      // stopped), so the pauses have to follow it either way or the next
      // session starts with pauses scaled for the old rate.
      applyRateScaledGaps(rate);
      const ttsController = ttsControllerRef.current;
      if (!ttsController) return;
      // Native MO / Edge AVPlayer can change rate without tearing down the
      // session. stop→start on continuous narration was racing the rate
      // invoke and often left playback at the old speed.
      if (
        ttsController.state === 'playing' &&
        ttsController.ttsClient.getCapabilities().liveRateChange
      ) {
        await ttsController.setRate(rate);
        return;
      }
      if (ttsController.state === 'playing') {
        await ttsController.stop();
        await ttsController.setRate(rate);
        await ttsController.start();
      } else {
        await ttsController.setRate(rate);
      }
    }, 200),
    [],
  );

  // eslint-disable-next-line react-hooks/exhaustive-deps
  // `suspension`: read on with the new voice if the preview that stopped reading
  // is still the latest. `engine`: the one a voice was picked from in Settings.
  const applyVoice = useCallback(
    throttle(async (voice: string, lang: string, suspension?: object | null, engine?: string) => {
      const ttsController = ttsControllerRef.current;
      if (ttsController) {
        const setVoice = () =>
          engine
            ? ttsController.setVoice(voice, lang, engine)
            : ttsController.setVoice(voice, lang);
        if (
          ttsController.state === 'playing' ||
          (suspension && suspension === ttsController.suspension)
        ) {
          // In the browser on iOS the silent element is released while Web
          // Speech reads, and the start() below, after these awaits, may be
          // too late for the browser to let a new one play. Play it now, still
          // inside the tap when the throttle runs this at once. start()
          // releases it again if the new voice is Web Speech.
          ttsController.unblockSilentAudio();
          await ttsController.stop();
          await setVoice();
          await ttsController.start();
        } else {
          await setVoice();
        }
        syncClientCapabilities();
        // Audio is cached per voice: a running download of this book starts
        // over with the new one instead of finishing the old voice's.
        ttsDownloadManager.restartBook(getBookHashFromKey(bookKey));
      }
    }, 3000),
    [],
  );

  const handleSetVoice = (voice: string, lang: string, resume?: boolean, engine?: string) => {
    // Counted now: the throttle may hold the change back for up to 3 s.
    voicePickRef.current++;
    applyVoice(voice, lang, resume ? ttsControllerRef.current?.suspension : null, engine);
  };

  const handleGetVoices = async (
    lang: string,
    readingEngine = false,
  ): Promise<TTSVoicesGroup[]> => {
    const ttsController = ttsControllerRef.current;
    if (ttsController) {
      return readingEngine
        ? ttsController.ttsClient.getVoices(lang)
        : ttsController.getVoices(lang);
    }
    return [];
  };

  const handleGetVoiceId = () => {
    const ttsController = ttsControllerRef.current;
    if (ttsController) {
      return ttsController.getVoiceId();
    }
    return '';
  };

  // The timer lives in the session manager so it survives reader unmount and
  // stops a background session (a hook-local timer would fire into a dead
  // closure and orphan the audio). TTS_STOP_AT_CHAPTER_END is a sentinel
  // sharing this same picker/option list - "stop when the current chapter
  // ends" instead of a fixed duration - so it's routed to the manager's
  // chapter-end mode instead of the numeric setSleepTimer.
  const handleSelectTimeout = (_bookKey: string, value: number) => {
    setTimeoutOption(value);
    if (value === TTS_STOP_AT_CHAPTER_END) {
      ttsSessionManager.setStopAtChapterEnd(true);
      setTimeoutTimestamp(0);
    } else {
      ttsSessionManager.setStopAtChapterEnd(false);
      ttsSessionManager.setSleepTimer(value);
      setTimeoutTimestamp(value > 0 ? Date.now() + value * 1000 : 0);
    }
  };

  const refreshTtsLang = useCallback(() => {
    const speakingLang = ttsControllerRef.current?.getSpeakingLang();
    if (speakingLang) {
      setTtsLang(speakingLang);
    }
  }, []);

  return {
    isPlaying,
    isPaused,
    ttsLang,
    ttsSectionIndex,
    ttsClientsInited,
    isTTSActive: ttsController !== null,
    showIndicator,
    showBackToCurrentTTSLocation,
    timeoutOption,
    timeoutTimestamp,
    chapterRemainingSec: ttsTime.chapterRemainingSec,
    bookRemainingSec: ttsTime.bookRemainingSec,
    finishAtTimestamp: ttsTime.finishAtTimestamp,
    handleTogglePlay,
    handleHighlight,
    handleBackward,
    handleForward,
    handleToggleLoop,
    handleGetLyricLoopRange,
    loopState,
    handlePause,
    handleSetRate,
    handleSetVoice,
    handleGetVoices,
    handleGetVoiceId,
    handleSelectTimeout,
    handleBackToCurrentTTSLocation,
    handleSeekTo,
    handleSeekPreview,
    handleSeekRelative,
    handleGetPlaybackInfo,
    handleSupportsPlaybackInfo,
    handleGetLyrics,
    handleListDialogue,
    handleGetLyricActiveIndex,
    handleGetLyricPage,
    handlePlayFromLyric,
    audioTransport,
    stepsByPage,
    supportsLyrics,
    supportsNarrationTimeSkip,
    buffering,
    voiceId,
    refreshTtsLang,
    getController,
  };
};
