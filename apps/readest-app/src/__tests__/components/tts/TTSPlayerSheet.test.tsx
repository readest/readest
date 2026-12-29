import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import React from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor as waitForWithOptions,
} from '@testing-library/react';

// One key with a real translation, so a name that must stay literal can be told
// from one that is translated.
const TRANSLATIONS: Record<string, string> = { Cherry: 'Cerise' };
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, opts?: Record<string, unknown>) =>
    opts
      ? Object.entries(opts).reduce((s, [k, v]) => s.replace(`{{${k}}}`, String(v)), key)
      : (TRANSLATIONS[key] ?? key),
}));

vi.mock('@/hooks/useResponsiveSize', () => ({
  useResponsiveSize: (size: number) => size,
  useDefaultIconSize: () => 24,
}));

vi.mock('@/components/Dialog', () => ({
  default: ({
    isOpen,
    header,
    children,
    boxClassName,
  }: {
    isOpen: boolean;
    header?: React.ReactNode;
    children: React.ReactNode;
    boxClassName?: string;
  }) =>
    isOpen ? (
      <div role='dialog' className='modal-box' data-box-class={boxClassName}>
        {header}
        {children}
      </div>
    ) : null,
}));

const envConfig = {};
const files = new Map<string, string>();
const appService = {
  hasHaptics: false,
  exists: async (path: string) => files.has(path),
  readFile: async (path: string) => files.get(path),
  writeFile: async (path: string, _base: string, content: string) => files.set(path, content),
};
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig, appService }),
}));

const viewSettings: Record<string, unknown> = {};
const setViewSettings = vi.fn();
vi.mock('@/store/readerStore', () => {
  const state = {
    getViewSettings: () => viewSettings,
    setViewSettings: (...args: unknown[]) => setViewSettings(...args),
  };
  return { useReaderStore: Object.assign(() => state, { getState: () => state }) };
});

const settings = {
  globalViewSettings: { ttsRate: 1.0, ttsSentenceGap: 0.15 },
  ttsNarrationSkipSeconds: undefined as number | undefined,
};
const saveSettings = vi.fn();
const settingsState = { settings, setSettings: vi.fn(), saveSettings };
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: Object.assign(() => settingsState, { getState: () => settingsState }),
}));

const getBookData = vi.fn();
vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({ getBookData })),
}));

const saveViewSettings = vi.fn();
const saveSysSettings = vi.fn();
vi.mock('@/helpers/settings', () => ({
  saveViewSettings: (...args: unknown[]) => saveViewSettings(...args),
  saveSysSettings: (...args: unknown[]) => saveSysSettings(...args),
}));

vi.mock('@/store/readerProgressStore', () => ({
  useBookProgress: () => ({ sectionLabel: 'Chapter 5' }),
  getBookProgress: () => null,
}));

// Previews resolve when the test says the audio ended.
const preview = vi.hoisted(() => ({
  play: vi.fn(),
  suspend: vi.fn(),
  end: () => {},
}));
vi.mock('@/services/tts/voicePreview', () => ({
  canPreviewEngine: (engine?: string) => !!engine && engine !== 'media-overlay',
  primeVoicePreview: vi.fn(),
  suspendReadingForPreview: preview.suspend,
  playVoicePreview: preview.play,
  READEST_TTS_ENGINE: 'readest-tts',
  XUNFEI_TTS_ENGINE: 'xunfei-tts',
}));

// Premium gating for the offline-audio row. Defaults to a signed-in premium
// user so the existing tests (which don't render the row) are unaffected;
// the gating tests below flip these.
const { routerPush, mockAuth, mockQuota } = vi.hoisted(() => ({
  routerPush: vi.fn(),
  mockAuth: { user: { id: 'u' } as { id: string } | null },
  mockQuota: {
    userProfilePlan: 'pro' as 'free' | 'plus' | 'pro' | 'purchase' | undefined,
  },
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: routerPush }) }));
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: mockAuth.user, token: 'tok' }),
}));
vi.mock('@/hooks/useQuotaStats', () => ({
  useQuotaStats: () => ({ userProfilePlan: mockQuota.userProfilePlan }),
}));
vi.mock('@/app/reader/components/tts/TTSChaptersView', () => ({
  default: () => <div>chapters-view</div>,
}));

const ai = vi.hoisted(() => ({
  xray: undefined as
    | { name: string; type: string; aliases: string[]; gender?: 'female' | 'male' }[]
    | undefined,
  askGenders: vi.fn(
    async (_people: unknown, _signal: AbortSignal) => new Map<string, 'female' | 'male'>(),
  ),
  countMentions: vi.fn(
    async (_bookKey: string, _characters: TTSCharacter[]) => new Map<string, number>(),
  ),
}));
vi.mock('@/services/xray/genders', () => ({ askGenders: ai.askGenders }));
vi.mock('@/services/xray/xrayService', () => ({
  isXRayAvailable: () => true,
  getBookXRay: async () => (ai.xray ? { entities: await ai.xray } : null),
  countBookMentions: ai.countMentions,
}));

import TTSPlayerSheet from '@/app/reader/components/tts/TTSPlayerSheet';
import type { Speech } from '@/services/tts/roleVoices';
import { TTSUtils } from '@/services/tts/TTSUtils';
import type { TTSCharacter } from '@/services/tts/types';
import { eventDispatcher } from '@/utils/event';

const waitFor = <T,>(callback: () => T | Promise<T>) =>
  waitForWithOptions(callback, { interval: 1 });

const voiceGroups = [
  {
    id: 'edge',
    name: 'Edge TTS',
    engine: 'edge-tts',
    voices: [
      { id: 'ava', name: 'Ava', lang: 'en-US', disabled: false, gender: 'female' as const },
      { id: 'guy', name: 'Guy', lang: 'en-US', disabled: false, gender: 'male' as const },
    ],
  },
];

const makeProps = (overrides: Record<string, unknown> = {}) => ({
  bookKey: 'b1',
  isOpen: true,
  ttsLang: 'en',
  isPlaying: true,
  hasTimeline: true,
  audioTransport: false,
  timeoutOption: 0,
  timeoutTimestamp: 0,
  chapterRemainingSec: null as number | null,
  onClose: vi.fn(),
  onTogglePlay: vi.fn(),
  onBackward: vi.fn(),
  onForward: vi.fn(),
  loopState: 'off' as 'off' | 'a' | 'ab',
  onToggleLoop: vi.fn(),
  onGetLyricLoopRange: vi.fn().mockReturnValue(null),
  onSetRate: vi.fn(),
  clientsReady: true,
  onGetVoices: vi.fn().mockResolvedValue(voiceGroups),
  onSetVoice: vi.fn(),
  onGetVoiceId: vi.fn().mockReturnValue('ava'),
  voiceId: 'ava',
  onSelectTimeout: vi.fn(),
  onSeek: vi.fn().mockResolvedValue(undefined),
  onSeekPreview: vi.fn(),
  onSeekRelative: vi.fn().mockResolvedValue(undefined),
  onGetPlaybackInfo: vi
    .fn()
    .mockReturnValue({ position: 10, duration: 100, measuredFraction: 0.4 }),
  // Lyric view off by default here: these tests cover the cover player, and
  // the lyric layout has its own suite.
  supportsLyrics: false,
  supportsNarrationTimeSkip: false,
  buffering: false,
  onGetLyrics: vi.fn().mockResolvedValue(null),
  onGetActiveIndex: vi.fn().mockReturnValue(-1),
  onGetLyricPage: vi.fn().mockResolvedValue(null),
  onPlayFromLyric: vi.fn().mockResolvedValue(undefined),
  downloads: {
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
  },
  activeSectionIndex: null as number | null,
  ...overrides,
});

describe('TTSPlayerSheet', () => {
  beforeEach(() => {
    settings.ttsNarrationSkipSeconds = undefined;
    saveSysSettings.mockImplementation((_env, _key, value) => {
      settings.ttsNarrationSkipSeconds = value;
    });
    viewSettings['ttsRate'] = 1.0;
    viewSettings['ttsSentenceGap'] = 0.15;
    viewSettings['isEink'] = false;
    // Shared fixture object: clear what individual tests write, or a value set
    // by one test leaks into the next.
    delete viewSettings['ttsVoice'];
    delete viewSettings['ttsUseNarration'];
    delete viewSettings['ttsPauseAfterSentence'];
    delete viewSettings['ttsRoles'];
    delete viewSettings['ttsHideTextAhead'];
    ai.xray = undefined;
    getBookData.mockReturnValue({
      book: { title: 'Alice in Wonderland', coverImageUrl: null },
    });
    // Default: signed-in premium user (the row-less tests never hit the gate).
    mockAuth.user = { id: 'u' };
    mockQuota.userProfilePlan = 'pro';
    preview.suspend.mockResolvedValue(false);
    preview.play.mockImplementation(
      (_req, signal: AbortSignal, { onStart }: { onStart: () => void }) =>
        new Promise<void>((resolve) => {
          onStart();
          preview.end = resolve;
          signal.addEventListener('abort', () => resolve());
        }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    localStorage.removeItem('ttsFavoriteVoices');
  });

  test('the highlight button highlights without toggling playback', () => {
    const onHighlight = vi.fn();
    const props = makeProps({ onHighlight });
    render(<TTSPlayerSheet {...props} />);

    fireEvent.click(screen.getByRole('button', { name: 'Highlight' }));

    expect(onHighlight).toHaveBeenCalledOnce();
    expect(props.onTogglePlay).not.toHaveBeenCalled();
  });

  test.each([true, false])('hides the text ahead with a switch, now %s', (on) => {
    viewSettings['ttsHideTextAhead'] = on;
    const props = makeProps({ onHighlight: vi.fn() });
    render(<TTSPlayerSheet {...props} />);

    const toggle = screen.getByRole<HTMLInputElement>('checkbox', {
      name: 'Hide Text Ahead of Highlight',
    });
    expect(toggle.checked).toBe(on);
    fireEvent.click(toggle);

    expect(saveViewSettings).toHaveBeenCalledExactlyOnceWith(
      envConfig,
      'b1',
      'ttsHideTextAhead',
      !on,
      false,
      false,
    );
  });

  test('has no switch to hide the text ahead where nothing is highlighted', () => {
    render(<TTSPlayerSheet {...makeProps()} />);

    expect(screen.queryByRole('checkbox', { name: 'Hide Text Ahead of Highlight' })).toBeNull();
  });

  test('opened while the clients initialize, it loads the voices once they are ready', async () => {
    const props = makeProps({
      clientsReady: false,
      onGetVoices: vi.fn().mockResolvedValue([]),
      onGetVoiceId: vi.fn().mockReturnValue(''),
    });
    const { rerender } = render(<TTSPlayerSheet {...props} />);
    // Transport waits for the clients: a pause now would be undone by startup.
    expect((screen.getByLabelText('Previous Paragraph') as HTMLButtonElement).disabled).toBe(true);
    props.onGetVoices.mockResolvedValue(voiceGroups);
    props.onGetVoiceId.mockReturnValue('ava');
    rerender(<TTSPlayerSheet {...props} clientsReady voiceId='ava' />);
    expect(await waitFor(() => screen.getByText('Ava'))).toBeTruthy();
    expect(props.onGetVoices).toHaveBeenCalledTimes(2);
    expect((screen.getByLabelText('Previous Paragraph') as HTMLButtonElement).disabled).toBe(false);
  });

  // #8206: a bilingual book reads each paragraph in its own language's voice.
  test('chooses the voice another language of the book is read with', async () => {
    localStorage.removeItem('ttsPreferredVoices');
    getBookData.mockReturnValue({
      book: { title: 'Alice', format: 'EPUB', metadata: { language: ['en', 'fr'] } },
    });
    const frenchVoice = { id: 'fr-voice', name: 'French Voice', lang: 'fr-FR', disabled: false };
    let showFrench = () => {};
    const french = new Promise<void>((resolve) => (showFrench = resolve));
    const props = makeProps({
      onGetVoices: vi.fn(async (lang: string) =>
        lang === 'fr'
          ? french.then(() => [{ ...voiceGroups[0], voices: [frenchVoice] }])
          : voiceGroups,
      ),
    });
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    const language = (await screen.findByLabelText('Language')) as HTMLSelectElement;
    expect(Array.from(language.options, (option) => option.value)).toEqual(['en', 'fr']);
    await screen.findByText('Ava');
    fireEvent.change(language, { target: { value: 'fr' } });
    // English voices can't be picked as French ones while French loads.
    expect(screen.queryByText('Ava')).toBeNull();
    showFrench();
    fireEvent.click(await screen.findByText('French Voice'));
    // the reading engine's voices, kept as French's default; the sentence
    // being read keeps its voice
    expect(props.onGetVoices).toHaveBeenLastCalledWith('fr', true);
    expect(TTSUtils.getPreferredVoice('edge-tts', 'fr')).toBe('fr-voice');
    expect(props.onSetVoice).not.toHaveBeenCalled();
    expect(viewSettings['ttsVoice']).toBeUndefined();
  });

  // #7787: the engine resolves its voice on the first utterance, after the
  // clients report ready.
  test('shows the voice the engine resolves while the sheet is open', async () => {
    const props = makeProps({ onGetVoiceId: vi.fn().mockReturnValue(''), voiceId: '' });
    const { rerender } = render(<TTSPlayerSheet {...props} />);
    await waitFor(() => expect(props.onGetVoices).toHaveBeenCalled());
    expect(screen.queryByText('Ava')).toBeNull();
    rerender(<TTSPlayerSheet {...props} voiceId='ava' />);
    expect(await waitFor(() => screen.getByText('Ava'))).toBeTruthy();
  });

  test('keeps the voice it shows when the engine reports another', async () => {
    const props = makeProps();
    const { rerender } = render(<TTSPlayerSheet {...props} />);
    expect(await waitFor(() => screen.getByText('Ava'))).toBeTruthy();
    rerender(<TTSPlayerSheet {...props} voiceId='guy' />);
    expect(screen.getByText('Ava')).toBeTruthy();
    expect(screen.queryByText('Guy')).toBeNull();
  });

  test('a voice list that arrives after a newer one is discarded', async () => {
    let answerEarly: (groups: typeof voiceGroups) => void = () => {};
    const props = makeProps({
      clientsReady: false,
      onGetVoices: vi
        .fn()
        .mockImplementationOnce(() => new Promise((r) => (answerEarly = r)))
        .mockResolvedValue(voiceGroups),
    });
    const { rerender } = render(<TTSPlayerSheet {...props} />);
    rerender(<TTSPlayerSheet {...props} clientsReady />);
    expect(await waitFor(() => screen.getByText('Ava'))).toBeTruthy();
    // The request made before the clients were ready answers last, empty.
    await act(async () => answerEarly([]));
    expect(screen.getByText('Ava')).toBeTruthy();
  });

  test('shows title, chapter, scrubber, and transport on the main view', async () => {
    render(<TTSPlayerSheet {...makeProps()} />);
    expect(screen.getByText('Alice in Wonderland')).toBeTruthy();
    expect(screen.getByText('Chapter 5')).toBeTruthy();
    expect(screen.getByRole('slider')).toBeTruthy();
    expect(screen.getByLabelText('Previous Paragraph')).toBeTruthy();
    expect(screen.getByLabelText('Next Paragraph')).toBeTruthy();
    // Compact one-row controls: speed / voice / sleep timer buttons.
    expect(screen.getByLabelText('Speed')).toBeTruthy();
    expect(screen.getByLabelText('Sleep Timer')).toBeTruthy();
    expect(await waitFor(() => screen.getByText('Ava'))).toBeTruthy(); // voice button caption
    // The main view carries no header label (vertical space).
    expect(screen.queryByText('Read Aloud')).toBeNull();
  });

  test('a corner grip resizes the player on desktop and the size is kept', () => {
    localStorage.removeItem('ttsPlayerSize');
    render(<TTSPlayerSheet {...makeProps()} />);
    const box = screen.getByRole('dialog');
    box.getBoundingClientRect = () => ({ width: 420, height: 500 }) as DOMRect;
    const grip = box.querySelector<HTMLElement>('[data-tts-player-resize]')!;
    expect(grip).toBeTruthy();

    // The box is centered, so it grows on both sides: twice the pointer's
    // travel keeps the corner under the pointer.
    fireEvent.pointerDown(grip, { clientX: 500, clientY: 500, pointerId: 1, button: 0 });
    fireEvent.pointerMove(grip, { clientX: 550, clientY: 560, pointerId: 1 });
    fireEvent.pointerUp(grip, { clientX: 550, clientY: 560, pointerId: 1 });
    expect(box.style.getPropertyValue('--tts-player-w')).toBe('520px');
    expect(box.style.getPropertyValue('--tts-player-h')).toBe('620px');
    expect(box.dataset['boxClass']).toContain('sm:w-[var(--tts-player-w,420px)]!');

    // Dragged past the window's edges it fills the window: full screen.
    fireEvent.pointerDown(grip, { clientX: 500, clientY: 500, pointerId: 1, button: 0 });
    fireEvent.pointerMove(grip, { clientX: 5000, clientY: 5000, pointerId: 1 });
    fireEvent.pointerUp(grip, { clientX: 5000, clientY: 5000, pointerId: 1 });
    expect(box.style.getPropertyValue('--tts-player-w')).toBe(`${window.innerWidth}px`);
    expect(box.style.getPropertyValue('--tts-player-h')).toBe(`${window.innerHeight}px`);
    expect(box.dataset['boxClass']).not.toContain('sm:max-h-[85%]!');
    // Dialog caps a desktop box at 600px wide; the player must outgrow that.
    expect(box.dataset['boxClass']).toContain('sm:max-w-full!');

    cleanup();
    render(<TTSPlayerSheet {...makeProps()} />);
    expect(screen.getByRole('dialog').style.getPropertyValue('--tts-player-w')).toBe(
      `${window.innerWidth}px`,
    );
  });

  test('play/pause is the theme-neutral contrast button, not the accent CTA', () => {
    render(<TTSPlayerSheet {...makeProps()} />);
    const toggle = screen.getByRole('button', { name: /^(Play|Pause)$/ });
    expect(toggle.className).toContain('btn-contrast');
    expect(toggle.className).not.toContain('btn-primary');
  });

  test('resolves the chapter label from the ranged TTS section metadata', () => {
    const props = makeProps();
    render(
      <TTSPlayerSheet
        {...props}
        activeSectionIndex={3}
        downloads={{
          ...props.downloads,
          chapters: [
            { key: 'one', label: 'Chapter One', depth: 0, startSection: 0, endSection: 2 },
            { key: 'two', label: 'Chapter Two', depth: 0, startSection: 2, endSection: 5 },
          ],
        }}
      />,
    );

    expect(screen.getByText('Chapter Two')).toBeTruthy();
    expect(screen.queryByText('Chapter 5')).toBeNull();
  });

  test('falls back to an accurate section label when chapter metadata is missing', () => {
    const props = makeProps();
    render(
      <TTSPlayerSheet
        {...props}
        activeSectionIndex={4}
        downloads={{ ...props.downloads, chapters: [] }}
      />,
    );

    expect(screen.getByText('Section 5')).toBeTruthy();
    expect(screen.queryByText('Chapter 5')).toBeNull();
  });

  test('ignores malformed chapter ranges and blank labels', () => {
    const props = makeProps();
    render(
      <TTSPlayerSheet
        {...props}
        activeSectionIndex={3}
        downloads={{
          ...props.downloads,
          chapters: [
            { key: 'negative', label: 'Wrong Negative', depth: 0, startSection: -1, endSection: 5 },
            {
              key: 'fractional',
              label: 'Wrong Fractional',
              depth: 0,
              startSection: 2.5,
              endSection: 5,
            },
            { key: 'blank', label: '   ', depth: 0, startSection: 2, endSection: 5 },
          ],
        }}
      />,
    );

    expect(screen.getByText('Section 4')).toBeTruthy();
    expect(screen.queryByText('Wrong Negative')).toBeNull();
    expect(screen.queryByText('Wrong Fractional')).toBeNull();
  });

  test('degrades without a timeline: no scrubber, estimate text instead', () => {
    render(
      <TTSPlayerSheet
        {...makeProps({
          hasTimeline: false,
          chapterRemainingSec: 300,
          onGetPlaybackInfo: vi.fn().mockReturnValue(null),
        })}
      />,
    );
    expect(screen.queryByRole('slider')).toBeNull();
    expect(screen.getByText(/5:00 left in chapter/)).toBeTruthy();
  });

  test('transport buttons pass paragraph/sentence semantics', () => {
    const props = makeProps();
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Previous Paragraph'));
    expect(props.onBackward).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByLabelText('Previous Sentence'));
    expect(props.onBackward).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByLabelText('Next Sentence'));
    expect(props.onForward).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByLabelText('Next Paragraph'));
    expect(props.onForward).toHaveBeenCalledWith(false);
  });

  test('recorded narration can set a custom one-second interval or restore paragraph skips', () => {
    const props = makeProps({ supportsNarrationTimeSkip: true });
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Speed' }));
    const input = screen.getByRole('spinbutton', { name: 'Skip Interval (Seconds)' });

    fireEvent.change(input, { target: { value: '1' } });
    fireEvent.blur(input);
    expect(saveSysSettings).toHaveBeenLastCalledWith(envConfig, 'ttsNarrationSkipSeconds', 1);
    fireEvent.change(input, { target: { value: '0.5' } });
    fireEvent.blur(input);
    expect(saveSysSettings).toHaveBeenCalledTimes(1);
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.blur(input);
    expect(saveSysSettings).toHaveBeenLastCalledWith(
      envConfig,
      'ttsNarrationSkipSeconds',
      undefined,
    );
  });

  test('a custom recorded narration interval replaces only the paragraph steps', () => {
    const props = makeProps({ supportsNarrationTimeSkip: true, skipInterval: 3 });
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Back 3 Seconds' }));
    fireEvent.click(screen.getByRole('button', { name: 'Forward 3 Seconds' }));
    expect(props.onSeekRelative.mock.calls).toEqual([[-3], [3]]);

    fireEvent.click(screen.getByRole('button', { name: 'Previous Sentence' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next Sentence' }));
    expect(props.onBackward).toHaveBeenCalledExactlyOnceWith(true);
    expect(props.onForward).toHaveBeenCalledExactlyOnceWith(true);
  });

  test('toggles sentence-by-sentence as a non-style view setting', () => {
    render(<TTSPlayerSheet {...makeProps()} />);
    const toggle = screen.getByLabelText('Pause After Each Sentence');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(toggle);
    expect(saveViewSettings).toHaveBeenCalledWith(
      envConfig,
      'b1',
      'ttsPauseAfterSentence',
      true,
      false,
      false,
    );
  });

  test('the A-B button names its next step and toggles the loop', () => {
    const props = makeProps();
    const { rerender } = render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Set Repeat Start (A)'));
    expect(props.onToggleLoop).toHaveBeenCalledTimes(1);
    rerender(<TTSPlayerSheet {...props} loopState='a' />);
    expect(screen.getByLabelText('Set Repeat End (B)')).toBeTruthy();
    rerender(<TTSPlayerSheet {...props} loopState='ab' />);
    expect(screen.getByLabelText('Clear A-B Repeat')).toBeTruthy();
  });

  test('a paired audiobook has no sentence modes', () => {
    render(<TTSPlayerSheet {...makeProps({ audioTransport: true })} />);
    expect(screen.queryByLabelText('Pause After Each Sentence')).toBeNull();
    expect(screen.queryByLabelText('Set Repeat Start (A)')).toBeNull();
  });

  test('a paired audiobook gets seek and chapter transport with the same step semantics', () => {
    const props = makeProps({ audioTransport: true });
    render(<TTSPlayerSheet {...props} />);
    for (const label of [
      'Previous Paragraph',
      'Previous Sentence',
      'Next Sentence',
      'Next Paragraph',
    ]) {
      expect(screen.queryByLabelText(label)).toBeNull();
    }
    fireEvent.click(screen.getByLabelText('Previous Chapter'));
    expect(props.onBackward).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByLabelText('Back 15 Seconds'));
    expect(props.onBackward).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByLabelText('Forward 30 Seconds'));
    expect(props.onForward).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByLabelText('Next Chapter'));
    expect(props.onForward).toHaveBeenCalledWith(false);
  });

  test('a PDF moves by page with its large step', () => {
    const props = makeProps({ stepsByPage: true });
    render(<TTSPlayerSheet {...props} />);
    expect(screen.queryByLabelText('Next Paragraph')).toBeNull();
    fireEvent.click(screen.getByLabelText('Previous Page'));
    expect(props.onBackward).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByLabelText('Next Page'));
    expect(props.onForward).toHaveBeenCalledWith(false);
  });

  test('main view offers a close button since desktop has no drag handle', () => {
    const props = makeProps();
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Close'));
    expect(props.onClose).toHaveBeenCalled();
  });

  test('main view keeps the cover clear of the sheet top edge on desktop', () => {
    // The sheet content is pulled up (mt-[-4px]) to tuck under the mobile
    // drag handle; on sm+ the handle is hidden and the main view needs its
    // own top padding or the cover clips into the rounded top edge.
    getBookData.mockReturnValue({
      book: { title: 'Alice in Wonderland', coverImageUrl: 'blob:cover' },
    });
    const { container } = render(<TTSPlayerSheet {...makeProps()} />);
    const cover = container.querySelector('img');
    expect(cover).toBeTruthy();
    // The cover sits inside the artwork/title block, which the main view owns.
    expect(cover?.parentElement?.parentElement?.className).toContain('sm:pt-4');
  });

  test('rings the transport button while the engine has no audio out yet', () => {
    const { container, rerender } = render(<TTSPlayerSheet {...makeProps()} />);
    const button = screen.getByLabelText('Pause');
    expect(button.getAttribute('aria-busy')).toBe('false');
    expect(container.querySelector('svg circle')).toBeNull();

    rerender(<TTSPlayerSheet {...makeProps({ buffering: true })} />);
    const busy = screen.getByLabelText('Pause');
    expect(busy.getAttribute('aria-busy')).toBe('true');
    // The glyph stays: a reader must still be able to pause mid-fetch.
    expect(busy.querySelector('svg circle')).toBeTruthy();
  });

  test('an aligned engine swaps the cover billing for the lyric sheet', async () => {
    getBookData.mockReturnValue({
      book: { title: 'Alice in Wonderland', coverImageUrl: 'blob:cover' },
    });
    const { container } = render(
      <TTSPlayerSheet
        {...makeProps({
          supportsLyrics: true,
          onGetLyrics: vi
            .fn()
            .mockResolvedValue({ sectionIndex: 0, lines: ['Down the rabbit hole.'] }),
        })}
      />,
    );
    await waitFor(() => expect(screen.getByText('Down the rabbit hole.')).toBeTruthy());
    // The artwork steps aside into a thumbnail so the transcript gets the room.
    expect(container.querySelector('img')?.className).toContain('h-12');
  });

  test('A−/A+ step the lyric font size and the choice is kept', async () => {
    localStorage.removeItem('ttsLyricsFontSize');
    const props = makeProps({
      supportsLyrics: true,
      onGetLyrics: vi.fn().mockResolvedValue({ sectionIndex: 0, lines: ['Down the rabbit hole.'] }),
    });
    render(<TTSPlayerSheet {...props} />);
    const line = await waitFor(() => screen.getByText('Down the rabbit hole.'));
    const sheet = () => line.closest<HTMLElement>('[data-lyric-sheet]')!;
    expect(sheet().style.fontSize).toBe('14px');
    // Clear of the desktop close button in the top-end corner.
    expect(
      screen.getByRole('button', { name: 'Increase font size' }).parentElement!.className,
    ).toContain('sm:me-8');
    // Bottom-aligned with the cover thumbnail.
    expect(
      screen.getByRole('button', { name: 'Increase font size' }).parentElement!.className,
    ).toContain('self-end');
    // Plain icons, no round background, so the glyphs sit on the cover's bottom edge.
    expect(screen.getByRole('button', { name: 'Increase font size' }).className).not.toContain(
      'btn-circle',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Increase font size' }));
    expect(sheet().style.fontSize).toBe('16px');
    fireEvent.click(screen.getByRole('button', { name: 'Decrease font size' }));
    fireEvent.click(screen.getByRole('button', { name: 'Decrease font size' }));
    expect(sheet().style.fontSize).toBe('12px');
    // The smallest step disables A− rather than going on shrinking.
    expect(
      (screen.getByRole('button', { name: 'Decrease font size' }) as HTMLButtonElement).disabled,
    ).toBe(true);

    cleanup();
    render(<TTSPlayerSheet {...props} />);
    const again = await waitFor(() => screen.getByText('Down the rabbit hole.'));
    expect(again.closest<HTMLElement>('[data-lyric-sheet]')!.style.fontSize).toBe('12px');
  });

  test('blocked storage leaves the lyric size and player size working in memory', async () => {
    const blocked = () => {
      throw new DOMException('blocked', 'SecurityError');
    };
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked);
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
    try {
      render(
        <TTSPlayerSheet
          {...makeProps({
            supportsLyrics: true,
            onGetLyrics: vi
              .fn()
              .mockResolvedValue({ sectionIndex: 0, lines: ['Down the rabbit hole.'] }),
          })}
        />,
      );
      const line = await waitFor(() => screen.getByText('Down the rabbit hole.'));
      const sheet = line.closest<HTMLElement>('[data-lyric-sheet]')!;
      expect(sheet.style.fontSize).toBe('14px');
      fireEvent.click(screen.getByRole('button', { name: 'Increase font size' }));
      expect(sheet.style.fontSize).toBe('16px');

      const box = screen.getByRole('dialog');
      box.getBoundingClientRect = () => ({ width: 420, height: 500 }) as DOMRect;
      const grip = box.querySelector<HTMLElement>('[data-tts-player-resize]')!;
      fireEvent.pointerDown(grip, { clientX: 500, clientY: 500, pointerId: 1, button: 0 });
      fireEvent.pointerMove(grip, { clientX: 550, clientY: 560, pointerId: 1 });
      fireEvent.pointerUp(grip, { clientX: 550, clientY: 560, pointerId: 1 });
      expect(box.style.getPropertyValue('--tts-player-w')).toBe('520px');
    } finally {
      getItem.mockRestore();
      setItem.mockRestore();
    }
  });

  test('a section with nothing to transcribe keeps the cover player', async () => {
    getBookData.mockReturnValue({
      book: { title: 'Alice in Wonderland', coverImageUrl: 'blob:cover' },
    });
    const onGetLyrics = vi.fn().mockResolvedValue(null);
    const { container } = render(
      <TTSPlayerSheet {...makeProps({ supportsLyrics: true, onGetLyrics })} />,
    );
    await waitFor(() => expect(onGetLyrics).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelector('img')?.className).toContain('h-32'));
  });

  test('an engine without sentence alignment never asks for a transcript', async () => {
    const onGetLyrics = vi.fn().mockResolvedValue({ sectionIndex: 0, lines: ['nope'] });
    render(<TTSPlayerSheet {...makeProps({ supportsLyrics: false, onGetLyrics })} />);
    await waitFor(() => expect(screen.getByText('Alice in Wonderland')).toBeTruthy());
    expect(onGetLyrics).not.toHaveBeenCalled();
  });

  test('the speed caption pads and truncates like its sibling captions', () => {
    // 'Geschwindigkeit' (de) overflows the compact button edge-to-edge
    // without the max-w-full/truncate/px-1 combo the other captions use.
    render(<TTSPlayerSheet {...makeProps()} />);
    const caption = screen.getByText('Speed');
    expect(caption.className).toContain('max-w-full');
    expect(caption.className).toContain('truncate');
    expect(caption.className).toContain('px-1');
  });

  test('speed button drills into the ruler and releasing a drag persists the rate', () => {
    const props = makeProps();
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Speed'));
    const slider = screen.getByRole('slider', { name: 'Speed' });
    fireEvent.change(slider, { target: { value: '1.5' } });
    expect(props.onSetRate).not.toHaveBeenCalled();
    fireEvent.pointerUp(slider);
    expect(props.onSetRate).toHaveBeenCalledWith(1.5);
    expect(viewSettings['ttsRate']).toBe(1.5);
    expect(settings.globalViewSettings.ttsRate).toBe(1.5);
    expect(saveSettings).toHaveBeenCalled();
  });

  test('voice button drills into the voice list and selects a voice', async () => {
    const props = makeProps();
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    fireEvent.click(await waitFor(() => screen.getByText('Guy')));
    expect(props.onSetVoice).toHaveBeenCalledWith('guy', 'en-US', false);
    expect(viewSettings['ttsVoice']).toBe('guy');
  });

  test('voice view shows the engine picker and the voice filter', async () => {
    render(<TTSPlayerSheet {...makeProps()} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    expect(screen.getByLabelText('Voice Engine')).toBeTruthy();
    // Groups load async; 'All' plus one engine once they arrive.
    await waitFor(() => screen.getByText('Guy'));
    const select = screen
      .getByLabelText('Voice Engine')
      .parentElement?.parentElement?.querySelector('select');
    expect(select?.querySelectorAll('option').length).toBe(2);
    expect(screen.getByLabelText('Filter voices')).toBeTruthy();
  });

  test('the voice filter narrows the list by name', async () => {
    render(<TTSPlayerSheet {...makeProps()} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    fireEvent.change(await waitFor(() => screen.getByLabelText('Filter voices')), {
      target: { value: 'Guy' },
    });
    expect(screen.getByText('Guy')).toBeTruthy();
    expect(screen.queryByText('Ava')).toBeNull();
  });

  test('picking an engine narrows the voice list to that group', async () => {
    const twoEngines = [
      ...voiceGroups,
      {
        id: 'xunfei',
        name: 'Xunfei Speech',
        engine: 'xunfei-tts',
        voices: [{ id: 'aseng', name: 'Aseng', lang: 'zh-CN', disabled: false }],
      },
    ];
    render(
      <TTSPlayerSheet {...makeProps({ onGetVoices: vi.fn().mockResolvedValue(twoEngines) })} />,
    );
    fireEvent.click(screen.getByLabelText('Voice'));
    await waitFor(() => screen.getByText('Aseng'));
    const engineSelect = screen
      .getByLabelText('Voice Engine')
      .parentElement?.parentElement?.querySelector('select');
    fireEvent.change(engineSelect!, { target: { value: 'edge-tts/edge' } });
    expect(screen.getByText('Guy')).toBeTruthy();
    expect(screen.queryByText('Aseng')).toBeNull();
  });

  test('with one engine picked, its starred voices are listed under Favorites first', async () => {
    TTSUtils.toggleFavoriteVoice('edge-tts', 'guy');
    const twoEngines = [
      ...voiceGroups,
      {
        id: 'xunfei',
        name: 'Xunfei Speech',
        engine: 'xunfei-tts',
        voices: [{ id: 'aseng', name: 'Aseng', lang: 'zh-CN', disabled: false }],
      },
    ];
    render(
      <TTSPlayerSheet {...makeProps({ onGetVoices: vi.fn().mockResolvedValue(twoEngines) })} />,
    );
    fireEvent.click(screen.getByLabelText('Voice'));
    await waitFor(() => screen.getByText('Aseng'));
    const engineSelect = screen
      .getByLabelText('Voice Engine')
      .parentElement?.parentElement?.querySelector('select');

    fireEvent.change(engineSelect!, { target: { value: 'edge-tts/edge' } });
    expect(screen.getByText('Favorites')).toBeTruthy();
    expect(screen.getAllByText('Guy')).toHaveLength(2);

    fireEvent.change(engineSelect!, { target: { value: 'xunfei-tts/xunfei' } });
    expect(screen.queryByText('Favorites')).toBeNull();
  });

  test('the voice view opens on every engine, like the voice library', async () => {
    const twoEngines = [
      ...voiceGroups,
      {
        id: 'xunfei',
        name: 'Xunfei Speech',
        engine: 'xunfei-tts',
        voices: [{ id: 'aseng', name: 'Aseng', lang: 'zh-CN', disabled: false }],
      },
    ];
    render(
      <TTSPlayerSheet {...makeProps({ onGetVoices: vi.fn().mockResolvedValue(twoEngines) })} />,
    );
    const engineSelect = () =>
      screen
        .getByLabelText('Voice Engine')
        .parentElement?.parentElement?.querySelector('select') as HTMLSelectElement;
    fireEvent.click(screen.getByLabelText('Voice'));
    await waitFor(() => screen.getByText('Aseng'));
    fireEvent.change(engineSelect(), { target: { value: 'xunfei-tts/xunfei' } });
    fireEvent.change(screen.getByLabelText('Filter voices'), { target: { value: 'Ase' } });
    expect(screen.queryByText('Guy')).toBeNull();

    fireEvent.click(screen.getByLabelText('Go Back'));
    fireEvent.click(screen.getByLabelText('Voice'));
    expect(engineSelect().value).toBe('');
    expect((screen.getByLabelText('Filter voices') as HTMLInputElement).value).toBe('');
    expect(screen.getByText('Guy')).toBeTruthy();
    expect(screen.getByText('Aseng')).toBeTruthy();
  });

  test('escape in the filter field does not dismiss the player sheet', async () => {
    const props = makeProps();
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    await waitFor(() => screen.getByText('Ava'));
    fireEvent.keyDown(screen.getByLabelText('Filter voices'), { key: 'Escape' });
    expect(props.onClose).not.toHaveBeenCalled();
  });

  test('the gender tab survives an engine switch and genderless groups stay visible', async () => {
    const engines = [
      voiceGroups[0],
      {
        id: 'custom',
        name: 'My Service',
        engine: 'custom-tts',
        voices: [{ id: 'aseng', name: 'Aseng', lang: 'zh-CN', disabled: false }],
      },
      {
        id: 'maleonly',
        name: 'Male Only',
        engine: 'male-tts',
        voices: [
          { id: 'male1', name: 'MaleOne', lang: 'en-US', disabled: false, gender: 'male' as const },
        ],
      },
    ];
    const props = makeProps({ onGetVoices: vi.fn().mockResolvedValue(engines) });
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    await waitFor(() => screen.getByText('Guy'));
    fireEvent.click(screen.getByRole('radio', { name: 'Female' }));
    expect(screen.getByText('Ava')).toBeTruthy();
    expect(screen.queryByText('Guy')).toBeNull();

    const engineSelect = screen
      .getByLabelText('Voice Engine')
      .parentElement?.parentElement?.querySelector('select');
    // The genderless engine has no gender metadata; its voices must still
    // list although the retained tab is Female and the tabs are hidden.
    fireEvent.change(engineSelect!, { target: { value: 'custom-tts/custom' } });
    await waitFor(() => screen.getByText('Aseng'));
    // An engine with only male voices must not hide behind the retained
    // Female tab either: its voices stay listed, with "All" shown selected.
    fireEvent.change(engineSelect!, { target: { value: 'male-tts/maleonly' } });
    await waitFor(() => screen.getByText('MaleOne'));
    expect(screen.getByRole('radio', { name: 'All' }).getAttribute('aria-checked')).toBe('true');
    // Back to the gendered engine: the retained Female tab narrows it again.
    fireEvent.change(engineSelect!, { target: { value: 'edge-tts/edge' } });
    expect(screen.getByText('Ava')).toBeTruthy();
    expect(screen.queryByText('Guy')).toBeNull();
  });

  test('timer button drills into the timer list and selects a timeout', async () => {
    const props = makeProps();
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Sleep Timer'));
    // The translation mock interpolates, so options render as real labels.
    fireEvent.click(screen.getByText('30 minutes'));
    expect(props.onSelectTimeout).toHaveBeenCalledWith('b1', 1800);
  });

  const makeDownloads = (over: Record<string, unknown> = {}) => ({
    supported: true,
    chapters: [{ key: 'c1', label: 'One', depth: 0, startSection: 0, endSection: 1 }],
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
    statusOf: vi.fn().mockReturnValue('complete'),
    refresh: vi.fn().mockResolvedValue(undefined),
    ...over,
  });

  test('offline audio row: a premium user has no badge and opens the chapters view', () => {
    mockQuota.userProfilePlan = 'pro';
    const props = makeProps({ downloads: makeDownloads() });
    render(<TTSPlayerSheet {...props} />);
    const row = screen.getByLabelText('Offline Audio');
    expect(screen.queryByText('Premium')).toBeNull();
    expect(screen.getByText('1 of 1 downloaded')).toBeTruthy();
    fireEvent.click(row);
    expect(screen.getByText('chapters-view')).toBeTruthy();
    expect(routerPush).not.toHaveBeenCalled();
  });

  test('offline audio row: a free user sees a Premium badge and is routed to upgrade', () => {
    mockQuota.userProfilePlan = 'free';
    const props = makeProps({ downloads: makeDownloads() });
    render(<TTSPlayerSheet {...props} />);
    expect(screen.getByText('Premium')).toBeTruthy();
    expect(screen.getByText('Download chapters for offline playback')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Offline Audio'));
    expect(routerPush).toHaveBeenCalledWith(expect.stringMatching(/^\/user\?redirect=/));
    expect(props.onClose).toHaveBeenCalled();
    // The premium chapters view must not open for a free user.
    expect(screen.queryByText('chapters-view')).toBeNull();
  });

  test('offline audio row: a signed-out user is routed to sign-in', () => {
    mockAuth.user = null;
    mockQuota.userProfilePlan = undefined;
    const props = makeProps({ downloads: makeDownloads() });
    render(<TTSPlayerSheet {...props} />);
    expect(screen.getByText('Premium')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Offline Audio'));
    expect(routerPush).toHaveBeenCalledWith(expect.stringContaining('/auth?redirect='));
    expect(screen.queryByText('chapters-view')).toBeNull();
  });

  // Books with recorded narration (EPUB 3 Media Overlays) surface the narrator
  // as a voice; there is nothing to pre-download while it is selected.
  const narrationGroups = [
    {
      id: 'media-overlay',
      name: 'Narration',
      voices: [{ id: 'media-overlay', name: 'Jane Reader', lang: 'en' }],
    },
    ...voiceGroups,
  ];

  test('offline audio row is hidden while the book own narration is playing', async () => {
    const props = makeProps({
      downloads: makeDownloads(),
      onGetVoices: vi.fn().mockResolvedValue(narrationGroups),
      onGetVoiceId: vi.fn().mockReturnValue('media-overlay'),
    });
    render(<TTSPlayerSheet {...props} />);
    expect(await waitFor(() => screen.getByText('Jane Reader'))).toBeTruthy();
    expect(screen.queryByLabelText('Offline Audio')).toBeNull();
  });

  test('choosing the narrator records the per-book narration preference', async () => {
    const props = makeProps({ onGetVoices: vi.fn().mockResolvedValue(narrationGroups) });
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    fireEvent.click(await waitFor(() => screen.getByText('Jane Reader')));

    expect(props.onSetVoice).toHaveBeenCalledWith('media-overlay', 'en', false);
    expect(viewSettings['ttsVoice']).toBe('media-overlay');
    expect(viewSettings['ttsUseNarration']).toBe(true);
  });

  test('choosing a synthetic voice opts this book out of its narration', async () => {
    const props = makeProps({ onGetVoices: vi.fn().mockResolvedValue(narrationGroups) });
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    fireEvent.click(await waitFor(() => screen.getByText('Guy')));

    expect(viewSettings['ttsVoice']).toBe('guy');
    expect(viewSettings['ttsUseNarration']).toBe(false);
  });

  test('a book without narration never writes the narration preference', async () => {
    const props = makeProps();
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    fireEvent.click(await waitFor(() => screen.getByText('Guy')));

    expect(viewSettings['ttsVoice']).toBe('guy');
    expect(viewSettings['ttsUseNarration']).toBeUndefined();
  });

  test('a voice row names its gender and language, and premium voices the plan', async () => {
    const groups = [
      {
        id: 'readest-tts',
        name: 'Readest Voice',
        engine: 'readest-tts',
        voices: [
          {
            id: 'omnivoice:xiaoyu',
            name: 'Xiaoyu',
            lang: 'zh-CN',
            tier: 'pro' as const,
            disabled: true,
          },
        ],
      },
      {
        id: 'edge-tts',
        name: 'Edge TTS',
        engine: 'edge-tts',
        voices: [
          {
            id: 'en-US-AvaMultilingualNeural',
            name: 'Ava',
            lang: 'en-US',
            variant: 'multilingual' as const,
            gender: 'female' as const,
          },
        ],
      },
    ];
    render(<TTSPlayerSheet {...makeProps({ onGetVoices: vi.fn().mockResolvedValue(groups) })} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    const row = (name: string) => screen.getAllByText(name).at(-1)!.closest('button')!;
    const xiaoyu = await waitFor(() => row('Xiaoyu'));
    // A locked voice is greyed and badged with the plan that unlocks it.
    expect(xiaoyu.innerHTML).toContain('text-base-content/60');
    expect(xiaoyu.textContent).toContain('Pro');
    const ava = row('Ava');
    expect(ava.textContent).toContain('Female');
    expect(ava.textContent).toMatch(/English \(United States\) · Multilingual/);
    // Every engine is listed under its own heading, none folded away.
    expect(screen.getByRole('heading', { name: 'Readest Voice' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Edge TTS' })).toBeTruthy();
  });

  test("shows a service's voice name as given, translating only built-in names", async () => {
    const groups = [
      {
        id: 'custom',
        name: 'Cherry',
        literalName: true,
        engine: 'custom-tts',
        voices: [
          { id: 's1:cherry', name: 'Cherry', lang: 'mul', literalName: true },
          { id: 'cherry', name: 'Cherry', lang: 'mul' },
        ],
      },
    ];
    const props = makeProps({
      onGetVoices: vi.fn().mockResolvedValue(groups),
      onGetVoiceId: vi.fn().mockReturnValue('s1:cherry'),
    });
    render(<TTSPlayerSheet {...props} />);
    const voiceButton = screen.getByLabelText('Voice');
    await waitFor(() => expect(voiceButton.textContent).toBe('Cherry'));
    fireEvent.click(voiceButton);
    // The group is the user's service, named by them.
    expect((await waitFor(() => screen.getByRole('heading'))).textContent).toBe('Cherry');
    expect(screen.getByText('Cerise')).toBeTruthy();
    const current = screen.getAllByText('Cherry').at(-1)!.closest('button')!;
    expect(current.getAttribute('aria-current')).toBe('true');
  });

  test('filters the voices by gender, keeping the list at one height', async () => {
    render(<TTSPlayerSheet {...makeProps()} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    fireEvent.click(await waitFor(() => screen.getByRole('radio', { name: 'Male' })));
    expect(screen.getByText('Guy')).toBeTruthy();
    expect(screen.queryByText('Ava')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'All' }));
    expect(screen.getByText('Ava')).toBeTruthy();
    const boxClass = screen.getByRole('dialog').getAttribute('data-box-class');
    expect(boxClass).toContain('sm:h-[var(--tts-player-h,85%)]!');
  });

  test('a preview plays a voice without picking it; tapping again stops it', async () => {
    const props = makeProps();
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    fireEvent.click(await waitFor(() => screen.getByLabelText('Preview Guy')));
    await waitFor(() => expect(preview.play).toHaveBeenCalledTimes(1));
    expect(preview.play.mock.calls[0]![0]).toMatchObject({
      engine: 'edge-tts',
      voiceId: 'guy',
      lang: 'en-US',
      text: expect.stringMatching(/^Hello!/),
    });
    const stop = await waitFor(() => screen.getByLabelText('Stop Preview'));
    expect(props.onSetVoice).not.toHaveBeenCalled();
    fireEvent.click(stop);
    expect((preview.play.mock.calls[0]![1] as AbortSignal).aborted).toBe(true);
    expect(screen.getByLabelText('Preview Guy')).toBeTruthy();
  });

  test('picking a voice after a preview stopped reading reads on with it', async () => {
    preview.suspend.mockResolvedValue(true);
    const props = makeProps({ isPlaying: false });
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    fireEvent.click(await waitFor(() => screen.getByLabelText('Preview Guy')));
    await waitFor(() => expect(preview.play).toHaveBeenCalled());
    await act(async () => preview.end());
    fireEvent.click(screen.getByText('Guy'));
    expect(props.onSetVoice).toHaveBeenCalledWith('guy', 'en-US', true);
  });

  test('leaving the voice list stops the preview', async () => {
    const props = makeProps();
    const { rerender } = render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    fireEvent.click(await waitFor(() => screen.getByLabelText('Preview Ava')));
    await waitFor(() => expect(preview.play).toHaveBeenCalled());
    rerender(<TTSPlayerSheet {...props} isOpen={false} />);
    expect((preview.play.mock.calls[0]![1] as AbortSignal).aborted).toBe(true);
  });

  test('recorded narration has nothing to preview', async () => {
    const props = makeProps({ onGetVoices: vi.fn().mockResolvedValue(narrationGroups) });
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    await waitFor(() => screen.getByText('Jane Reader'));
    expect(screen.queryByLabelText('Preview Jane Reader')).toBeNull();
    expect(screen.getByLabelText('Preview Guy')).toBeTruthy();
  });

  test('a Readest voice the plan lacks sends the reader to upgrade', async () => {
    const groups = [
      {
        id: 'readest-tts',
        name: 'Readest Voice',
        voices: [
          {
            id: 'omnivoice:clara',
            name: 'Clara',
            lang: 'en-US',
            tier: 'pro' as const,
            disabled: true,
          },
        ],
      },
    ];
    const props = makeProps({ onGetVoices: vi.fn().mockResolvedValue(groups) });
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    fireEvent.click(await waitFor(() => screen.getByText('Clara')));
    expect(props.onSetVoice).not.toHaveBeenCalled();
    expect(routerPush).toHaveBeenCalledWith(expect.stringMatching(/^\/user\?redirect=/));
    expect(props.onClose).toHaveBeenCalled();
  });

  test('a signed-out reader tapping a Readest voice is sent to sign in', async () => {
    mockAuth.user = null;
    const groups = [
      {
        id: 'readest-tts',
        name: 'Readest Voice',
        voices: [
          {
            id: 'kokoro:af_heart',
            name: 'Heart',
            lang: 'en-US',
            tier: 'plus' as const,
            disabled: true,
          },
        ],
      },
    ];
    const props = makeProps({ onGetVoices: vi.fn().mockResolvedValue(groups) });
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    fireEvent.click(await waitFor(() => screen.getByText('Heart')));
    expect(props.onSetVoice).not.toHaveBeenCalled();
    expect(routerPush).toHaveBeenCalledWith(expect.stringMatching(/^\/auth/));
  });

  test('reopening the sheet returns to the main view', async () => {
    const props = makeProps();
    const { rerender } = render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    expect(await waitFor(() => screen.getByText('Guy'))).toBeTruthy();
    rerender(<TTSPlayerSheet {...props} isOpen={false} />);
    rerender(<TTSPlayerSheet {...props} isOpen={true} />);
    expect(screen.getByLabelText('Previous Paragraph')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Guy' })).toBeNull();
  });

  describe('Multi-role Narration', () => {
    type Roles = { enabled: boolean; characters: Record<string, unknown>[] };
    const saved = () => viewSettings['ttsRoles'] as Roles | undefined;
    const tom = { id: 't', name: 'Tom', aliases: ['Thomas'], voices: { en: 'guy', fr: 'jean' } };
    const anna = { id: 'a', name: 'Anna', aliases: [], voices: {} };

    const open = async (overrides = {}, props = makeProps(overrides)) => {
      // The store tells the open player about a save.
      let changed = () => {};
      saveViewSettings.mockImplementation((_env, _key, key: string, value) => {
        viewSettings[key] = value;
        changed();
      });
      const Player = (extra: { isOpen?: boolean; voiceId?: string; clientsReady?: boolean }) => {
        const [, rerender] = React.useReducer((n: number) => n + 1, 0);
        changed = rerender;
        return <TTSPlayerSheet {...props} {...extra} />;
      };
      const view = render(<Player />);
      fireEvent.click(screen.getByLabelText('Voice'));
      await waitFor(() => screen.getByText('Guy'));
      fireEvent.click(screen.getByText('Multi-role Narration'));
      return {
        props,
        close: () => view.rerender(<Player isOpen={false} />),
        readWith: (voiceId: string) => view.rerender(<Player voiceId={voiceId} />),
        ready: () => view.rerender(<Player clientsReady />),
      };
    };
    const type = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    const back = () => fireEvent.click(screen.getByLabelText('Go Back'));

    test('adding the first character and picking a voice turns it on for this book', async () => {
      const { props } = await open();
      fireEvent.click(screen.getByText('Add Character'));
      type('Name', ' Tom ');
      fireEvent.blur(screen.getByLabelText('Name'));
      type('Also known as', 'Thomas, Tommy，Tom');
      fireEvent.blur(screen.getByLabelText('Also known as'));
      fireEvent.click(screen.getByText('Voice'));
      fireEvent.click(await waitFor(() => screen.getByText('Guy')));

      expect(saved()).toEqual({
        enabled: true,
        characters: [
          {
            id: expect.any(String),
            name: 'Tom',
            aliases: ['Thomas', 'Tommy'],
            voices: { en: 'guy' },
          },
        ],
        // The last change is what the other devices take.
        updatedAt: expect.any(Number),
      });
      // This book only, and the reading voice stays as it was.
      expect(saveViewSettings).toHaveBeenLastCalledWith(
        envConfig,
        'b1',
        'ttsRoles',
        saved(),
        true,
        false,
      );
      expect(props.onSetVoice).not.toHaveBeenCalled();
      expect(viewSettings['ttsVoice']).toBeUndefined();
      expect(screen.getByLabelText('Name')).toBeTruthy();
      expect(screen.getByText('Guy')).toBeTruthy();
    });

    test('each screen goes back by the name of the one before it', async () => {
      viewSettings['ttsRoles'] = { enabled: true, characters: [tom] };
      await open();
      const backTo = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
      fireEvent.click(screen.getByText('Tom'));
      fireEvent.click(screen.getByText('Voice'));
      backTo('Tom');
      expect(screen.getByLabelText('Name')).toBeTruthy();
      backTo('Multi-role Narration');
      expect(screen.getByText('Add Character')).toBeTruthy();
      backTo('Select Voice');
      backTo('Read Aloud');
      expect(screen.getByLabelText('Previous Paragraph')).toBeTruthy();
    });

    test('a character is not offered another engine’s voices while theirs load', async () => {
      viewSettings['ttsRoles'] = { enabled: true, characters: [tom] };
      const other = {
        id: 'other',
        name: 'Other',
        voices: [{ id: 'zoe', name: 'Zoe', lang: 'en-US' }],
      };
      let load = () => {};
      await open({
        onGetVoices: vi.fn((_lang: string, engineOnly: boolean) =>
          engineOnly
            ? new Promise((resolve) => (load = () => resolve(voiceGroups)))
            : Promise.resolve([...voiceGroups, other]),
        ),
      });
      fireEvent.click(screen.getByText('Tom'));
      fireEvent.click(screen.getByText('Voice'));
      expect(screen.queryByText('Zoe')).toBeNull();
      await act(async () => load());
      expect(screen.getByText('Guy')).toBeTruthy();
      expect(screen.queryByText('Zoe')).toBeNull();
    });

    test('a name still being typed is kept on going back, and on closing the player', async () => {
      const { close } = await open();
      fireEvent.click(screen.getByText('Add Character'));
      type('Name', 'Tom');
      back();
      expect(saved()?.characters.map(({ name }) => name)).toEqual(['Tom']);
      fireEvent.click(screen.getByText('Tom'));
      type('Name', 'Thomas');
      close();
      expect(saved()?.characters.map(({ name }) => name)).toEqual(['Thomas']);
    });

    test('a character without a name is never saved', async () => {
      await open();
      fireEvent.click(screen.getByText('Add Character'));
      type('Also known as', 'Thomas');
      fireEvent.blur(screen.getByLabelText('Also known as'));
      fireEvent.click(screen.getByText('Voice'));
      expect(document.activeElement).toBe(screen.getByLabelText('Name'));
      back();
      expect(saved()).toBeUndefined();
    });

    test('an emptied name goes back to the one it had', async () => {
      viewSettings['ttsRoles'] = { enabled: true, characters: [tom] };
      await open();
      fireEvent.click(screen.getByText('Tom'));
      type('Name', ' ');
      fireEvent.blur(screen.getByLabelText('Name'));
      expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Tom');
      expect(saved()?.characters).toEqual([tom]);
    });

    test('a voice the reader picks is no longer one the app gave', async () => {
      const given = { ...tom, assigned: { en: 'guy', fr: 'jean' } };
      viewSettings['ttsRoles'] = { enabled: true, characters: [given] };
      await open();
      fireEvent.click(screen.getByText('Tom'));
      fireEvent.click(screen.getByText('Voice'));
      fireEvent.click(await waitFor(() => screen.getByText('Guy')));
      expect(saved()!.characters).toEqual([{ ...tom, assigned: { fr: 'jean' } }]);
    });

    test('Default takes only this language’s voice away', async () => {
      viewSettings['ttsRoles'] = { enabled: false, characters: [anna, tom] };
      await open();
      fireEvent.click(screen.getByText('Tom'));
      fireEvent.click(screen.getByText('Voice'));
      fireEvent.click(await waitFor(() => screen.getByText('Default')));
      expect(saved()).toEqual({
        enabled: false,
        characters: [anna, { ...tom, voices: { fr: 'jean' } }],
        updatedAt: expect.any(Number),
      });
    });

    test('a deleted character stays deleted, whatever was being typed', async () => {
      viewSettings['ttsRoles'] = { enabled: true, characters: [anna, tom] };
      await open();
      fireEvent.click(screen.getByText('Tom'));
      type('Name', 'Thomas');
      fireEvent.click(screen.getByText('Delete'));
      expect(saved()).toEqual({ enabled: true, characters: [anna], updatedAt: expect.any(Number) });
      expect(screen.getByText('Anna')).toBeTruthy();
    });

    test('a character removed on another device stays removed when its editor is left', async () => {
      viewSettings['ttsRoles'] = { enabled: true, characters: [anna, tom] };
      const { readWith } = await open();
      fireEvent.click(screen.getByText('Tom'));
      type('Name', 'Thomas');
      const pulled = { enabled: true, characters: [anna], updatedAt: 5 };
      viewSettings['ttsRoles'] = pulled;
      readWith('ava');
      back();
      expect(saved()).toEqual(pulled);
    });

    test('so does one added in this player', async () => {
      const { readWith } = await open();
      fireEvent.click(screen.getByText('Add Character'));
      type('Name', 'Anna');
      back();
      fireEvent.click(await screen.findByText('Anna'));
      type('Name', 'Annie');
      const pulled = { enabled: true, characters: [tom], updatedAt: Date.now() + 5 };
      viewSettings['ttsRoles'] = pulled;
      readWith('ava');
      back();
      expect(saved()).toEqual(pulled);
    });

    test('a change is later than what it changes, from a device whose clock is ahead too', async () => {
      const updatedAt = Date.now() + 60_000;
      viewSettings['ttsRoles'] = { enabled: true, characters: [tom], updatedAt };
      await open();
      fireEvent.click(screen.getByText('Add Character'));
      type('Name', 'Anna');
      back();
      expect(saved()).toMatchObject({
        characters: [tom, { name: 'Anna' }],
        updatedAt: updatedAt + 1,
      });
    });

    test('the switch turns the voices off and keeps the characters', async () => {
      viewSettings['ttsRoles'] = { enabled: true, characters: [tom] };
      await open();
      fireEvent.click(screen.getByRole('checkbox', { name: 'Multi-role Narration' }));
      expect(saved()).toEqual({ enabled: false, characters: [tom], updatedAt: expect.any(Number) });
    });

    test('offers the voices of the engine reading now, and goes back a page at a time', async () => {
      viewSettings['ttsRoles'] = { enabled: true, characters: [tom] };
      const { props } = await open();
      await waitFor(() => expect(props.onGetVoices).toHaveBeenLastCalledWith('en', true));
      fireEvent.click(screen.getByText('Tom'));
      fireEvent.click(screen.getByText('Voice'));
      back();
      expect(screen.getByLabelText('Name')).toBeTruthy();
      back();
      expect(screen.getByText('Add Character')).toBeTruthy();
      back();
      expect(screen.getByLabelText('Filter voices')).toBeTruthy();
      await waitFor(() => expect(props.onGetVoices).toHaveBeenLastCalledWith('en', false));
      back();
      expect(screen.getByLabelText('Previous Paragraph')).toBeTruthy();
    });

    test('assigns the voices of the engine that took over', async () => {
      const jean = { id: 'jean', name: 'Jean', lang: 'en-US' };
      const michel = { id: 'michel', name: 'Michel', lang: 'en-US' };
      const later = [{ id: 'other-tts', name: 'Other', voices: [michel, jean] }];
      const onGetVoices = vi.fn().mockResolvedValue(voiceGroups);
      viewSettings['ttsRoles'] = { enabled: false, characters: [anna] };
      const onGetVoiceId = vi.fn(() => 'ava');
      const { readWith } = await open({ onGetVoices, onGetVoiceId });
      await screen.findByRole('button', { name: 'Assign' });
      // The switch to another engine's voice can finish after this page opened.
      let load = () => {};
      onGetVoices.mockReturnValue(new Promise((resolve) => (load = () => resolve(later))));
      onGetVoiceId.mockReturnValue('michel');
      await act(async () => readWith('michel'));
      expect(screen.queryByText('Assign Voices')).toBeNull();
      await act(async () => load());
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Assign' })));
      expect(saved()?.characters).toMatchObject([{ ...anna, voices: { en: 'jean' } }]);
    });

    test('assigns voices for the language being read, whatever was picked before', async () => {
      getBookData.mockReturnValue({
        book: { title: 'Alice', format: 'EPUB', metadata: { language: ['en', 'fr'] } },
      });
      viewSettings['ttsRoles'] = { enabled: false, characters: [anna] };
      await open();
      fireEvent.click(screen.getByLabelText('Go Back'));
      const inFrench = () =>
        fireEvent.change(screen.getByLabelText('Language'), { target: { value: 'fr' } });
      inFrench();
      fireEvent.click(screen.getByText('Multi-role Narration'));
      fireEvent.click(screen.getByText('Anna'));
      fireEvent.click(screen.getByText('Voice'));
      inFrench();
      for (let i = 0; i < 2; i++) fireEvent.click(screen.getByLabelText('Go Back'));
      const assign = await screen.findByRole('button', { name: 'Assign' });
      await act(async () => fireEvent.click(assign));
      expect(saved()?.characters).toMatchObject([{ ...anna, voices: { en: expect.any(String) } }]);

      // Deleting a character leads back to the list too.
      const ivan = { id: 'i', name: 'Ivan', aliases: [], voices: {} };
      viewSettings['ttsRoles'] = { enabled: false, characters: [anna, ivan] };
      fireEvent.click(screen.getByText('Anna'));
      fireEvent.click(screen.getByText('Voice'));
      inFrench();
      fireEvent.click(screen.getByLabelText('Go Back'));
      fireEvent.click(screen.getByText('Delete'));
      const again = await screen.findByRole('button', { name: 'Assign' });
      await act(async () => fireEvent.click(again));
      expect(saved()?.characters).toMatchObject([{ ...ivan, voices: { en: expect.any(String) } }]);
    });

    test('adds the characters the X-Ray knows and the list doesn’t', async () => {
      ai.xray = [
        { name: 'thomas', type: 'character', aliases: [] },
        { name: 'Lisbon', type: 'location', aliases: [] },
        { name: 'Ivan', type: 'character', aliases: ['Vanya'] },
      ];
      viewSettings['ttsRoles'] = { enabled: false, characters: [tom] };
      await open();
      fireEvent.click(await screen.findByText('Add Characters from X-Ray'));
      expect(saved()).toEqual({
        enabled: false,
        characters: [tom, { id: expect.any(String), name: 'Ivan', aliases: ['Vanya'], voices: {} }],
        updatedAt: expect.any(Number),
      });
      expect(screen.queryByText('Add Characters from X-Ray')).toBeNull();
    });

    test('gives the characters from the X-Ray voices of their gender', async () => {
      const [ivan, vera, olga] = [
        { name: 'Ivan', type: 'character', aliases: [], gender: 'male' as const },
        { name: 'Vera', type: 'character', aliases: [], gender: 'female' as const },
        { name: 'Olga', type: 'character', aliases: [] },
      ];
      ai.xray = [olga, vera, ivan];
      // An X-Ray from before it told genders: those are asked for.
      let answer = (_genders: Map<string, 'female' | 'male'>) => {};
      ai.askGenders.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      const voices = ['jen', 'kim'].map((id) => ({
        ...voiceGroups[0]!.voices[0]!,
        id,
        name: id,
      }));
      const groups = [{ ...voiceGroups[0]!, voices: [...voiceGroups[0]!.voices, ...voices] }];
      await open({ onGetVoices: vi.fn().mockResolvedValue(groups) });
      fireEvent.click(await screen.findByText('Add Characters from X-Ray'));
      const voicesOf = () =>
        saved()?.characters.map((each) => [
          each['name'],
          (each['voices'] as Record<string, string>)['en'],
        ]);
      // All of them wait: who matters more can be one that is asked for.
      await screen.findByText('Finding genders…');
      expect(voicesOf()?.map(([, voice]) => voice)).toEqual([undefined, undefined, undefined]);
      await act(async () => answer(new Map([['Olga', 'female']])));
      expect(voicesOf()).toEqual([
        ['Olga', 'jen'],
        ['Vera', 'kim'],
        ['Ivan', 'guy'],
      ]);
      expect(ai.askGenders).toHaveBeenCalledWith([olga], expect.any(AbortSignal));
      expect(saved()?.characters[0]).toMatchObject({ gender: 'female', assigned: { en: 'jen' } });
    });

    // Voices of either gender, the men's first.
    const mixed = [
      {
        ...voiceGroups[0]!,
        voices: ['Guy', 'Eric', 'Jen', 'Kim'].map((name, i) => ({
          ...voiceGroups[0]!.voices[0]!,
          id: name.toLowerCase(),
          name,
          gender: i < 2 ? ('male' as const) : ('female' as const),
        })),
      },
    ];
    const olga: TTSCharacter = { id: 'o', name: 'Olga', aliases: [], voices: {} };
    const ivan: TTSCharacter = { id: 'i', name: 'Ivan', aliases: [], voices: {} };
    const known = (name: string, gender?: 'female' | 'male') => ({
      name,
      type: 'character',
      aliases: [],
      ...(gender && { gender }),
    });
    const waitForGenders = () => {
      let answer = (_genders: [string, 'female' | 'male'][]) => {};
      ai.askGenders.mockReturnValueOnce(
        new Promise((resolve) => (answer = (genders) => resolve(new Map(genders)))),
      );
      return (...genders: [string, 'female' | 'male'][]) => act(async () => answer(genders));
    };

    test('Assign asks for the genders X-Ray didn’t tell', async () => {
      ai.xray = [known('Olga'), known('Ivan', 'male')];
      viewSettings['ttsRoles'] = { enabled: true, characters: [olga, ivan, anna] };
      const answer = waitForGenders();
      await open({ onGetVoices: vi.fn().mockResolvedValue(mixed) });
      const assign = await screen.findByRole('button', { name: 'Assign' });
      const status = screen.getByRole('status');
      fireEvent.click(assign);
      const wait = await screen.findByText('Finding genders…');
      // Told by a screen reader: the region was there before.
      expect(status.contains(wait)).toBe(true);
      // Above the characters: a long list would push it out of sight.
      const list = screen.getByText('Characters');
      expect(wait.compareDocumentPosition(list)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      // Not for Ivan, whom it has learned of since, nor for Anna, whom it doesn't know.
      expect(ai.askGenders).toHaveBeenCalledExactlyOnceWith([ai.xray[0]], expect.any(AbortSignal));
      expect(saved()).toMatchObject({
        characters: [{ voices: {} }, { voices: {} }, { voices: {} }],
      });
      await answer(['Olga', 'female']);
      expect(saved()?.characters).toMatchObject([
        { name: 'Olga', gender: 'female', voices: { en: 'jen' } },
        { name: 'Ivan', gender: 'male', voices: { en: 'guy' } },
        { name: 'Anna', voices: { en: 'eric' } },
      ]);
      expect(screen.queryByText('Finding genders…')).toBeNull();
    });

    test('Assign knows X-Ray’s characters by their other names too', async () => {
      const captain = { ...olga, id: 'c', name: 'The Captain' };
      ai.xray = [
        { ...known('Olga'), aliases: ['Olya'] },
        { ...known('Ivan', 'male'), aliases: ['the captain'] },
        { ...known('Vera', 'female'), aliases: ['the captain'] },
      ];
      const olya = { ...olga, name: 'Olya' };
      viewSettings['ttsRoles'] = { enabled: true, characters: [olya, captain] };
      const answer = waitForGenders();
      await open({ onGetVoices: vi.fn().mockResolvedValue(mixed) });
      fireEvent.click(await screen.findByRole('button', { name: 'Assign' }));
      await screen.findByText('Finding genders…');
      expect(ai.askGenders).toHaveBeenCalledExactlyOnceWith([ai.xray[0]], expect.any(AbortSignal));
      await answer(['Olga', 'female']);
      expect(saved()?.characters[0]).toMatchObject({ gender: 'female', voices: { en: 'jen' } });
      // Two people go by that.
      expect(saved()?.characters[1]).not.toHaveProperty('gender');
    });

    test('Assign notes no gender of someone who goes by another name by then', async () => {
      ai.xray = [known('Olga')];
      viewSettings['ttsRoles'] = { enabled: true, characters: [olga] };
      const answer = waitForGenders();
      await open({ onGetVoices: vi.fn().mockResolvedValue(mixed) });
      fireEvent.click(await screen.findByRole('button', { name: 'Assign' }));
      await screen.findByText('Finding genders…');
      viewSettings['ttsRoles'] = { enabled: true, characters: [{ ...olga, name: 'Boris' }] };
      await answer(['Olga', 'female']);
      expect(saved()?.characters).toMatchObject([{ name: 'Boris', voices: { en: 'guy' } }]);
      expect(saved()?.characters[0]).not.toHaveProperty('gender');
    });

    test('Assign waits until the X-Ray is read', async () => {
      let read = (_entities: unknown[]) => {};
      ai.xray = new Promise((resolve) => (read = resolve)) as never;
      viewSettings['ttsRoles'] = { enabled: true, characters: [olga] };
      await open({ onGetVoices: vi.fn().mockResolvedValue(mixed) });
      fireEvent.click(await screen.findByRole('button', { name: 'Assign' }));
      // A second tap can't start it again.
      expect(screen.queryByRole('button', { name: 'Assign' })).toBeNull();
      expect(screen.getByText('Finding genders…')).toBeTruthy();
      await act(async () => read([known('Olga', 'female')]));
      expect(saved()?.characters).toMatchObject([{ gender: 'female', voices: { en: 'jen' } }]);
      expect(screen.queryByText('Finding genders…')).toBeNull();
    });

    test('Assign goes by the X-Ray as it is now, not as it was on the last visit', async () => {
      ai.xray = [known('Olga', 'male')];
      viewSettings['ttsRoles'] = { enabled: true, characters: [olga] };
      await open({ onGetVoices: vi.fn().mockResolvedValue(mixed) });
      let read = (_entities: unknown[]) => {};
      ai.xray = new Promise((resolve) => (read = resolve)) as never;
      fireEvent.click(await screen.findByText('Olga'));
      fireEvent.click(screen.getByLabelText('Go Back'));
      fireEvent.click(await screen.findByRole('button', { name: 'Assign' }));
      await act(async () => read([known('Olga', 'female')]));
      expect(saved()?.characters).toMatchObject([{ gender: 'female', voices: { en: 'jen' } }]);
    });

    test('Assign leaves who is set to Default while it waits', async () => {
      ai.xray = [known('Olga'), known('Ivan')];
      viewSettings['ttsRoles'] = { enabled: true, characters: [olga, ivan] };
      const answer = waitForGenders();
      await open({ onGetVoices: vi.fn().mockResolvedValue(mixed) });
      fireEvent.click(await screen.findByRole('button', { name: 'Assign' }));
      await screen.findByText('Finding genders…');
      viewSettings['ttsRoles'] = { enabled: true, characters: [olga, { ...ivan, voices: {} }] };
      await answer(['Olga', 'female'], ['Ivan', 'male']);
      expect(saved()?.characters).toMatchObject([
        { name: 'Olga', voices: { en: 'jen' } },
        { name: 'Ivan', gender: 'male', voices: {} },
      ]);
      expect(saved()?.characters[1]?.['voices']).toEqual({});
    });

    test('Assign gives any voice where nobody can tell the gender', async () => {
      ai.xray = [known('Olga')];
      viewSettings['ttsRoles'] = { enabled: true, characters: [olga] };
      await open({ onGetVoices: vi.fn().mockResolvedValue(mixed) });
      fireEvent.click(await screen.findByRole('button', { name: 'Assign' }));
      await waitFor(() => expect(saved()?.characters).toMatchObject([{ voices: { en: 'guy' } }]));
    });

    test('Assign gives who is mentioned most a voice first', async () => {
      viewSettings['ttsRoles'] = { enabled: true, characters: [olga, ivan, anna] };
      ai.countMentions.mockResolvedValueOnce(
        new Map([
          ['o', 1],
          ['i', 3],
          ['a', 2],
        ]),
      );
      const voices = mixed[0]!.voices.slice(0, 2);
      const groups = [{ ...mixed[0]!, voices }];
      await open({ onGetVoices: vi.fn().mockResolvedValue(groups) });
      fireEvent.click(await screen.findByRole('button', { name: 'Assign' }));
      await waitFor(() =>
        expect(saved()?.characters).toMatchObject([
          { name: 'Olga', voices: {} },
          { name: 'Ivan', voices: { en: 'guy' } },
          { name: 'Anna', voices: { en: 'eric' } },
        ]),
      );
      expect(ai.countMentions).toHaveBeenLastCalledWith('b1', [olga, ivan, anna]);
    });

    test('who is mentioned most gets the last voice, though their gender was asked for', async () => {
      ai.xray = [known('Vera', 'female'), known('Olga')];
      ai.countMentions.mockImplementation(
        async (_book, cast) => new Map(cast.map(({ id, name }) => [id, name === 'Olga' ? 10 : 2])),
      );
      const answer = waitForGenders();
      const groups = [{ ...mixed[0]!, voices: mixed[0]!.voices.slice(0, 3) }];
      await open({ onGetVoices: vi.fn().mockResolvedValue(groups) });
      fireEvent.click(await screen.findByText('Add Characters from X-Ray'));
      await screen.findByText('Finding genders…');
      await answer(['Olga', 'female']);
      expect(saved()?.characters).toMatchObject([
        { name: 'Vera', voices: {} },
        { name: 'Olga', voices: { en: 'jen' } },
      ]);
      expect(saved()?.characters[0]?.['voices']).toEqual({});
      ai.countMentions.mockImplementation(async () => new Map());
    });

    test('Assign leaves who is set to Default while it counts', async () => {
      viewSettings['ttsRoles'] = { enabled: true, characters: [olga, ivan] };
      let count = (_mentions: Map<string, number>) => {};
      ai.countMentions.mockReturnValueOnce(new Promise((resolve) => (count = resolve)));
      await open({ onGetVoices: vi.fn().mockResolvedValue(mixed) });
      fireEvent.click(await screen.findByRole('button', { name: 'Assign' }));
      viewSettings['ttsRoles'] = { enabled: true, characters: [olga, { ...ivan, voices: {} }] };
      await act(async () => count(new Map()));
      expect(saved()?.characters.map((each) => each['voices'])).toEqual([{ en: 'guy' }, {}]);
    });

    test('Assign gives voices when the mentions can’t be counted', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      viewSettings['ttsRoles'] = { enabled: true, characters: [olga] };
      ai.countMentions.mockRejectedValueOnce(new Error('a broken chapter'));
      await open({ onGetVoices: vi.fn().mockResolvedValue(mixed) });
      fireEvent.click(await screen.findByRole('button', { name: 'Assign' }));
      await waitFor(() => expect(saved()?.characters).toMatchObject([{ voices: { en: 'guy' } }]));
    });

    test('Skip gives voices without waiting for the genders', async () => {
      ai.xray = [known('Olga'), known('Ivan')];
      const answer = waitForGenders();
      const { props } = await open({ onGetVoices: vi.fn().mockResolvedValue(mixed) });
      fireEvent.click(await screen.findByText('Add Characters from X-Ray'));
      await screen.findByText('Finding genders…');
      // Ivan is to be read with the reading voice.
      const now = saved()!;
      const [first, second] = now.characters;
      viewSettings['ttsRoles'] = { ...now, characters: [first, { ...second, voices: {} }] };
      fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
      const signal = ai.askGenders.mock.calls[0]![1];
      expect(signal.aborted).toBe(true);
      // What it had found by then counts.
      await answer(['Olga', 'female']);
      expect(saved()?.characters).toMatchObject([
        { name: 'Olga', gender: 'female', voices: { en: 'jen' } },
        { name: 'Ivan', voices: {} },
      ]);
      expect(props.onGetVoices).toHaveBeenLastCalledWith('en', true);
      expect(screen.queryByText('Finding genders…')).toBeNull();
    });

    test('Skip gives those of an unknown gender a voice too', async () => {
      ai.xray = [known('Olga')];
      const answer = waitForGenders();
      await open({ onGetVoices: vi.fn().mockResolvedValue(mixed) });
      fireEvent.click(await screen.findByText('Add Characters from X-Ray'));
      fireEvent.click(await screen.findByRole('button', { name: 'Skip' }));
      await answer();
      expect(saved()?.characters).toMatchObject([{ name: 'Olga', voices: { en: 'guy' } }]);
    });

    test('gives X-Ray’s characters voices that load later, by what is chosen by then', async () => {
      const people = ['Olga', 'Ivan', 'Oleg'];
      ai.xray = people.map((name) => ({ name, type: 'character', aliases: [] }));
      let answer = (_genders: Map<string, 'female' | 'male'>) => {};
      ai.askGenders.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      const max = { ...voiceGroups[0]!.voices[1]!, id: 'max', name: 'Max' };
      const groups = [{ ...voiceGroups[0]!, voices: [...voiceGroups[0]!.voices, max] }];
      let load = () => {};
      const onGetVoices = vi.fn((_lang: string, engineOnly: boolean) =>
        engineOnly
          ? new Promise((resolve) => (load = () => resolve(groups)))
          : Promise.resolve(groups),
      );
      await open({ onGetVoices, onGetVoiceId: () => 'ava' });
      fireEvent.click(await screen.findByText('Add Characters from X-Ray'));
      await act(async () => load());
      // While it asks, the reader keeps Ivan on the reading voice and picks another one for that.
      const now = saved()!;
      const ivan = { ...now.characters[1]!, voices: {} };
      viewSettings['ttsRoles'] = {
        ...now,
        characters: now.characters.map((each, i) => (i === 1 ? ivan : each)),
      };
      // It reads with that one a while after.
      viewSettings['ttsVoice'] = 'guy';
      await act(async () => answer(new Map(people.map((name) => [name, 'male']))));
      await act(async () => load());
      expect(saved()?.characters.map((each) => [each['name'], each['voices']])).toEqual([
        ['Olga', { en: 'max' }],
        ['Ivan', {}],
        ['Oleg', {}],
      ]);
      expect(saved()?.characters[1]).toMatchObject({ gender: 'male' });
    });

    test('gives X-Ray’s characters voices whose gender a search found meanwhile', async () => {
      ai.xray = [{ name: 'Ivan', type: 'character', aliases: [] }];
      let answer = (_genders: Map<string, 'female' | 'male'>) => {};
      ai.askGenders.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      await open();
      fireEvent.click(await screen.findByText('Add Characters from X-Ray'));
      await waitFor(() => expect(ai.askGenders).toHaveBeenCalled());
      const now = saved()!;
      const characters = now.characters.map((each) => ({ ...each, gender: 'male' }));
      viewSettings['ttsRoles'] = { ...now, characters };
      await act(async () => answer(new Map()));
      expect(saved()?.characters[0]).toMatchObject({ name: 'Ivan', voices: { en: 'guy' } });
    });

    test('offers X-Ray’s characters once there can be voices for them', async () => {
      ai.xray = [{ name: 'Ivan', type: 'character', aliases: [], gender: 'male' }];
      const { ready } = await open({ clientsReady: false });
      // Long enough for the X-Ray to have loaded.
      await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
      expect(screen.queryByText('Add Characters from X-Ray')).toBeNull();
      ready();
      expect(await screen.findByText('Add Characters from X-Ray')).toBeTruthy();
    });

    test('offers someone who only shares another name with a character', async () => {
      ai.xray = [
        { name: 'Ivan', type: 'character', aliases: ['the captain'] },
        { name: 'Mr. Baker', type: 'character', aliases: ['the captain'] },
      ];
      const baker = { ...tom, aliases: ['Mr. Baker', 'the captain'] };
      viewSettings['ttsRoles'] = { enabled: true, characters: [baker] };
      await open();
      fireEvent.click(await screen.findByText('Add Characters from X-Ray'));
      expect(saved()?.characters.map(({ name }) => name)).toEqual(['Tom', 'Ivan']);
    });

    test('without AI or an X-Ray it offers neither', async () => {
      viewSettings['ttsRoles'] = { enabled: true, characters: [tom] };
      await open();
      await act(async () => {});
      expect(screen.queryByText('Add Characters from X-Ray')).toBeNull();
      expect(screen.queryByText('Find Speakers in This Chapter')).toBeNull();
    });

    test('gives everyone without a voice one of their own', async () => {
      const groups = [
        {
          ...voiceGroups[0]!,
          voices: [
            ...voiceGroups[0]!.voices,
            { id: 'jen', name: 'Jen', lang: 'en-US', disabled: false, gender: 'female' as const },
          ],
        },
      ];
      const other = {
        id: 'x',
        name: 'Other',
        engine: 'x',
        voices: [{ id: 'x1', name: 'X', lang: 'en' }],
      };
      let load = () => {};
      const onGetVoices = vi.fn((_lang: string, engineOnly: boolean) =>
        engineOnly
          ? new Promise((resolve) => (load = () => resolve(groups)))
          : Promise.resolve([other, ...groups]),
      );
      viewSettings['ttsRoles'] = { enabled: false, characters: [tom, anna] };
      await open({ onGetVoices });
      // Not from the voices of every engine, which are still up.
      expect(screen.queryByText('Assign Voices')).toBeNull();
      await act(async () => load());
      fireEvent.click(screen.getByRole('button', { name: 'Assign' }));
      await act(async () => {});
      await act(async () => load());
      // The reading voice (ava) stays the narration's, and Tom keeps his.
      expect(saved()).toEqual({
        enabled: false,
        characters: [tom, { ...anna, voices: { en: 'jen' }, assigned: { en: 'jen' } }],
        updatedAt: expect.any(Number),
      });
      expect(screen.queryByText('Assign Voices')).toBeNull();
    });

    const searches = (state = {}) => ({
      service: { id: 'mine', name: 'My Model' },
      services: [{ id: 'mine', name: 'My Model' }],
      onChooseService: vi.fn(),
      chapter: { running: false, onToggle: vi.fn() },
      book: { running: false, onToggle: vi.fn() },
      ...state,
    });

    test('finds who speaks in the chapter with the reader’s AI service', async () => {
      const speakerSearch = searches();
      viewSettings['ttsRoles'] = { enabled: true, characters: [tom] };
      await open({ speakerSearch });
      expect(screen.getByText(/to My Model\./)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Find: Find Speakers in This Chapter' }));
      expect(speakerSearch.chapter.onToggle).toHaveBeenCalledOnce();
      expect(screen.getByText('Skips chapters already searched')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Find: Find Speakers in the Book' }));
      expect(speakerSearch.book.onToggle).toHaveBeenCalledOnce();
    });

    test('lets the reader choose which AI service finds who speaks', async () => {
      const services = [
        { id: 'mine', name: 'My Model' },
        { id: 'other', name: 'Other Model' },
      ];
      viewSettings['ttsRoles'] = { enabled: true, characters: [tom] };
      const speakerSearch = searches({ services });
      await open({ speakerSearch });
      const select = screen.getByLabelText<HTMLSelectElement>('AI Service');
      expect([...select.options].map(({ text }) => text)).toEqual(['My Model', 'Other Model']);
      expect(select.value).toBe('mine');
      fireEvent.change(select, { target: { value: 'other' } });
      expect(speakerSearch.onChooseService).toHaveBeenCalledExactlyOnceWith('other');
    });

    test('keeps the AI service of a search that runs', async () => {
      const services = ['mine', 'other'].map((id) => ({ id, name: id }));
      viewSettings['ttsRoles'] = { enabled: true, characters: [tom] };
      const chapter = { running: true, onToggle: vi.fn() };
      await open({ speakerSearch: searches({ services, chapter }) });
      expect(screen.getByLabelText<HTMLSelectElement>('AI Service').disabled).toBe(true);
    });

    test('asks for no choice with one AI service', async () => {
      viewSettings['ttsRoles'] = { enabled: true, characters: [tom] };
      await open({ speakerSearch: searches() });
      expect(screen.queryByLabelText('AI Service')).toBeNull();
    });

    describe('the lyrics name who speaks', () => {
      const lyricsWith = (...speech: Speech[]) => ({
        sectionIndex: 4,
        lines: ['“Go.”'],
        speakers: [speech],
      });
      const said = (speaker?: TTSCharacter): Speech => ({
        speaker,
        paragraph: 'p',
        quotes: [1, 2],
      });
      const show = async (extra = {}) => {
        viewSettings['ttsRoles'] = { enabled: true, characters: [tom, anna] };
        const onGetLyrics = vi.fn().mockResolvedValue(lyricsWith());
        const props = makeProps({ supportsLyrics: true, onGetLyrics, ...extra });
        const { rerender } = render(<TTSPlayerSheet {...props} />);
        await screen.findByText('“Go.”');
        return {
          onGetLyrics,
          change: (next: object) => rerender(<TTSPlayerSheet {...props} {...next} />),
        };
      };
      const name = () => screen.findByLabelText('Change Speaker') as Promise<HTMLSelectElement>;

      test('also one found meanwhile', async () => {
        const search = (status: string) => ({
          speakerSearch: searches({ chapter: { running: true, status, onToggle: vi.fn() } }),
        });
        const { onGetLyrics, change } = await show(search('0 / 2'));
        expect(screen.queryByLabelText('Change Speaker')).toBeNull();
        onGetLyrics.mockResolvedValue(lyricsWith(said(tom)));
        change(search('1 / 2'));
        expect((await name()).selectedOptions[0]!.label).toBe('Tom');
      });

      test('and the reader can pick someone else there', async () => {
        files.clear();
        const onGetLyrics = vi.fn().mockResolvedValue(lyricsWith(said(tom)));
        await show({ onGetLyrics });
        onGetLyrics.mockResolvedValue(lyricsWith(said(anna)));
        fireEvent.focus(await name());
        await act(async () => fireEvent.change(await name(), { target: { value: 'a' } }));
        // Every quote the name stands for.
        const { picked } = JSON.parse(files.get('b1/speakers.json')!);
        expect(picked).toEqual({ 4: { p: [null, 'a', 'a'] } });
        await waitFor(async () => expect((await name()).selectedOptions[0]!.label).toBe('Anna'));
      });

      test('one that can’t be saved is said so', async () => {
        const onGetLyrics = vi.fn().mockResolvedValue(lyricsWith(said(tom)));
        await show({ onGetLyrics });
        vi.spyOn(appService, 'writeFile').mockRejectedValueOnce(new Error('disk full'));
        const toast = vi.fn();
        eventDispatcher.on('toast', toast);
        fireEvent.focus(await name());
        await act(async () => fireEvent.change(await name(), { target: { value: 'a' } }));
        eventDispatcher.off('toast', toast);
        expect(toast.mock.calls[0]![0].detail).toMatchObject({
          type: 'error',
          message: 'disk full',
        });
        expect((await name()).selectedOptions[0]!.label).toBe('Tom');
      });
    });

    test('a search under way shows how far it is, and can be cancelled', async () => {
      viewSettings['ttsRoles'] = { enabled: true, characters: [tom] };
      const speakerSearch = searches({
        chapter: { running: false, onToggle: undefined },
        book: { running: true, status: '1 / 4', onToggle: vi.fn() },
      });
      await open({ speakerSearch });
      expect(screen.getByText('1 / 4')).toBeTruthy();
      const other = screen.getByRole('button', { name: 'Find: Find Speakers in This Chapter' });
      expect((other as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(screen.getByRole('button', { name: 'Cancel: Find Speakers in the Book' }));
      expect(speakerSearch.book.onToggle).toHaveBeenCalledOnce();
    });

    test('a search under way can be cancelled with the last character gone', async () => {
      const speakerSearch = searches({ chapter: { running: true, onToggle: vi.fn() } });
      await open({ speakerSearch });
      fireEvent.click(screen.getByRole('button', { name: /^Cancel/ }));
      expect(speakerSearch.chapter.onToggle).toHaveBeenCalledOnce();
    });

    test('finding who speaks needs no characters: it adds them', async () => {
      const speakerSearch = searches();
      await open({ speakerSearch });
      expect(screen.getByText(/^Adds the people who speak/)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Find: Find Speakers in This Chapter' }));
      expect(speakerSearch.chapter.onToggle).toHaveBeenCalledOnce();
    });

    test('is not offered while the book’s own narration plays', async () => {
      const props = makeProps({ onGetVoices: vi.fn().mockResolvedValue(narrationGroups) });
      props.voiceId = 'media-overlay';
      props.onGetVoiceId.mockReturnValue('media-overlay');
      render(<TTSPlayerSheet {...props} />);
      fireEvent.click(screen.getByLabelText('Voice'));
      await waitFor(() => screen.getByText('Jane Reader'));
      expect(screen.queryByText('Multi-role Narration')).toBeNull();
    });
  });
});
