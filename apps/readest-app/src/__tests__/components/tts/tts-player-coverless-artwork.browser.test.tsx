/**
 * A book with no cover (an imported TXT, or an EPUB without one) must keep the
 * Read Aloud player's layout. The cover slot used to render nothing, so the
 * sheet's cover view collapsed: the title moved up under the close button and
 * the sheet shrank. A placeholder now holds the cover's place, in the sheet's
 * cover view, in its lyric-view thumbnail, in the mini player and in the
 * library's now-playing bar.
 *
 * Needs real layout and the real stylesheet, so it runs as a browser test.
 */

import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

const current = vi.hoisted(() => ({
  book: { title: 'Plain Text Story', coverImageUrl: null as string | null },
}));
vi.mock('@/hooks/useResponsiveSize', () => ({
  useResponsiveSize: (size: number) => size,
  useDefaultIconSize: () => 20,
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));
vi.mock('@/components/Dialog', () => ({
  default: ({ isOpen, children }: { isOpen: boolean; children: React.ReactNode }) =>
    isOpen ? (
      // A fixed height, as the real sheet has: the lyric view fills it.
      <div data-testid='sheet' className='px-4' style={{ width: 420, height: 700 }}>
        {children}
      </div>
    ) : null,
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({
    envConfig: {},
    appService: { hasHaptics: false, isMobile: false, hasSafeAreaInset: false },
  }),
}));
vi.mock('@/store/readerStore', () => {
  const state = {
    hoveredBookKey: '',
    bottomBarTab: '',
    setHoveredBookKey: vi.fn(),
    getViewSettings: () => ({ ttsRate: 1, ttsPlayerStyle: 'full' }),
    setViewSettings: vi.fn(),
  };
  return { useReaderStore: () => state };
});
vi.mock('@/store/settingsStore', () => {
  const state = { settings: { globalViewSettings: { ttsRate: 1 } }, setSettings: vi.fn() };
  return { useSettingsStore: Object.assign(() => state, { getState: () => state }) };
});
vi.mock('@/store/bookDataStore', async () => {
  const { bookDataStoreHooks } = await import('@/__tests__/helpers/book-data-store-mock');
  return { ...bookDataStoreHooks(() => ({ getBookData: () => ({ book: current.book }) })) };
});
vi.mock('@/helpers/settings', () => ({ saveViewSettings: vi.fn(), saveSysSettings: vi.fn() }));
vi.mock('@/store/readerProgressStore', () => ({
  useBookProgress: () => ({ sectionLabel: 'Chapter 1' }),
  getBookProgress: () => null,
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null, token: null }) }));
vi.mock('@/hooks/useQuotaStats', () => ({ useQuotaStats: () => ({ userProfilePlan: 'free' }) }));
// The library's now-playing bar shows while a Read Aloud session is alive.
vi.mock('@/services/tts', () => ({
  ttsSessionManager: Object.assign(new EventTarget(), {
    getActiveSession: () => ({ bookHash: 'b', bookKey: 'b1', controller: { state: 'playing' } }),
    getSleepTimer: () => null,
  }),
}));

const { default: TTSPlayerSheet } = await import('@/app/reader/components/tts/TTSPlayerSheet');
const { default: TTSMiniPlayer } = await import('@/app/reader/components/tts/TTSMiniPlayer');
const { default: NowPlayingBar } = await import('@/app/library/components/NowPlayingBar');
await import('@/styles/globals.css');

// A 2:3 cover, the common book shape.
const canvas = document.createElement('canvas');
canvas.width = 200;
canvas.height = 300;
const COVER = canvas.toDataURL('image/png');

afterEach(cleanup);

const renderSheet = (lyrics: boolean) =>
  render(
    <TTSPlayerSheet
      bookKey='b1'
      isOpen
      clientsReady
      ttsLang='en'
      isPlaying={false}
      hasTimeline={false}
      audioTransport={false}
      timeoutOption={0}
      timeoutTimestamp={0}
      chapterRemainingSec={null}
      onClose={vi.fn()}
      onTogglePlay={vi.fn()}
      onBackward={vi.fn()}
      onForward={vi.fn()}
      loopState='off'
      onToggleLoop={vi.fn()}
      onGetLyricLoopRange={vi.fn().mockReturnValue(null)}
      onSetRate={vi.fn()}
      onGetVoices={vi.fn().mockResolvedValue([])}
      onSetVoice={vi.fn()}
      onGetVoiceId={vi.fn().mockReturnValue('')}
      voiceId=''
      onSelectTimeout={vi.fn()}
      onSeek={vi.fn().mockResolvedValue(undefined)}
      onSeekRelative={vi.fn().mockResolvedValue(undefined)}
      onSeekPreview={vi.fn()}
      onGetPlaybackInfo={vi.fn().mockReturnValue(null)}
      supportsLyrics={lyrics}
      supportsNarrationTimeSkip={false}
      buffering={false}
      onGetLyrics={vi.fn().mockResolvedValue({ sectionIndex: 0, lines: ['One line.'] })}
      onListDialogue={async () => []}
      onGetActiveIndex={vi.fn().mockReturnValue(-1)}
      onGetLyricPage={vi.fn().mockResolvedValue(null)}
      onPlayFromLyric={vi.fn().mockResolvedValue(undefined)}
      downloads={{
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
        clearDownloads: vi.fn().mockResolvedValue(undefined),
        statusOf: vi.fn().mockReturnValue('none'),
        refresh: vi.fn().mockResolvedValue(undefined),
      }}
      activeSectionIndex={null}
    />,
  );

const renderMini = () =>
  render(
    <TTSMiniPlayer
      bookKey='b1'
      isPlaying
      buffering={false}
      isEink={false}
      visible
      hasTimeline={false}
      audioTransport={false}
      timeoutTimestamp={0}
      chapterRemainingSec={null}
      gridInsets={{ top: 0, right: 0, bottom: 0, left: 0 }}
      onTogglePlay={vi.fn()}
      onBackward={vi.fn()}
      onForward={vi.fn()}
      onSeekRelative={vi.fn()}
      onStop={vi.fn()}
      onExpand={vi.fn()}
      onGetPlaybackInfo={vi.fn().mockReturnValue(null)}
    />,
  );

const renderNowPlaying = () => render(<NowPlayingBar isSelectMode={false} />);

/** The title's box, relative to the container's, once any cover image has loaded. */
const titleBox = async (cover: string | null, mount: () => ReturnType<typeof render>) => {
  current.book = { title: 'Plain Text Story', coverImageUrl: cover };
  const { container } = mount();
  if (cover) {
    await waitFor(() => {
      const img = container.querySelector('img');
      expect(img?.complete && img.naturalWidth > 0).toBe(true);
    });
  }
  // Let entrance transitions (the now-playing bar slides up) finish.
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  await Promise.all(
    document
      .getAnimations()
      .filter((a) => a instanceof CSSTransition)
      .map((a) => a.finished),
  );
  const origin = container.getBoundingClientRect();
  const title = screen.getByText('Plain Text Story').getBoundingClientRect();
  cleanup();
  return { left: title.left - origin.left, top: title.top - origin.top };
};

describe('Read Aloud player without a book cover', () => {
  for (const [label, mount] of [
    ['the sheet cover view', () => renderSheet(false)],
    ['the sheet lyric view', () => renderSheet(true)],
    ['the mini player', renderMini],
    ['the library now-playing bar', renderNowPlaying],
  ] as const) {
    it(`keeps the title where a cover puts it in ${label}`, async () => {
      const withCover = await titleBox(COVER, mount);
      const coverless = await titleBox(null, mount);

      expect(coverless.top, 'the title moved up into the cover slot').toBeCloseTo(withCover.top, 0);
      // The placeholder takes a book's shape, within a pixel of a 2:3 cover.
      expect(Math.abs(coverless.left - withCover.left)).toBeLessThanOrEqual(1);
    });
  }
});
