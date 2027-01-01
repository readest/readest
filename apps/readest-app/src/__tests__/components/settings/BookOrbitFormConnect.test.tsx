// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { md5 } from 'js-md5';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import type { SystemSettings } from '@/types/settings';
import { useSettingsStore } from '@/store/settingsStore';

vi.mock('@tauri-apps/plugin-os', () => ({ type: vi.fn(async () => 'linux') }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: null }),
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));
const server = vi.hoisted(() => ({
  connect: vi.fn(),
  getLibraries: vi.fn(async () => [{ id: 1, name: 'Ebooks' }]),
}));
vi.mock('@/services/bookorbit/BookOrbitClient', () => ({
  BookOrbitClient: vi.fn(function (config: unknown) {
    return { connect: () => server.connect(config) };
  }),
}));
vi.mock('@/services/bookorbit/createClient', () => ({
  createBookOrbitClient: () => ({ getLibraries: server.getLibraries }),
}));

import { eventDispatcher } from '@/utils/event';
import BookOrbitForm from '@/components/settings/integrations/BookOrbitForm';

const settings = {
  bookorbit: {
    enabled: false,
    serverUrl: 'https://books.example.com',
    username: 'alice',
    userkey: '',
    password: '',
    deviceName: 'Readest',
    strategy: 'prompt',
    syncProgress: true,
    syncNotes: true,
    syncStats: true,
    syncBookStates: true,
  },
} as unknown as SystemSettings;

beforeEach(() => {
  useSettingsStore.setState({ settings, saveSettings: vi.fn(async () => {}) } as never);
  server.connect.mockReset().mockResolvedValue({ success: true });
  server.getLibraries.mockClear();
});

afterEach(() => cleanup());

const connect = async (fields: { password: string; apiKey?: string }) => {
  render(<BookOrbitForm onBack={vi.fn()} />);
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: fields.password } });
  if (fields.apiKey !== undefined) {
    fireEvent.change(screen.getByLabelText('API Key (optional)'), {
      target: { value: fields.apiKey },
    });
  }
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
  await waitFor(() => expect(useSettingsStore.getState().settings.bookorbit.userkey).not.toBe(''));
  return useSettingsStore.getState().settings.bookorbit;
};

describe('BookOrbitForm connect', () => {
  // KOReader sync still signs in with the KOReader credentials; the key only
  // replaces the account password the audiobook API used to need (#7508).
  test('keeps an API key in place of the password', async () => {
    const saved = await connect({ password: 'secret', apiKey: '  bok_key  ' });

    expect(saved.apiKey).toBe('bok_key');
    expect(saved.password).toBe('');
    expect(saved.userkey).toBe(md5('secret'));
  });

  // Servers before BookOrbit 3.8 have no API keys: leaving the field empty
  // must store what a connection always stored.
  test('keeps the password when no API key is given', async () => {
    const saved = await connect({ password: 'secret' });

    expect(saved.password).toBe('secret');
    expect(saved.apiKey).toBeFalsy();
  });
});

const saved = () => useSettingsStore.getState().settings.bookorbit;
const connectedAs = (patch: object) =>
  useSettingsStore.setState({
    settings: { bookorbit: { ...settings.bookorbit, enabled: true, ...patch } },
  } as never);
const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
const type = (label: string, value: string) =>
  fireEvent.change(field(label), { target: { value } });
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });

describe('BookOrbitForm with an API key alone (#9384)', () => {
  test('connects without a username and password', async () => {
    render(<BookOrbitForm onBack={vi.fn()} />);
    expect(button('Connect').disabled).toBe(true);
    // The name is left over from an earlier connection; without a password it signs in nowhere.
    type('API Key (optional)', 'bok_key');
    expect(button('Connect').disabled).toBe(false);
    fireEvent.click(button('Connect'));

    await waitFor(() => expect(saved().apiKey).toBe('bok_key'));
    expect(saved()).toMatchObject({ enabled: true, username: '', userkey: '', password: '' });
    expect(button('Disconnect')).toBeTruthy();
  });

  test('shows only what the key can do, and says what needs the login', () => {
    connectedAs({ username: '', apiKey: 'bok_key' });
    render(<BookOrbitForm onBack={vi.fn()} />);

    // Library sync sends and takes the reading status, as the strategy says (#9385).
    for (const label of ['Libraries to Sync', 'Sync Reading Status', 'Sync Strategy']) {
      expect(screen.queryByText(label), label).toBeTruthy();
    }
    for (const label of ['Auto Sync', 'Sync Reading Progress', 'Device Name']) {
      expect(screen.queryByText(label), label).toBeNull();
    }
    expect(screen.getByText(/need a username and password/)).toBeTruthy();
  });
});

describe('BookOrbitForm audiobooks without an ebook (#9995)', () => {
  const label = 'Sync Audiobooks Without an Ebook';

  test('is on until it is turned off, which the next sync follows at once', async () => {
    const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
    connectedAs({ apiKey: 'bok_key', syncLibrary: true });
    render(<BookOrbitForm onBack={vi.fn()} />);
    const toggle = screen.getByRole<HTMLInputElement>('checkbox', { name: label });
    expect(toggle.checked).toBe(true);

    fireEvent.click(toggle);
    await waitFor(() => expect(dispatch).toHaveBeenCalledWith('sync-bookorbit-library', {}));
    expect(saved().syncAudiobooks).toBe(false);
    expect(toggle.checked).toBe(false);

    fireEvent.click(toggle);
    await waitFor(() => expect(saved().syncAudiobooks).toBe(true));
  });

  test('is shown only while the library is synced', () => {
    connectedAs({ apiKey: 'bok_key', syncLibrary: false });
    render(<BookOrbitForm onBack={vi.fn()} />);
    expect(screen.queryByText(label)).toBeNull();
  });
});

describe('BookOrbitForm test connection (#9384)', () => {
  test('checks what was entered without saving it', async () => {
    const toast = vi.spyOn(eventDispatcher, 'dispatch');
    render(<BookOrbitForm onBack={vi.fn()} />);
    type('API Key (optional)', 'bok_key');
    fireEvent.click(button('Test Connection'));

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith('toast', { message: 'Connected', type: 'success' }),
    );
    expect(server.connect).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'bok_key' }));
    expect(saved()).toBe(settings.bookorbit);
    expect(field('API Key (optional)').value).toBe('bok_key');
  });

  test('keeps what was entered when the server refuses it', async () => {
    server.connect.mockResolvedValue({ success: false, message: 'Invalid or expired API key.' });
    const toast = vi.spyOn(eventDispatcher, 'dispatch');
    render(<BookOrbitForm onBack={vi.fn()} />);
    type('API Key (optional)', 'bok_typo');
    fireEvent.click(button('Connect'));

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith('toast', {
        message: 'Failed to connect: Invalid or expired API key.',
        type: 'error',
      }),
    );
    expect(saved()).toBe(settings.bookorbit);
    expect(field('API Key (optional)').value).toBe('bok_typo');
  });
});

describe('BookOrbitForm editing the credentials of a connection (#9384)', () => {
  const connection = {
    userkey: md5('secret'),
    apiKey: 'bok_old',
    syncLibrary: true,
    libraryIds: [1],
    lastLibrarySyncAt: 5,
  };
  const edit = () => {
    render(<BookOrbitForm onBack={vi.fn()} />);
    fireEvent.click(screen.getByText('Credentials'));
  };

  test('replaces the API key and keeps the login and the library sync', async () => {
    connectedAs(connection);
    edit();
    expect(screen.queryByLabelText('Server URL')).toBeNull();
    expect(field('API Key (optional)').value).toBe('bok_old');
    type('API Key (optional)', 'bok_new');
    // A library sync finishes while the server answers.
    server.connect.mockImplementation(async () => {
      connectedAs({ ...connection, lastLibrarySyncAt: 9 });
      return { success: true };
    });
    fireEvent.click(button('Save'));

    await waitFor(() => expect(saved().apiKey).toBe('bok_new'));
    expect(saved()).toEqual({
      ...settings.bookorbit,
      ...connection,
      enabled: true,
      apiKey: 'bok_new',
      lastLibrarySyncAt: 9,
    });
    // Back on the connection, whose library list is read again with the new key.
    expect(button('Disconnect')).toBeTruthy();
    expect(server.getLibraries).toHaveBeenCalledTimes(2);
  });

  test('reads the libraries again when the settings sync brings another server', async () => {
    connectedAs(connection);
    server.getLibraries.mockRejectedValueOnce(new Error('offline'));
    render(<BookOrbitForm onBack={vi.fn()} />);
    await screen.findByText('Failed to load libraries from the server.');

    act(() => connectedAs({ ...connection, serverUrl: 'https://other.example.com' }));
    expect(await screen.findByText('Ebooks')).toBeTruthy();
    expect(server.getLibraries).toHaveBeenCalledTimes(2);
  });

  test('adds the login to a connection that only had a key', async () => {
    connectedAs({ username: '', apiKey: 'bok_old' });
    edit();
    type('Username', 'alice');
    type('Password', 'secret');
    fireEvent.click(button('Save'));

    await waitFor(() => expect(saved().userkey).toBe(md5('secret')));
    expect(saved()).toMatchObject({ username: 'alice', apiKey: 'bok_old', password: '' });
  });

  test('leaves the connection off when it was switched off', async () => {
    connectedAs({ ...connection, enabled: false });
    edit();
    type('API Key (optional)', 'bok_new');
    fireEvent.click(button('Save'));

    await waitFor(() => expect(saved().apiKey).toBe('bok_new'));
    expect(saved().enabled).toBe(false);
  });

  test('stays disconnected when a save finishes after Disconnect', async () => {
    connectedAs(connection);
    let answer!: (result: { success: boolean }) => void;
    server.connect.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    edit();
    type('API Key (optional)', 'bok_new');
    fireEvent.click(button('Save'));
    fireEvent.click(screen.getByText('BookOrbit'));
    fireEvent.click(button('Disconnect'));
    await waitFor(() => expect(saved().apiKey).toBe(''));

    await act(async () => answer({ success: true }));
    expect(saved()).toMatchObject({ enabled: false, userkey: '', apiKey: '' });
  });

  test('closes once the server accepts, so a slow settings write leaves the next edit alone', async () => {
    connectedAs(connection);
    let written!: () => void;
    const write = new Promise<void>((resolve) => (written = resolve));
    useSettingsStore.setState({ saveSettings: () => write } as never);
    edit();
    type('API Key (optional)', 'bok_new');
    fireEvent.click(button('Save'));
    await waitFor(() => expect(saved().apiKey).toBe('bok_new'));
    expect(button('Disconnect')).toBeTruthy();

    fireEvent.click(screen.getByText('Credentials'));
    type('API Key (optional)', 'bok_typo');
    server.connect.mockResolvedValue({ success: false });
    await act(async () => fireEvent.click(button('Save')));
    await act(async () => written());
    expect(field('API Key (optional)').value).toBe('bok_typo');
    expect(button('Save').disabled).toBe(false);
  });

  test('asks for the password when the key it replaced is removed', () => {
    connectedAs(connection);
    edit();
    type('API Key (optional)', '');
    expect(button('Save').disabled).toBe(true);
    type('Password', 'secret');
    expect(button('Save').disabled).toBe(false);
  });
});
