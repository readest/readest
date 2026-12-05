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
    // A desktop two-page spread read at 250 words/min outlasts the idle timeout,
    // which has already saved that page: the next page carries it.
    [750, 180_000],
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

  it('keeps each sample a page carries, with its own start', async () => {
    // An idle pause saved page 1 before midnight, so page 2 carries page 1's
    // sample with its own, which starts after midnight.
    const midnight = new Date(2026, 10, 30).getTime();
    vi.setSystemTime(midnight - 170_000);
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
    await settle(180_000);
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
        { ...sample, durationMs: 180_000, startTimeMs: midnight - 170_000 },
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

  const emitRsvpState = async (detail: Record<string, unknown>) => {
    await act(async () => {
      await eventDispatcher.dispatch('rsvp-playback-state', { bookKey: BOOK_KEY, ...detail });
    });
  };

  // 300 wpm: five words a second, one state change per chunk as RSVP emits.
  const playRsvpWords = async (seconds: number, fromIndex: number) => {
    for (let i = 1; i <= seconds; i++) {
      await emitRsvpState({
        active: true,
        playing: true,
        currentIndex: fromIndex + i * 5,
        totalWords: 1000,
        hasCJK: false,
      });
      await settle(1_000);
    }
  };

  it('records RSVP time past the event cap with its word pace', async () => {
    mount();
    await settle();
    await emitRsvpState({ active: true, playing: true, currentIndex: 0, totalWords: 1000 });
    await playRsvpWords(130, 0);
    await emitRsvpState({ active: false, playing: false, currentIndex: 650, totalWords: 1000 });
    await settle();

    const saved = mocks.db.recordEvents.mock.calls.flatMap(([, events]) => events);
    expect(saved.reduce((sum, e) => sum + e.duration, 0)).toBe(130);
    expect(saved.filter((e) => e.speed).flatMap((e) => e.speed)).toEqual([
      { lang: 'en', unit: 'words', count: 300, durationMs: 60_000, startTimeMs: expect.any(Number) },
      { lang: 'en', unit: 'words', count: 300, durationMs: 60_000, startTimeMs: expect.any(Number) },
      { lang: 'en', unit: 'words', count: 50, durationMs: 10_000, startTimeMs: expect.any(Number) },
    ]);
  });

  it('counts an RSVP pause in the dwell but not in the pace', async () => {
    mount();
    await settle();
    await emitRsvpState({ active: true, playing: true, currentIndex: 0, totalWords: 1000 });
    await playRsvpWords(10, 0);
    await emitRsvpState({ active: true, playing: false, currentIndex: 50, totalWords: 1000 });
    await settle(30_000);
    await emitRsvpState({ active: false, playing: false, currentIndex: 50, totalWords: 1000 });
    await settle();

    const saved = mocks.db.recordEvents.mock.calls.flatMap(([, events]) => events);
    expect(saved.reduce((sum, e) => sum + e.duration, 0)).toBe(40);
    expect(saved.filter((e) => e.speed).flatMap((e) => e.speed)).toEqual([
      { lang: 'en', unit: 'words', count: 50, durationMs: 10_000, startTimeMs: expect.any(Number) },
    ]);
  });

  it('does not bill words skipped by RSVP manual navigation', async () => {
    mount();
    await settle();
    await emitRsvpState({ active: true, playing: true, currentIndex: 0, totalWords: 1000 });
    await playRsvpWords(10, 0);
    await emitRsvpState({
      active: true,
      playing: true,
      currentIndex: 500,
      totalWords: 1000,
      manualNav: true,
    });
    await playRsvpWords(10, 500);
    await emitRsvpState({ active: false, playing: false, currentIndex: 550, totalWords: 1000 });
    await settle();

    const saved = mocks.db.recordEvents.mock.calls.flatMap(([, events]) => events);
    expect(saved.filter((e) => e.speed).flatMap((e) => e.speed)).toEqual([
      { lang: 'en', unit: 'words', count: 100, durationMs: 20_000, startTimeMs: expect.any(Number) },
    ]);
  });

  it('leaves RSVP time to the TTS recorder while TTS plays', async () => {
    mount();
    await settle();
    await emitPlaybackState('playing');
    await emitRsvpState({ active: true, playing: true, currentIndex: 0, totalWords: 1000 });
    await playRsvpWords(70, 0);
    await emitRsvpState({ active: false, playing: false, currentIndex: 350, totalWords: 1000 });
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
