// @vitest-environment happy-dom
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import type { BookProgress } from '@/types/book';

const mocks = vi.hoisted(() => ({
  open: vi.fn(),
  getBookData: vi.fn(() => null as unknown),
  progress: null as BookProgress | null,
  playbackState: null as 'playing' | 'paused' | null,
  db: {
    recordEvents: vi.fn(),
  },
}));

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: {} }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/store/readerProgressStore', () => ({
  useBookProgress: () => mocks.progress,
  getBookProgress: () => mocks.progress,
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: () => mocks.getBookData,
}));
vi.mock('@/services/statistics/statisticsDb', () => ({
  StatisticsDb: { open: mocks.open },
}));
vi.mock('@/services/statistics/statsSync', () => ({
  pushStats: vi.fn(),
  pullStats: vi.fn(),
}));
vi.mock('@/services/sync/syncCategories', () => ({ isSyncCategoryEnabled: () => false }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: { getState: () => ({ settings: { bookorbit: {}, grimmory: {} } }) },
}));
vi.mock('@/libs/sync', () => ({ SyncClient: class {} }));
vi.mock('@/services/tts/TTSSessionManager', () => ({
  ttsSessionManager: {
    getPlaybackState: () => mocks.playbackState,
    getActiveSession: () => (mocks.playbackState ? { bookHash: 'hash1' } : null),
  },
  getBookHashFromKey: (key: string) => key.split('-')[0],
}));

import { eventDispatcher } from '@/utils/event';
import ReadingStatsTracker from '@/app/reader/components/ReadingStatsTracker';

describe('ReadingStatsTracker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('contains a database-open failure instead of leaking an unhandled rejection', async () => {
    const error = new Error('synthetic database open failure');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.open.mockRejectedValueOnce(error);

    render(<ReadingStatsTracker bookKey='book-1' />);

    await waitFor(() => {
      expect(warn).toHaveBeenCalledWith('[stats] background operation failed:', error);
    });
  });
});

describe('ReadingStatsTracker while TTS plays', () => {
  const BOOK_KEY = 'hash1-view1';

  const setPage = (current: number) => {
    mocks.progress = {
      pageinfo: { current, next: current + 1, total: 100 },
    } as unknown as BookProgress;
  };

  const mount = () => render(<ReadingStatsTracker bookKey={BOOK_KEY} />);

  const settle = async (ms = 0) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  };

  const emitPlaybackState = async (state: string, bookKey = BOOK_KEY) => {
    await act(async () => {
      await eventDispatcher.dispatch('tts-playback-state', { bookKey, state });
    });
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mocks.open.mockResolvedValue(mocks.db);
    mocks.db.recordEvents.mockResolvedValue(undefined);
    mocks.getBookData.mockReturnValue({
      book: { hash: 'md5-1', title: 'Book', author: 'Author' },
      bookDoc: { metadata: { language: 'en-US' } },
    } as unknown as null);
    mocks.playbackState = null;
    setPage(0);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('records page dwell normally when TTS is idle', async () => {
    const { rerender } = mount();
    await settle();

    await settle(30_000);
    setPage(1);
    rerender(<ReadingStatsTracker bookKey={BOOK_KEY} />);
    await settle();

    expect(mocks.db.recordEvents).toHaveBeenCalled();
  });

  it('keeps a long page read whole and stops counting after five idle minutes', async () => {
    // A large screen holds more than two minutes of text (#8738).
    const { rerender, unmount } = mount();
    await settle(250_000);
    setPage(1);
    rerender(<ReadingStatsTracker bookKey={BOOK_KEY} />);
    await settle(600_000);
    unmount();
    await settle();

    const saved = mocks.db.recordEvents.mock.calls.flatMap(([, events]) => events);
    expect(saved.map((e) => [e.page, e.duration])).toEqual([
      [1, 250],
      [2, 300],
    ]);
  });

  // A page of `words` words followed by the next page's text.
  const pageOf = (words: number) => {
    const doc = new Window().document as unknown as Document;
    const page = 'word '.repeat(words);
    const text = doc.createTextNode(`${page}The next page.`);
    doc.body.append(text);
    return (current: number) => {
      setPage(current);
      const range = doc.createRange();
      range.setStart(text, current ? page.length : 0);
      range.setEnd(text, current ? text.length : page.length - 1);
      mocks.progress = { ...mocks.progress!, index: 0, range };
    };
  };

  it.each([
    [80, 20_000],
    // A two-page spread on a large desktop screen read at 250 words/min outlasts
    // the idle timeout, which has already saved that page: the next page carries it.
    [1500, 360_000],
  ])('saves the %i words passed during a forward turn after %i ms with a page event', async (words, ms) => {
    const openPage = pageOf(words);
    const startTimeMs = Date.now();
    openPage(0);
    const { rerender, unmount } = mount();
    await settle(ms);
    openPage(1);
    rerender(<ReadingStatsTracker bookKey={BOOK_KEY} />);
    await settle(5_000);
    unmount();
    await settle();

    const saved = mocks.db.recordEvents.mock.calls.flatMap(([, events]) => events);
    expect(saved.filter((e) => e.speed).map((e) => e.speed)).toEqual([
      [{ lang: 'en', unit: 'words', count: words, durationMs: ms, startTimeMs }],
    ]);
  });

  // Page 1 is left after 10 s for `awayMs`; pages 2 and 3 are turned 20 s apart.
  const readPagesWithBlur = async (blurred: 'app' | 'page', awayMs: number, away: boolean) => {
    const doc = new Window().document as unknown as Document;
    const page = 'word '.repeat(80);
    const text = doc.createTextNode(page.repeat(3));
    doc.body.append(text);
    const openPage = (current: number) => {
      setPage(current);
      const range = doc.createRange();
      range.setStart(text, current * page.length);
      range.setEnd(text, (current + 1) * page.length - 1);
      mocks.progress = { ...mocks.progress!, index: 0, range };
    };
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    openPage(0);
    const { rerender, unmount } = mount();
    await settle(10_000);
    hasFocus.mockReturnValue(!away);
    if (blurred === 'app') window.dispatchEvent(new window.Event('blur'));
    else doc.defaultView!.dispatchEvent(new (doc.defaultView as typeof window).Event('blur'));
    await settle(awayMs);
    hasFocus.mockReturnValue(true);
    for (const current of [1, 2]) {
      openPage(current);
      rerender(<ReadingStatsTracker bookKey={BOOK_KEY} />);
      await settle(20_000);
    }
    unmount();
    await settle();
    const saved = mocks.db.recordEvents.mock.calls.flatMap(([, events]) => events);
    return {
      paces: saved.flatMap((e) => e.speed ?? []).map((s) => [s.count, s.durationMs]),
      seconds: saved.map((e) => e.duration),
    };
  };

  it.each([
    'app',
    'page',
  ] as const)("leaves a page out of the reading speed when the %s's window loses focus to another one (#9681)", async (blurred) => {
    const { paces, seconds } = await readPagesWithBlur(blurred, 40_000, true);
    expect(paces).toEqual([[80, 20_000]]);
    expect(seconds).toEqual([50, 20, 20]);
  });

  it('keeps timing a page when focus only moves within the window', async () => {
    const { paces } = await readPagesWithBlur('app', 10_000, false);
    expect(paces).toEqual([
      [80, 20_000],
      [80, 20_000],
    ]);
  });

  it('keeps each sample a page carries, with its own start', async () => {
    // An idle pause saved page 1 before midnight, so page 2 carries page 1's
    // sample with its own, which starts after midnight.
    const midnight = new Date(2026, 10, 30).getTime();
    vi.setSystemTime(midnight - 350_000);
    const doc = new Window().document as unknown as Document;
    const page = 'word '.repeat(500);
    const text = doc.createTextNode(page.repeat(3));
    doc.body.append(text);
    const openPage = (current: number) => {
      setPage(current);
      const range = doc.createRange();
      range.setStart(text, current * page.length);
      range.setEnd(text, (current + 1) * page.length - 1);
      mocks.progress = { ...mocks.progress!, index: 0, range };
    };
    openPage(0);
    const { rerender, unmount } = mount();
    await settle(360_000);
    openPage(1);
    rerender(<ReadingStatsTracker bookKey={BOOK_KEY} />);
    await settle(60_000);
    openPage(2);
    rerender(<ReadingStatsTracker bookKey={BOOK_KEY} />);
    await settle(5_000);
    unmount();
    await settle();

    const saved = mocks.db.recordEvents.mock.calls.flatMap(([, events]) => events);
    const sample = { lang: 'en', unit: 'words', count: 500 };
    expect(saved.filter((e) => e.speed).map((e) => e.speed)).toEqual([
      [
        { ...sample, durationMs: 360_000, startTimeMs: midnight - 350_000 },
        { ...sample, durationMs: 60_000, startTimeMs: midnight + 10_000 },
      ],
    ]);
  });

  it('keeps the pages read and the book closed before the statistics DB opens', async () => {
    // On a slow first web visit the DB's WASM can take minutes to load.
    let opened!: (db: typeof mocks.db) => void;
    mocks.open.mockReturnValue(new Promise((resolve) => (opened = resolve)));
    const { rerender, unmount } = mount();
    await settle(30_000);
    setPage(1);
    rerender(<ReadingStatsTracker bookKey={BOOK_KEY} />);
    await settle(20_000);
    unmount();
    await settle();
    expect(mocks.db.recordEvents).not.toHaveBeenCalled();

    await act(async () => opened(mocks.db));
    await settle();

    const saved = mocks.db.recordEvents.mock.calls.flatMap(([, events]) => events);
    expect(saved.map((e) => [e.page, e.duration])).toEqual([
      [1, 30],
      [2, 20],
    ]);
  });

  it('stops recording page dwell while TTS is playing', async () => {
    const { rerender } = mount();
    await settle();
    await emitPlaybackState('playing');

    await settle(30_000);
    setPage(1);
    rerender(<ReadingStatsTracker bookKey={BOOK_KEY} />);
    await settle(30_000);
    setPage(2);
    rerender(<ReadingStatsTracker bookKey={BOOK_KEY} />);
    await settle();

    expect(mocks.db.recordEvents).not.toHaveBeenCalled();
  });

  it('resumes recording once TTS stops', async () => {
    const { rerender } = mount();
    await settle();
    await emitPlaybackState('playing');
    await settle(30_000);
    await emitPlaybackState('stopped');

    await settle(30_000);
    setPage(1);
    rerender(<ReadingStatsTracker bookKey={BOOK_KEY} />);
    await settle();

    expect(mocks.db.recordEvents).toHaveBeenCalled();
  });

  it('starts dormant when mounted into an already-playing session', async () => {
    mocks.playbackState = 'playing';
    const { rerender } = mount();
    await settle();

    await settle(30_000);
    setPage(1);
    rerender(<ReadingStatsTracker bookKey={BOOK_KEY} />);
    await settle();

    expect(mocks.db.recordEvents).not.toHaveBeenCalled();
  });

  // RSVP speed reading reports each word it shows, at its place in the book.
  const showWord = async (fraction: number, word: string, text = 'word') => {
    await act(async () => {
      await eventDispatcher.dispatch('rsvp-position', { bookKey: BOOK_KEY, fraction, word, text });
    });
  };
  const closeRsvp = async () => {
    await act(async () => {
      await eventDispatcher.dispatch('rsvp-position', { bookKey: BOOK_KEY });
    });
  };
  const savedEvents = () => mocks.db.recordEvents.mock.calls.flatMap(([, events]) => events);

  it('records the time and pace of RSVP speed reading on the pages of the words shown', async () => {
    const startTimeMs = Date.now();
    const { rerender, unmount } = mount();
    await settle();
    // 600 words at 240 words/min over pages 3-5 of 100, while the page on
    // screen stays put: the overlay covers it.
    for (let i = 0; i < 600; i++) {
      if (i === 300) {
        // Reading on into the next section moves the view.
        setPage(9);
        rerender(<ReadingStatsTracker bookKey={BOOK_KEY} />);
      }
      await showWord((2.001 + i / 200) / 100, `0:${i}`);
      await settle(250);
    }
    await closeRsvp();
    unmount();
    await settle();

    const saved = savedEvents();
    expect(saved.map((e) => [e.page, e.duration])).toEqual([
      [3, 50],
      [4, 50],
      [5, 50],
    ]);
    const sample = { lang: 'en', unit: 'words', count: 200, durationMs: 50_000 };
    expect(saved.filter((e) => e.speed).flatMap((e) => e.speed)).toEqual([
      { ...sample, startTimeMs },
      { ...sample, startTimeMs: startTimeMs + 50_000 },
      // RSVP closes on page 5: its sample ends at its last word.
      { ...sample, durationMs: 199 * 250, startTimeMs: startTimeMs + 100_000 },
    ]);
  });

  it('keeps all the time of a long RSVP page instead of capping it', async () => {
    const { unmount } = mount();
    await settle();
    // 600 words at 100 words/min, all on page 3.
    for (let i = 0; i < 600; i++) {
      await showWord(0.025, `0:${i}`);
      await settle(600);
    }
    await closeRsvp();
    unmount();
    await settle();

    const saved = savedEvents().filter((e) => e.page === 3);
    expect(saved.reduce((sum, e) => sum + e.duration, 0)).toBe(360);
    expect(Math.max(...saved.map((e) => e.duration))).toBeLessThanOrEqual(300);
  });

  it('keeps the time read on a page before RSVP starts on it', async () => {
    setPage(2);
    const { unmount } = mount();
    await settle(100_000);
    // RSVP starts on page 3, the page on screen, and reads on it for 60 s.
    for (let i = 0; i < 240; i++) {
      await showWord(0.025, `0:${i}`);
      await settle(250);
    }
    await closeRsvp();
    unmount();
    await settle();

    const saved = savedEvents().filter((e) => e.page === 3);
    expect(saved.reduce((sum, e) => sum + e.duration, 0)).toBe(160);
  });

  it('ends the pace of the page RSVP closes on at its last word', async () => {
    const startTimeMs = Date.now();
    const { unmount } = mount();
    await settle();
    for (let i = 0; i < 150; i++) {
      await showWord(0.025, `0:${i}`);
      await settle(250);
    }
    // Paused on the last word for a minute, then closed.
    await settle(60_000);
    await closeRsvp();
    unmount();
    await settle();

    expect(savedEvents().flatMap((e) => e.speed ?? [])).toEqual([
      { lang: 'en', unit: 'words', count: 150, durationMs: 149 * 250, startTimeMs },
    ]);
  });

  it('leaves RSVP time to the TTS recorder while TTS plays', async () => {
    const { unmount } = mount();
    await settle();
    await emitPlaybackState('playing');
    for (let i = 0; i < 100; i++) {
      await showWord((2.001 + i / 50) / 100, `0:${i}`);
      await settle(500);
    }
    await closeRsvp();
    unmount();
    await settle();

    expect(mocks.db.recordEvents).not.toHaveBeenCalled();
  });

  it('keeps recording when another book is the one being read aloud', async () => {
    const { rerender } = mount();
    await settle();
    await emitPlaybackState('playing', 'hash2-view1');

    await settle(30_000);
    setPage(1);
    rerender(<ReadingStatsTracker bookKey={BOOK_KEY} />);
    await settle();

    expect(mocks.db.recordEvents).toHaveBeenCalled();
  });
});
