/**
 * On a phone the Read Aloud player rests short of the screen. Like Settings
 * (#8643), its inner views show no back chevron there: the parent's name in the
 * header goes back. Dragged up to full height they get the chevron.
 *
 * Needs real layout and the real stylesheet, so it runs as a browser test.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { page } from 'vitest/browser';
import { eventDispatcher } from '@/utils/event';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: { isMobile: true, hasSafeAreaInset: false } }),
}));
vi.mock('@/store/deviceStore', () => ({
  useDeviceControlStore: () => ({
    acquireBackKeyInterception: vi.fn(),
    releaseBackKeyInterception: vi.fn(),
  }),
}));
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
vi.mock('@/helpers/settings', () => ({ saveViewSettings: vi.fn(), saveSysSettings: vi.fn() }));
vi.mock('@/store/readerProgressStore', () => ({
  useBookProgress: () => ({ sectionLabel: 'Chapter 1' }),
  getBookProgress: () => null,
}));
vi.mock('@tauri-apps/plugin-haptics', () => ({ impactFeedback: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null, token: null }) }));
vi.mock('@/hooks/useQuotaStats', () => ({ useQuotaStats: () => ({ userProfilePlan: 'free' }) }));

const { default: TTSPlayerSheet } = await import('@/app/reader/components/tts/TTSPlayerSheet');
await import('@/styles/globals.css');

const box = () => document.querySelector('.modal-box') as HTMLElement;
const chevron = () => document.querySelector<HTMLElement>('button[aria-label="Go Back"]')!;
const parentName = () =>
  [...document.querySelectorAll<HTMLElement>('.dialog-header button')].find(
    (button) => button.textContent === 'Read Aloud',
  )!;
const isShown = (el: HTMLElement) => el.getClientRects().length > 0;
const openSpeed = () =>
  fireEvent.click(
    [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Speed'))!,
  );

const renderPlayer = async () => {
  const onClose = vi.fn();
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
      onClose={onClose}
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
      supportsNarrationTimeSkip={false}
      buffering={false}
      onGetLyrics={vi.fn().mockResolvedValue(null)}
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
  openSpeed();
  await expect.poll(chevron).toBeTruthy();
  return onClose;
};

describe('an inner view of the Read Aloud player', () => {
  beforeEach(async () => {
    await page.viewport(390, 844);
  });
  afterEach(cleanup);

  it('goes back by its parent’s name, with no chevron, while the sheet rests short', async () => {
    const onClose = await renderPlayer();
    await expect.poll(() => box().getBoundingClientRect().top).toBeGreaterThan(200);
    expect(isShown(chevron()), 'chevron on a short sheet').toBe(false);
    expect(isShown(parentName())).toBe(true);

    fireEvent.click(parentName());
    await expect.poll(chevron).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('shows the chevron instead once the sheet is dragged to full height', async () => {
    await renderPlayer();
    await expect.poll(() => box().getBoundingClientRect().top).toBeGreaterThan(200);
    const handle = document.querySelector('.drag-handle') as HTMLElement;
    fireEvent.mouseDown(handle, { clientY: handle.getBoundingClientRect().top + 4 });
    fireEvent.mouseMove(window, { clientY: 10 });
    fireEvent.mouseUp(window, { clientY: 10 });

    await expect.poll(() => isShown(chevron())).toBe(true);
    expect(isShown(parentName())).toBe(false);
  });

  it('goes back to the player on Back, which then closes the sheet', async () => {
    const onClose = await renderPlayer();
    const pressBack = () =>
      act(async () => {
        eventDispatcher.dispatchSync('native-key-down', { keyName: 'Back' });
      });

    await pressBack();
    expect(onClose).not.toHaveBeenCalled();
    expect(chevron()).toBeNull();

    await pressBack();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps the chevron in the desktop dialog', async () => {
    await page.viewport(1200, 860);
    await renderPlayer();
    expect(isShown(chevron())).toBe(true);
    expect(isShown(parentName())).toBe(false);
  });
});
