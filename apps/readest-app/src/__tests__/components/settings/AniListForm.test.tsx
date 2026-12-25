// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { SystemSettings } from '@/types/settings';

const h = vi.hoisted(() => ({
  available: vi.fn(async () => {}),
  signIn: vi.fn(),
  getUsername: vi.fn(async () => 'reader'),
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: { getAppService: async () => ({ saveSettings: async () => {} }) } }),
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, values?: Record<string, string>) =>
    key.replace(/{{(\w+)}}/g, (_, name) => String(values?.[name])),
}));
vi.mock('@/utils/settingsSync', () => ({ broadcastGlobalSettings: vi.fn() }));
vi.mock('@/services/environment', async (original) => ({
  ...(await original<typeof import('@/services/environment')>()),
  isWebAppPlatform: () => false,
}));
vi.mock('@/services/anilist/AniListClient', () => ({
  assertAniListAvailable: h.available,
  AniListClient: class {
    getUsername = h.getUsername;
  },
}));
vi.mock('@/services/anilist/anilistOAuth', () => ({ signInToAniList: h.signIn }));

import AniListForm from '@/components/settings/integrations/AniListForm';
import { DEFAULT_ANILIST_SETTINGS } from '@/services/constants';
import { useSettingsStore } from '@/store/settingsStore';
import { eventDispatcher } from '@/utils/event';

const stored = () => useSettingsStore.getState().settings.anilist;
const link = { mediaId: 30642, title: 'Vinland Saga', progress: 6 };
const toast = vi.fn();

beforeEach(() => {
  useSettingsStore.setState({
    settings: {
      anilist: { ...DEFAULT_ANILIST_SETTINGS, series: { 'Vinland Saga': link } },
    } as unknown as SystemSettings,
  });
  eventDispatcher.on('toast', toast);
});
afterEach(() => {
  cleanup();
  eventDispatcher.off('toast', toast);
  vi.clearAllMocks();
});

test('signs in, keeps earlier links and forgets everything on Disconnect', async () => {
  h.signIn.mockResolvedValue('token');
  render(<AniListForm onBack={vi.fn()} />);
  await act(async () => void fireEvent.click(screen.getByText('Sign In')));
  expect(stored()).toMatchObject({ enabled: true, accessToken: 'token', username: 'reader' });
  expect(stored().series['Vinland Saga']).toEqual({ ...link, progress: 0 });
  expect(screen.getByText('Connected to AniList as reader. Last synced Never.')).toBeTruthy();

  await act(async () => void fireEvent.click(screen.getByRole('checkbox')));
  expect(stored()).toMatchObject({ enabled: false, accessToken: 'token' });
  await act(async () => void fireEvent.click(screen.getByText('Disconnect')));
  expect(stored()).toEqual(DEFAULT_ANILIST_SETTINGS);
});

test('opens no sign-in page while AniList support is turned off', async () => {
  h.available.mockRejectedValueOnce(new Error('AniList support is turned off for now.'));
  render(<AniListForm onBack={vi.fn()} />);
  await act(async () => void fireEvent.click(screen.getByText('Sign In')));
  expect(h.signIn).not.toHaveBeenCalled();
  expect(toast.mock.calls[0]![0].detail.message).toContain('turned off');
  expect((screen.getByText('Sign In') as HTMLButtonElement).disabled).toBe(false);
});
