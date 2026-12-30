// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import type { SystemSettings } from '@/types/settings';
import { useSettingsStore } from '@/store/settingsStore';

vi.mock('@tauri-apps/plugin-os', () => ({ type: vi.fn(async () => 'linux') }));
// The same objects on every render, as in the app: the pending save hangs on them.
const env = vi.hoisted(() => ({ envConfig: {}, appService: null }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => env }));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));
vi.mock('@/services/bookorbit/createClient', () => ({
  createBookOrbitClient: () => ({ getLibraries: async () => [] }),
}));

import BookOrbitForm from '@/components/settings/integrations/BookOrbitForm';
import KOSyncForm from '@/components/settings/integrations/KOSyncForm';

const connection = {
  enabled: true,
  serverUrl: 'https://books.example.com',
  username: 'alice',
  userkey: 'key',
  password: 'secret',
  deviceName: 'Readest',
  strategy: 'prompt',
};
const settings = {
  bookorbit: { ...connection, apiKey: 'bok_key', syncLibrary: true },
  kosync: { ...connection, checksumMethod: 'binary' },
} as unknown as SystemSettings;

const saveSettings = vi.fn(async (_envConfig: unknown, _settings: SystemSettings) => {});

beforeEach(() => {
  vi.useFakeTimers();
  saveSettings.mockClear();
  useSettingsStore.setState({ settings, saveSettings } as never);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const forms = [
  { name: 'BookOrbit', key: 'bookorbit', Form: BookOrbitForm, off: { userkey: '', apiKey: '' } },
  { name: 'KOReader', key: 'kosync', Form: KOSyncForm, off: { userkey: '' } },
] as const;

const edits = [
  {
    what: 'the device name',
    edit: () =>
      fireEvent.change(screen.getByDisplayValue('Readest'), { target: { value: 'Desk' } }),
    kept: { deviceName: 'Desk' },
    afterDisconnect: { deviceName: 'Desk' },
  },
  {
    what: 'the custom headers',
    edit: () =>
      fireEvent.change(screen.getByLabelText('Custom Headers (optional)'), {
        target: { value: 'X-Token: abc' },
      }),
    kept: { customHeaders: { 'X-Token': 'abc' } },
    // They belong to the server that was disconnected (#10135).
    afterDisconnect: { customHeaders: undefined },
  },
];

// The device name and the custom headers are saved half a second after the last key.
describe.each(forms)('$name settings changed while an edit waits to be saved', (form) => {
  const { key, Form, off } = form;

  test.each(edits)('stays disconnected after editing $what', async ({ edit, afterDisconnect }) => {
    render(<Form onBack={vi.fn()} />);
    edit();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Disconnect' })));
    await act(async () => vi.advanceTimersByTimeAsync(1000));

    const expected = { ...off, ...afterDisconnect, enabled: false };
    expect(useSettingsStore.getState().settings[key]).toMatchObject(expected);
    expect(saveSettings.mock.lastCall![1][key]).toMatchObject(expected);
  });

  test.each(edits)('keeps a strategy chosen after editing $what', async ({ edit, kept }) => {
    render(<Form onBack={vi.fn()} />);
    edit();
    const strategy = screen.getByRole('combobox', { name: 'Sync Strategy' });
    await act(async () => fireEvent.change(strategy, { target: { value: 'send' } }));
    await act(async () => vi.advanceTimersByTimeAsync(1000));

    expect(useSettingsStore.getState().settings[key]).toMatchObject({ ...kept, strategy: 'send' });
  });
});
