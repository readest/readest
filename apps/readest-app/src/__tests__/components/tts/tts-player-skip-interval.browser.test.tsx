/**
 * Enter commits the narration skip interval typed under Speed (#8083). Dialog
 * stops every keydown from bubbling past its box, so a bubbling onKeyDown on
 * the field never runs: it takes a real key press in the real Dialog to show
 * the commit works, hence a browser test.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from 'vitest/browser';

const envConfig = { getAppService: vi.fn() };
const saveSysSettings = vi.fn();

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig, appService: { hasHaptics: false } }),
}));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({
    systemUIVisible: false,
    statusBarHeight: 0,
    safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
  }),
}));
vi.mock('@/store/deviceStore', () => ({
  useDeviceControlStore: () => ({
    acquireBackKeyInterception: vi.fn(),
    releaseBackKeyInterception: vi.fn(),
  }),
}));
vi.mock('@tauri-apps/plugin-haptics', () => ({ impactFeedback: vi.fn() }));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({ getViewSettings: () => ({ ttsRate: 1 }), setViewSettings: vi.fn() }),
}));
vi.mock('@/store/settingsStore', () => {
  const state = { settings: { globalViewSettings: { ttsRate: 1 } }, setSettings: vi.fn() };
  return { useSettingsStore: Object.assign(() => state, { getState: () => state }) };
});
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: () => ({ getBookData: () => null }),
  useBookData: () => ({ book: { title: 'Alice' } }),
  useBookConfig: () => null,
}));
vi.mock('@/helpers/settings', () => ({
  saveViewSettings: vi.fn(),
  saveSysSettings: (...args: unknown[]) => saveSysSettings(...args),
}));
vi.mock('@/store/readerProgressStore', () => ({
  useBookProgress: () => ({ sectionLabel: 'Chapter 1' }),
  getBookProgress: () => null,
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null, token: null }) }));
vi.mock('@/hooks/useQuotaStats', () => ({ useQuotaStats: () => ({ userProfilePlan: 'free' }) }));

const { default: TTSPlayerSheet } = await import('@/app/reader/components/tts/TTSPlayerSheet');
await import('@/styles/globals.css');

describe('TTSPlayerSheet skip interval', () => {
  afterEach(() => {
    cleanup();
  });

  it('saves the typed interval when Enter is pressed', async () => {
    render(
      <TTSPlayerSheet
        bookKey='b1'
        isOpen
        clientsReady
        ttsLang='en'
        isPlaying={false}
        hasTimeline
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
        supportsLyrics={false}
        supportsNarrationTimeSkip
        buffering={false}
        onGetLyrics={vi.fn().mockResolvedValue(null)}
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

    await userEvent.click(screen.getByRole('button', { name: 'Speed' }));
    const input = screen.getByRole('spinbutton', { name: 'Skip Interval (Seconds)' });
    await userEvent.type(input, '5');
    await userEvent.keyboard('{Enter}');

    expect(saveSysSettings).toHaveBeenCalledWith(envConfig, 'ttsNarrationSkipSeconds', 5);
    expect(document.activeElement).not.toBe(input);
  });
});
