// @vitest-environment happy-dom
import React from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/hooks/useResponsiveSize', () => ({
  useResponsiveSize: (size: number) => size,
  useDefaultIconSize: () => 24,
}));
vi.mock('@/components/Dialog', () => ({
  default: ({ isOpen, children }: { isOpen: boolean; children: React.ReactNode }) =>
    isOpen ? <div role='dialog'>{children}</div> : null,
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({ getViewSettings: () => ({}), setViewSettings: vi.fn() }),
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: { hasHaptics: false } }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    settings: { globalViewSettings: { ttsRate: 1.0, ttsSentenceGap: 0.15 } },
  }),
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookData: () => ({ book: { title: 'Test', coverImageUrl: null } }),
}));
vi.mock('@/store/readerProgressStore', () => ({
  useBookProgress: () => ({ sectionLabel: 'Chapter 1' }),
  getBookProgress: () => null,
}));
vi.mock('@/services/tts/voicePreview', () => ({
  canPreviewEngine: () => false,
  primeVoicePreview: vi.fn(),
  suspendReadingForPreview: vi.fn().mockResolvedValue(false),
  playVoicePreview: vi.fn(),
  READEST_TTS_ENGINE: 'readest-tts',
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u' } }) }));
vi.mock('@/hooks/useQuotaStats', () => ({
  useQuotaStats: () => ({ userProfilePlan: 'pro', customizationPurchased: false }),
}));
vi.mock('@/hooks/useAppRouter', () => ({
  useAppRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}));
vi.mock('@/app/reader/components/tts/TTSChaptersView', () => ({
  default: () => <div>chapters</div>,
}));

const { setRolesDialogVisible } = vi.hoisted(() => ({ setRolesDialogVisible: vi.fn() }));
vi.mock('@/app/reader/components/roles/RolesDialog', () => ({ setRolesDialogVisible }));

const roleState = vi.hoisted(() => ({ enabled: false }));
vi.mock('@/store/ttsRoleStore', () => ({
  roleVoiceSignature: () => '',
  useTTSRoleStore: (
    selector?: (value: {
      bookConfig: { enabled?: boolean };
      globalConfig: { tables?: unknown[] };
    }) => unknown,
  ) => {
    const state = {
      bookConfig: roleState.enabled ? { enabled: true } : {},
      globalConfig: {},
    };
    return selector ? selector(state) : state;
  },
  isBookRoleEnabled: (state: { bookConfig: { enabled?: boolean } }) =>
    state.bookConfig.enabled === true,
}));

import TTSPlayerSheet from '@/app/reader/components/tts/TTSPlayerSheet';

const makeProps = (overrides: Record<string, unknown> = {}) => ({
  bookKey: 'b1',
  isOpen: true,
  ttsLang: 'en',
  isPlaying: false,
  hasTimeline: true,
  audioTransport: false,
  timeoutOption: 0,
  timeoutTimestamp: 0,
  chapterRemainingSec: null,
  onClose: vi.fn(),
  onTogglePlay: vi.fn(),
  onBackward: vi.fn(),
  onForward: vi.fn(),
  loopState: 'off' as const,
  onToggleLoop: vi.fn(),
  onGetLyricLoopRange: vi.fn().mockReturnValue(null),
  onSetRate: vi.fn(),
  clientsReady: true,
  onGetVoices: vi.fn().mockResolvedValue([]),
  onSetVoice: vi.fn(),
  onGetVoiceId: vi.fn().mockReturnValue(''),
  voiceId: '',
  onSelectTimeout: vi.fn(),
  onSeek: vi.fn().mockResolvedValue(undefined),
  onSeekRelative: vi.fn().mockResolvedValue(undefined),
  onSeekPreview: vi.fn(),
  onGetPlaybackInfo: vi.fn().mockReturnValue({ position: 0, duration: 100, measuredFraction: 0 }),
  supportsLyrics: false,
  buffering: false,
  onGetLyrics: vi.fn().mockResolvedValue(null),
  onGetActiveIndex: vi.fn().mockReturnValue(-1),
  onGetLyricPage: vi.fn().mockResolvedValue(null),
  onPlayFromLyric: vi.fn().mockResolvedValue(undefined),
  downloads: {
    supported: false,
    engine: null,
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
  activeSectionIndex: null,
  supportsNarrationTimeSkip: false,
  ...overrides,
});

describe('TTSPlayerSheet multi-role entry', () => {
  beforeEach(() => {
    roleState.enabled = false;
    setRolesDialogVisible.mockClear();
  });
  afterEach(() => cleanup());

  test('puts Multi-role between Voice and Sleep Timer and opens the roles dialog', () => {
    const props = makeProps();
    render(<TTSPlayerSheet {...props} />);

    const button = screen.getByLabelText('Multi-role Narration');
    expect(button.previousElementSibling?.getAttribute('aria-label')).toBe('Voice');
    expect(button.nextElementSibling?.getAttribute('aria-label')).toBe('Sleep Timer');

    fireEvent.click(button);
    expect(props.onClose).toHaveBeenCalled();
    expect(setRolesDialogVisible).toHaveBeenCalledWith(true, true);
  });

  test('keeps the multi-role button without lyrics (Web TTS)', () => {
    render(<TTSPlayerSheet {...makeProps()} />);
    expect(screen.getByLabelText('Multi-role Narration')).toBeTruthy();
  });

  test('hides the voice button while the book has multi-role reading on', () => {
    roleState.enabled = true;
    render(<TTSPlayerSheet {...makeProps({ supportsLyrics: true })} />);

    expect(screen.queryByLabelText('Voice')).toBeNull();
    const button = screen.getByLabelText('Multi-role Narration');
    expect(button.previousElementSibling?.getAttribute('aria-label')).toBe('Speed');
    expect(button.nextElementSibling?.getAttribute('aria-label')).toBe('Sleep Timer');
  });

  test('keeps the button off while the book recording speaks', async () => {
    const narrationGroups = [
      {
        id: 'media-overlay',
        name: 'Narration',
        voices: [{ id: 'media-overlay', name: 'Book Narration', lang: 'en' }],
      },
    ];
    render(
      <TTSPlayerSheet
        {...makeProps({
          onGetVoices: vi.fn().mockResolvedValue(narrationGroups),
          onGetVoiceId: vi.fn().mockReturnValue('media-overlay'),
          onGetEngineName: vi.fn().mockReturnValue('media-overlay'),
        })}
      />,
    );
    await waitFor(() => {
      expect(screen.queryByLabelText('Multi-role Narration')).toBeNull();
    });
  });
});
