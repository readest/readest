// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { SystemSettings } from '@/types/settings';
import { useSettingsStore } from '@/store/settingsStore';

const h = vi.hoisted(() => ({
  getMe: vi.fn(),
  saveSettings: vi.fn(async () => {}),
  dispatch: vi.fn(),
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({
    envConfig: { getAppService: async () => ({ saveSettings: h.saveSettings }) },
  }),
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));
vi.mock('@/utils/settingsSync', () => ({ broadcastGlobalSettings: vi.fn() }));
vi.mock('@/utils/event', () => ({ eventDispatcher: { dispatch: h.dispatch } }));
vi.mock('@/services/neodb', async (original) => {
  const actual = await original<typeof import('@/services/neodb')>();
  return {
    ...actual,
    NeoDBClient: class {
      getMe() {
        return h.getMe();
      }
    },
  };
});

import NeoDBForm from '@/components/settings/integrations/NeoDBForm';
import { DEFAULT_NEODB_SETTINGS } from '@/services/constants';

beforeEach(() => {
  vi.clearAllMocks();
  useSettingsStore.setState({
    settings: {
      neodb: DEFAULT_NEODB_SETTINGS,
      obsidian: { enabled: true, folder: 'Old' },
    } as unknown as SystemSettings,
  } as never);
});

afterEach(cleanup);

test('a connection that lands late keeps the settings changed while it waited', async () => {
  let answer!: (me: { username: string }) => void;
  h.getMe.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
  render(<NeoDBForm onBack={vi.fn()} />);
  fireEvent.change(screen.getByLabelText('Access Token'), { target: { value: 'tok' } });
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
  await waitFor(() => expect(h.getMe).toHaveBeenCalled());

  // A desktop OAuth consent can take minutes; the reader may change other settings meanwhile.
  act(() => {
    const { settings } = useSettingsStore.getState();
    useSettingsStore.setState({
      settings: { ...settings, obsidian: { ...settings.obsidian, folder: 'New' } },
    } as never);
  });
  await act(async () => answer({ username: 'reader' }));

  const { settings } = useSettingsStore.getState();
  expect(settings.neodb).toMatchObject({ enabled: true, accessToken: 'tok', username: 'reader' });
  expect(settings.obsidian.folder).toBe('New');
});
