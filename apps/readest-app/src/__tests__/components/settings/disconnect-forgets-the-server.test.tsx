// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Book } from '@/types/book';
import type { SystemSettings } from '@/types/settings';
import { makeBookOrbitAudioFilePath } from '@/services/bookorbit/audiobookId';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';

const { env, removeBookOrbitLibraryBooks, revokeBookOrbitStream, session } = vi.hoisted(() => ({
  env: { envConfig: {}, appService: {} },
  removeBookOrbitLibraryBooks: vi.fn(async () => {}),
  revokeBookOrbitStream: vi.fn(async () => {}),
  session: { getActiveSession: vi.fn(), stopActive: vi.fn(async () => {}) },
}));
vi.mock('@/services/bookorbit/mediaProxy', () => ({ revokeBookOrbitStream }));
vi.mock('@/services/bookorbit/librarySync', () => ({ removeBookOrbitLibraryBooks }));
vi.mock('@/services/tts/TTSSessionManager', () => ({ ttsSessionManager: session }));
vi.mock('@tauri-apps/plugin-os', () => ({ type: vi.fn(async () => 'linux') }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => env }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));

import BookOrbitForm from '@/components/settings/integrations/BookOrbitForm';
import GrimmoryForm from '@/components/settings/integrations/GrimmoryForm';
import KOSyncForm from '@/components/settings/integrations/KOSyncForm';

const connection = {
  enabled: true,
  serverUrl: 'https://books.example.com',
  username: 'alice',
  userkey: 'key',
  password: 'secret',
  deviceName: 'Readest',
  strategy: 'prompt',
  customHeaders: { 'CF-Access-Client-Secret': 'abc' },
  allowSelfSignedCert: false,
};
const settings = {
  bookorbit: connection,
  kosync: { ...connection, checksumMethod: 'binary' },
  grimmory: connection,
} as unknown as SystemSettings;
const saveSettings = vi.fn(async (_envConfig: unknown, _settings: SystemSettings) => {});

beforeEach(() => {
  vi.clearAllMocks();
  // The certificate switch is only in the apps.
  vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'tauri');
  useSettingsStore.setState({ settings, saveSettings } as never);
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

const forms = [
  { name: 'BookOrbit', key: 'bookorbit', Form: BookOrbitForm },
  { name: 'KOReader Sync', key: 'kosync', Form: KOSyncForm },
  { name: 'Grimmory', key: 'grimmory', Form: GrimmoryForm },
] as const;

const disconnect = async (Form: (typeof forms)[number]['Form']) => {
  render(<Form onBack={vi.fn()} />);
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Disconnect' })));
};

// The next server connected here got the headers of the last one (#10135).
describe.each(forms)('Disconnect in $name', ({ key, Form }) => {
  it('forgets the custom headers and the certificate choice', async () => {
    await disconnect(Form);
    const saved = saveSettings.mock.lastCall![1][key];
    expect(saved.enabled).toBe(false);
    expect(saved.customHeaders).toBeUndefined();
    expect(saved.allowSelfSignedCert).toBeUndefined();
    // As before: the address stays for connecting again.
    expect(saved.serverUrl).toBe('https://books.example.com');
  });

  // Also while the change is still being saved, when the form is there already.
  it('leaves neither in the form to connect again', async () => {
    saveSettings.mockReturnValueOnce(new Promise(() => {}));
    await disconnect(Form);
    const headers = screen.getByLabelText<HTMLTextAreaElement>('Custom Headers (optional)');
    expect(headers.value).toBe('');
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: /Self-Signed/ }).checked).toBe(
      true,
    );
  });
});

describe('Disconnect in BookOrbit', () => {
  it('takes the credentials from what plays its audiobooks', async () => {
    await disconnect(BookOrbitForm);
    expect(revokeBookOrbitStream).toHaveBeenCalledTimes(1);
  });

  // The player has a sign-in of its own and keeps sending the position.
  it.each([
    { what: 'stops one of its audiobooks', hash: 'theirs', stopped: [['deleted']] },
    { what: 'stops a book it narrates', hash: 'mine', streams: true, stopped: [['deleted']] },
    { what: 'lets another book play on', hash: 'mine', streams: false, stopped: [] },
  ])('$what', async ({ hash, streams, stopped }) => {
    const library = [
      { hash: 'theirs', format: 'AUDIOBOOK', filePath: makeBookOrbitAudioFilePath(8) },
      { hash: 'mine', format: 'EPUB' },
    ] as unknown as Book[];
    useLibraryStore.setState({ library });
    session.getActiveSession.mockReturnValue({
      bookHash: hash,
      controller: { streamsBookOrbit: streams },
    });
    await disconnect(BookOrbitForm);
    expect(session.stopActive.mock.calls).toEqual(stopped);
  });

  it('stops and takes them back without waiting for the save', async () => {
    saveSettings.mockReturnValueOnce(new Promise(() => {}));
    session.getActiveSession.mockReturnValue({
      bookHash: 'mine',
      controller: { streamsBookOrbit: true },
    });
    await disconnect(BookOrbitForm);
    expect(session.stopActive).toHaveBeenCalledTimes(1);
    expect(revokeBookOrbitStream).toHaveBeenCalledTimes(1);
  });

  // Its books too: a server connected meanwhile must not lose the ones it adds.
  it('takes them back while the player is still closing', async () => {
    session.stopActive.mockReturnValueOnce(new Promise(() => {}));
    session.getActiveSession.mockReturnValue({
      bookHash: 'mine',
      controller: { streamsBookOrbit: true },
    });
    await disconnect(BookOrbitForm);
    expect(revokeBookOrbitStream).toHaveBeenCalledTimes(1);
    expect(removeBookOrbitLibraryBooks).toHaveBeenCalledTimes(1);
  });
});
