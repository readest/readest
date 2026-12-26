import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const pushMock = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock }),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ safeAreaInsets: { top: 0, right: 0, bottom: 20, left: 0 } }),
}));

const getBookData = vi.fn();
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: () => ({ getBookData }),
}));

const navigateToReader = vi.fn();
vi.mock('@/utils/nav', () => ({
  navigateToReader: (...args: unknown[]) => navigateToReader(...args),
}));

const env = vi.hoisted(() => ({ appService: { hasWindow: false } }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: env.appService }),
}));

const tauriHandleOnCloseWindow = vi.hoisted(() =>
  vi.fn(async (_callback: () => unknown) => () => {}),
);
vi.mock('@/utils/window', () => ({ tauriHandleOnCloseWindow }));

const mockManager = vi.hoisted(() => {
  class MockSessionManager extends EventTarget {
    session: {
      bookHash: string;
      bookKey: string;
      controller: {
        state: string;
        pause: ReturnType<typeof vi.fn>;
        start: ReturnType<typeof vi.fn>;
        resume?: ReturnType<typeof vi.fn>;
      };
    } | null = null;
    sleepTimer: { timeoutSec: number; firesAt: number } | null = null;
    stopActive = vi.fn().mockResolvedValue(undefined);
    getActiveSession() {
      return this.session;
    }
    getSleepTimer() {
      return this.sleepTimer;
    }
    emitSessionChanged(reason: string) {
      this.dispatchEvent(
        new CustomEvent('session-changed', { detail: { session: this.session, reason } }),
      );
    }
  }
  return new MockSessionManager();
});
vi.mock('@/services/tts', () => ({
  ttsSessionManager: mockManager,
}));

import { eventDispatcher } from '@/utils/event';
import NowPlayingBar from '@/app/library/components/NowPlayingBar';

const makeSession = (state = 'playing', kind: 'tts' | 'audiobook' = 'tts') => ({
  bookHash: 'hashA',
  bookKey: 'hashA-r1',
  controller: Object.assign(new EventTarget(), {
    kind,
    state,
    downloadPercent: null as number | null,
    pause: vi.fn().mockResolvedValue(true),
    start: vi.fn().mockResolvedValue(undefined),
    resume: vi.fn().mockResolvedValue(undefined),
  }),
});

describe('NowPlayingBar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockManager.session = null;
    mockManager.sleepTimer = null;
    env.appService.hasWindow = false;
    getBookData.mockReturnValue({
      book: { title: 'Alice in Wonderland', coverImageUrl: null },
    });
  });

  afterEach(() => {
    cleanup();
  });

  test('renders nothing without an active session', () => {
    const { container } = render(<NowPlayingBar isSelectMode={false} />);
    expect(container.firstChild).toBeNull();
  });

  test('shows the book title while a session is active', () => {
    mockManager.session = makeSession();
    render(<NowPlayingBar isSelectMode={false} />);
    expect(screen.getByText('Alice in Wonderland')).toBeTruthy();
    expect(screen.getByRole('status')).toBeTruthy();
  });

  // #9474: the listener left the player while its track downloads.
  test('says so while an audiobook track downloads', () => {
    const session = makeSession('stopped', 'audiobook');
    session.controller.downloadPercent = 45;
    mockManager.session = session;
    render(<NowPlayingBar isSelectMode={false} />);
    // E-ink can't draw faded text.
    const label = screen.getByText('Downloading… {{percent}}%');
    expect([...label.classList].filter((c) => c.includes('opacity'))).toEqual([
      'not-eink:opacity-70',
    ]);

    act(() => {
      session.controller.downloadPercent = null;
      session.controller.dispatchEvent(new CustomEvent('tts-download-progress'));
    });
    expect(screen.queryByText(/Downloading/)).toBeNull();
  });

  test('hides in select mode even with an active session', () => {
    mockManager.session = makeSession();
    const { container } = render(<NowPlayingBar isSelectMode={true} />);
    expect(container.firstChild).toBeNull();
  });

  test('play/pause button drives the session controller without opening the book', () => {
    const session = makeSession('playing');
    mockManager.session = session;
    render(<NowPlayingBar isSelectMode={false} />);
    fireEvent.click(screen.getByLabelText('Pause'));
    expect(session.controller.pause).toHaveBeenCalled();
    expect(navigateToReader).not.toHaveBeenCalled();
  });

  // #7048: Play after a mid-sentence pause continues in place instead of
  // re-reading the sentence; other paused flavours still restart.
  test('play resumes a mid-sentence pause in place', () => {
    const session = makeSession('paused');
    mockManager.session = session;
    render(<NowPlayingBar isSelectMode={false} />);
    fireEvent.click(screen.getByLabelText('Play'));
    expect(session.controller.resume).toHaveBeenCalled();
    expect(session.controller.start).not.toHaveBeenCalled();
  });

  test('play restarts after a non-resumable pause', () => {
    const session = makeSession('forward-paused');
    mockManager.session = session;
    render(<NowPlayingBar isSelectMode={false} />);
    fireEvent.click(screen.getByLabelText('Play'));
    expect(session.controller.start).toHaveBeenCalled();
    expect(session.controller.resume).not.toHaveBeenCalled();
  });

  test('glyph follows the relayed tts-playback-state channel', async () => {
    mockManager.session = makeSession('playing');
    render(<NowPlayingBar isSelectMode={false} />);
    expect(screen.getByLabelText('Pause')).toBeTruthy();
    await act(async () => {
      await eventDispatcher.dispatch('tts-playback-state', {
        bookKey: 'hashA-r1',
        state: 'paused',
      });
    });
    expect(screen.getByLabelText('Play')).toBeTruthy();
  });

  test('stop hides the bar optimistically and stops the session', () => {
    mockManager.session = makeSession();
    const { container } = render(<NowPlayingBar isSelectMode={false} />);
    fireEvent.click(screen.getByLabelText('Stop reading aloud'));
    expect(mockManager.stopActive).toHaveBeenCalledWith('user');
    expect(container.firstChild).toBeNull();
  });

  test('tapping the body opens the book in the SAME window', () => {
    mockManager.session = makeSession();
    render(<NowPlayingBar isSelectMode={false} />);
    fireEvent.click(screen.getByText('Alice in Wonderland'));
    expect(navigateToReader).toHaveBeenCalledWith(expect.anything(), ['hashA']);
  });

  test('tapping the body routes an audiobook session to the player instead of the reader', () => {
    mockManager.session = makeSession('playing', 'audiobook');
    render(<NowPlayingBar isSelectMode={false} />);
    fireEvent.click(screen.getByText('Alice in Wonderland'));
    expect(pushMock).toHaveBeenCalledWith('/player?id=hashA');
    expect(navigateToReader).not.toHaveBeenCalled();
  });

  test('disappears when the manager reports the session stopped', () => {
    mockManager.session = makeSession();
    const { container } = render(<NowPlayingBar isSelectMode={false} />);
    expect(container.firstChild).not.toBeNull();
    act(() => {
      mockManager.session = null;
      mockManager.emitSessionChanged('stopped');
    });
    expect(container.firstChild).toBeNull();
  });

  test('shows a sleep timer countdown chip when a timer is armed', () => {
    mockManager.session = makeSession();
    mockManager.sleepTimer = { timeoutSec: 600, firesAt: Date.now() + 90_000 };
    render(<NowPlayingBar isSelectMode={false} />);
    expect(screen.getByText(/^1:(2\d|30)$/)).toBeTruthy();
  });

  // The session outlives its book but not the window: native narration keeps
  // playing after the webview is destroyed, so closing the window stops it.
  test('closing the window stops a live session', async () => {
    env.appService.hasWindow = true;
    mockManager.session = makeSession();
    render(<NowPlayingBar isSelectMode={false} />);
    expect(tauriHandleOnCloseWindow).toHaveBeenCalledTimes(1);

    await tauriHandleOnCloseWindow.mock.calls[0]![0]();
    expect(mockManager.stopActive).toHaveBeenCalledWith('quit');
  });

  // A stalled native teardown must not keep the window open.
  test('a stalled stop does not hold the window close', async () => {
    vi.useFakeTimers();
    try {
      env.appService.hasWindow = true;
      mockManager.session = makeSession();
      mockManager.stopActive.mockReturnValueOnce(new Promise<void>(() => {}));
      render(<NowPlayingBar isSelectMode={false} />);

      let closed = false;
      void Promise.resolve(tauriHandleOnCloseWindow.mock.calls[0]![0]()).then(() => {
        closed = true;
      });
      await vi.advanceTimersByTimeAsync(3000);
      expect(closed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  // Quit exits the process without closing the window first.
  test('quitting the app stops a live session', async () => {
    env.appService.hasWindow = true;
    mockManager.session = makeSession();
    render(<NowPlayingBar isSelectMode={false} />);

    await eventDispatcher.dispatch('quit-app');
    expect(mockManager.stopActive).toHaveBeenCalledWith('quit');
  });

  test('leaves the window close alone without a session or a window', () => {
    env.appService.hasWindow = true;
    render(<NowPlayingBar isSelectMode={false} />);
    cleanup();
    env.appService.hasWindow = false;
    mockManager.session = makeSession();
    render(<NowPlayingBar isSelectMode={false} />);
    expect(tauriHandleOnCloseWindow).not.toHaveBeenCalled();
  });
});
