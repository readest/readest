// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 } }),
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: storeHook(() => ({
    viewStates: {},
    hoveredBookKey: '',
    getViewSettings: () => ({ isEink: false, rtl: false, ...viewSettings }),
  })),
}));

const viewSettings: Record<string, unknown> = {};
const ttsState: Record<string, unknown> = {};
vi.mock('@/app/reader/hooks/useTTSControl', () => ({
  useTTSControl: () => ttsState,
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { hasWindow: false, isIOSApp: true } }),
}));

const useScreenWakeLock = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/useScreenWakeLock', () => ({ useScreenWakeLock }));

vi.mock('@/app/reader/hooks/useSpeakerSync', () => ({ useSpeakerSync: () => 0 }));

vi.mock('@/app/reader/hooks/useTTSDownloads', () => ({
  useTTSDownloads: () => ({
    supported: false,
    chapters: [],
    statuses: new Map(),
    cacheBytes: 0,
    clearing: false,
    items: [],
    itemFor: () => undefined,
    downloadChapter: vi.fn(),
    downloadAll: vi.fn(),
    cancelChapter: vi.fn(),
    cancelAll: vi.fn(),
    clearDownloads: vi.fn(),
    statusOf: () => 'none',
    refresh: vi.fn(),
  }),
}));

vi.mock('@/store/readerProgressStore', () => ({
  useBookProgress: () => ({ index: 0 }),
}));

vi.mock('@/app/reader/components/tts/TTSMiniPlayer', () => ({
  __esModule: true,
  default: ({
    onExpand,
    buffering,
    visible,
    skipInterval,
    onHighlight,
    onPointerHoverChange,
  }: {
    onExpand: () => void;
    buffering: boolean;
    visible: boolean;
    skipInterval?: number;
    onHighlight?: () => void;
    onPointerHoverChange: (inside: boolean) => void;
  }) => (
    <div
      data-testid='mini-player'
      data-visible={String(visible)}
      data-skip={skipInterval ?? 'none'}
      aria-busy={buffering}
      onClick={onExpand}
      onPointerEnter={() => onPointerHoverChange(true)}
    >
      {onHighlight && (
        // Stop the click here: the card's own onClick expands the sheet,
        // which would unmount the card.
        <button
          type='button'
          aria-label='mini-highlight'
          onClick={(e) => {
            e.stopPropagation();
            onHighlight();
          }}
        />
      )}
    </div>
  ),
}));

const speakerSearch = vi.hoisted(() => ({ asked: vi.fn(), ended: vi.fn() }));
vi.mock('@/app/reader/components/tts/useSpeakerSearch', async () => {
  const { useEffect } = await import('react');
  return {
    useSpeakerSearch: (...args: unknown[]) => {
      speakerSearch.asked(...args);
      useEffect(() => () => speakerSearch.ended(), []);
      const search = { running: true, onToggle: () => {} };
      return { service: { name: 'My Model' }, chapter: search, book: search };
    },
  };
});

vi.mock('@/app/reader/components/tts/TTSPlayerSheet', () => ({
  __esModule: true,
  default: ({
    isOpen,
    activeSectionIndex,
    clientsReady,
    skipInterval,
    speakerSearch,
    onClose,
  }: {
    isOpen: boolean;
    activeSectionIndex: number | null;
    clientsReady: boolean;
    skipInterval?: number;
    speakerSearch?: { service: { name: string } };
    onClose: () => void;
  }) =>
    isOpen ? (
      <div
        data-testid='player-sheet'
        data-active-section={activeSectionIndex}
        data-skip={skipInterval ?? 'none'}
        data-ready={String(clientsReady)}
        data-search={speakerSearch?.service.name}
        onClick={onClose}
      />
    ) : null,
}));

import TTSControl from '@/app/reader/components/tts/TTSControl';
import { useSettingsStore } from '@/store/settingsStore';
import type { SystemSettings } from '@/types/settings';

// A store hook called with a selector, or without one for the whole state.
const { storeHook } = vi.hoisted(() => ({
  storeHook:
    <T extends object>(state: () => T) =>
    (select?: (s: T) => unknown) =>
      select ? select(state()) : state(),
}));

const gridInsets = { top: 0, right: 0, bottom: 0, left: 0 };

describe('TTSControl', () => {
  beforeEach(() => {
    Object.assign(ttsState, {
      isPlaying: true,
      buffering: false,
      ttsLang: 'en',
      ttsClientsInited: true,
      showIndicator: true,
      showBackToCurrentTTSLocation: false,
      isTTSActive: true,
      ttsSectionIndex: 2,
      getController: () => null,
      timeoutOption: 0,
      timeoutTimestamp: 0,
      chapterRemainingSec: null,
      handleTogglePlay: vi.fn(),
      handleBackward: vi.fn(),
      handleForward: vi.fn(),
      handleSetRate: vi.fn(),
      handleGetVoices: vi.fn(),
      handleSetVoice: vi.fn(),
      handleGetVoiceId: vi.fn().mockReturnValue(''),
      handleSelectTimeout: vi.fn(),
      handleBackToCurrentTTSLocation: vi.fn(),
      handleSeekTo: vi.fn(),
      handleGetPlaybackInfo: vi.fn().mockReturnValue(null),
      handleSetSentenceGap: vi.fn(),
      handleSupportsPlaybackInfo: vi.fn().mockReturnValue(true),
      audioTransport: false,
      supportsNarrationTimeSkip: false,
      handleSupportsGapControl: vi.fn().mockReturnValue(false),
      refreshTtsLang: vi.fn(),
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    delete viewSettings['paragraphMode'];
  });

  test('mounts the mini player while a session is active', () => {
    render(<TTSControl bookKey='b1' gridInsets={gridInsets} />);
    expect(screen.getByTestId('mini-player')).toBeTruthy();
    expect(screen.queryByTestId('player-sheet')).toBeNull();
  });

  test('renders nothing while no session is active', () => {
    Object.assign(ttsState, { showIndicator: false, ttsClientsInited: false });
    render(<TTSControl bookKey='b1' gridInsets={gridInsets} />);
    expect(screen.queryByTestId('mini-player')).toBeNull();
    expect(screen.queryByTestId('player-sheet')).toBeNull();
  });

  test('mounts the mini player immediately, before the clients are initialized', () => {
    Object.assign(ttsState, { showIndicator: true, ttsClientsInited: false });
    render(<TTSControl bookKey='b1' gridInsets={gridInsets} />);
    expect(screen.getByTestId('mini-player')).toBeTruthy();
    // The full player opens whenever the mini player shows, even while the
    // clients initialize (it fills in once they are ready).
    fireEvent.click(screen.getByTestId('mini-player'));
    expect(screen.getByTestId('player-sheet').getAttribute('data-ready')).toBe('false');
    expect(screen.queryByTestId('mini-player')).toBeNull();
  });

  test('shows loading throughout initialization, then follows audio buffering', () => {
    Object.assign(ttsState, { ttsClientsInited: false, buffering: false });
    const { rerender } = render(<TTSControl bookKey='b1' gridInsets={gridInsets} />);
    expect(screen.getByTestId('mini-player').getAttribute('aria-busy')).toBe('true');
    ttsState['ttsClientsInited'] = true;
    rerender(<TTSControl bookKey='b1' gridInsets={gridInsets} />);
    expect(screen.getByTestId('mini-player').getAttribute('aria-busy')).toBe('false');
    ttsState['buffering'] = true;
    rerender(<TTSControl bookKey='b1' gridInsets={gridInsets} />);
    expect(screen.getByTestId('mini-player').getAttribute('aria-busy')).toBe('true');
  });

  test('expanding the mini player opens the sheet and hides the mini player', () => {
    render(<TTSControl bookKey='b1' gridInsets={gridInsets} />);
    fireEvent.click(screen.getByTestId('mini-player'));
    expect(screen.getByTestId('player-sheet')).toBeTruthy();
    // The two surfaces never show at the same time.
    expect(screen.queryByTestId('mini-player')).toBeNull();
  });

  test('drops the pointer hold when the sheet replaces the card', () => {
    vi.useFakeTimers();
    try {
      render(<TTSControl bookKey='b1' gridInsets={gridInsets} />);
      // The pointer enters the card and opens the sheet: the card unmounts
      // under the pointer, so no pointerleave ever reports it gone.
      fireEvent.pointerEnter(screen.getByTestId('mini-player'));
      fireEvent.click(screen.getByTestId('mini-player'));
      fireEvent.click(screen.getByTestId('player-sheet'));
      expect(screen.getByTestId('mini-player').getAttribute('data-visible')).toBe('true');
      act(() => {
        vi.advanceTimersByTime(5000);
      });
      expect(screen.getByTestId('mini-player').getAttribute('data-visible')).toBe('false');
    } finally {
      vi.useRealTimers();
    }
  });

  test('passes the TTS session section to the chapters indicator', () => {
    render(<TTSControl bookKey='b1' gridInsets={gridInsets} />);
    fireEvent.click(screen.getByTestId('mini-player'));
    expect(screen.getByTestId('player-sheet').getAttribute('data-active-section')).toBe('2');
  });

  test('a search for speakers goes on when the player is closed', () => {
    const { unmount } = render(<TTSControl bookKey='b1' gridInsets={gridInsets} />);
    fireEvent.click(screen.getByTestId('mini-player'));
    const sheet = screen.getByTestId('player-sheet');
    expect(sheet.getAttribute('data-search')).toBe('My Model');
    expect(speakerSearch.asked.mock.lastCall!.slice(0, 3)).toEqual(['b1', true, 2]);
    fireEvent.click(sheet);
    expect(screen.queryByTestId('player-sheet')).toBeNull();
    expect(speakerSearch.ended).not.toHaveBeenCalled();
    unmount();
    expect(speakerSearch.ended).toHaveBeenCalledOnce();
  });

  test('a saved skip interval reaches both players only while narration supports time skips', () => {
    const { settings } = useSettingsStore.getState();
    useSettingsStore.setState({
      settings: { ...settings, ttsNarrationSkipSeconds: 5 } as SystemSettings,
    });
    try {
      const { rerender } = render(<TTSControl bookKey='b1' gridInsets={gridInsets} />);
      expect(screen.getByTestId('mini-player').getAttribute('data-skip')).toBe('none');

      ttsState['supportsNarrationTimeSkip'] = true;
      rerender(<TTSControl bookKey='b1' gridInsets={gridInsets} />);
      expect(screen.getByTestId('mini-player').getAttribute('data-skip')).toBe('5');
      fireEvent.click(screen.getByTestId('mini-player'));
      expect(screen.getByTestId('player-sheet').getAttribute('data-skip')).toBe('5');
    } finally {
      useSettingsStore.setState({ settings });
    }
  });

  // #8498: the card offers Highlight exactly when the sheet does. A paired
  // audiobook knows only the chapter playing, so it has nothing to highlight.
  test('hands Highlight to the mini player only while a passage can be highlighted', () => {
    const handleHighlight = vi.fn();
    Object.assign(ttsState, {
      handleHighlight,
      getController: () => ({ supportsPassageHighlight: true }),
    });
    const { rerender } = render(<TTSControl bookKey='b1' gridInsets={gridInsets} />);
    fireEvent.click(screen.getByLabelText('mini-highlight'));
    expect(handleHighlight).toHaveBeenCalledOnce();

    // Highlight acts in place: the card stays up, the sheet stays shut.
    expect(screen.getByTestId('mini-player')).toBeTruthy();
    expect(screen.queryByTestId('player-sheet')).toBeNull();

    ttsState['getController'] = () => ({ supportsPassageHighlight: false });
    rerender(<TTSControl bookKey='b1' gridInsets={gridInsets} />);
    expect(screen.getByTestId('mini-player')).toBeTruthy();
    expect(screen.queryByLabelText('mini-highlight')).toBeNull();
  });

  test('shows the back-to-TTS-location pill when reading has drifted', () => {
    Object.assign(ttsState, { showBackToCurrentTTSLocation: true });
    render(<TTSControl bookKey='b1' gridInsets={gridInsets} />);
    expect(screen.getByText('Back to Read Aloud')).toBeTruthy();
  });

  // The page behind the overlay can fall behind a voice the overlay follows. Its
  // own pill, "Following audio" or "Resume audio", is in the same place.
  test('leaves the back-to-TTS-location pill to Paragraph Mode', () => {
    Object.assign(ttsState, { showBackToCurrentTTSLocation: true });
    viewSettings['paragraphMode'] = { enabled: true };
    const { rerender } = render(<TTSControl bookKey='b1' gridInsets={gridInsets} />);
    expect(screen.queryByText('Back to Read Aloud')).toBeNull();

    viewSettings['paragraphMode'] = { enabled: false };
    rerender(<TTSControl bookKey='b1' gridInsets={gridInsets} />);
    expect(screen.getByText('Back to Read Aloud')).toBeTruthy();
  });

  test('keeps the pill when Paragraph Mode closes while it fades out', () => {
    vi.useFakeTimers();
    try {
      Object.assign(ttsState, { showBackToCurrentTTSLocation: true });
      const { rerender } = render(<TTSControl bookKey='b1' gridInsets={gridInsets} />);
      for (const enabled of [true, false]) {
        viewSettings['paragraphMode'] = { enabled };
        rerender(<TTSControl bookKey='b1' gridInsets={gridInsets} />);
        act(() => vi.advanceTimersByTime(100));
      }
      act(() => vi.advanceTimersByTime(1000));
      expect(screen.getByText('Back to Read Aloud')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  // #8663
  describe('Keep Screen Awake During Read Aloud', () => {
    const saved = useSettingsStore.getState().settings;
    // As saveSysSettings does: the same settings object, changed in place.
    const turn = (ttsScreenWakeLock: boolean) => {
      const { settings, setSettings } = useSettingsStore.getState();
      settings.ttsScreenWakeLock = ttsScreenWakeLock;
      setSettings(settings);
    };
    const wakeLockRequested = () => useScreenWakeLock.mock.lastCall?.[0];

    beforeEach(() => useSettingsStore.setState({ settings: { ...saved } as SystemSettings }));
    afterEach(() => useSettingsStore.setState({ settings: saved }));

    test('holds the screen on while the voice reads and lets go on pause', () => {
      turn(true);
      const { rerender } = render(<TTSControl bookKey='b1' gridInsets={gridInsets} />);
      expect(useScreenWakeLock).toHaveBeenLastCalledWith(true, false, true);

      ttsState['isPlaying'] = false;
      rerender(<TTSControl bookKey='b1' gridInsets={gridInsets} />);
      expect(wakeLockRequested()).toBe(false);

      ttsState['isPlaying'] = true;
      rerender(<TTSControl bookKey='b1' gridInsets={gridInsets} />);
      expect(wakeLockRequested()).toBe(true);
    });

    // Keep Screen Awake itself lets go after 15 minutes without a touch.
    test('holds the screen on while the voice reads under Keep Screen Awake', () => {
      turn(false);
      useSettingsStore.getState().settings.screenWakeLock = true;
      render(<TTSControl bookKey='b1' gridInsets={gridInsets} />);
      expect(wakeLockRequested()).toBe(true);
    });

    test('follows the switch while the voice reads', () => {
      turn(false);
      render(<TTSControl bookKey='b1' gridInsets={gridInsets} />);
      expect(wakeLockRequested()).toBe(false);

      act(() => turn(true));
      expect(wakeLockRequested()).toBe(true);

      act(() => turn(false));
      expect(wakeLockRequested()).toBe(false);
    });
  });
});
