// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import type { SystemSettings } from '@/types/settings';
import { useFileSyncStore } from '@/store/fileSyncStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { eventDispatcher } from '@/utils/event';

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({
    envConfig: { getAppService: async () => ({ saveSettings: async () => {} }) },
    appService: null,
  }),
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/utils/settingsSync', () => ({ broadcastGlobalSettings: vi.fn() }));

const keychainError = new Error('OS keychain kept the token');
vi.mock('@/services/sync/providers/gdrive/googleDriveConnect', () => ({
  runGoogleDriveConnect: vi.fn(),
  runGoogleDriveDisconnect: vi.fn(async () => Promise.reject(keychainError)),
}));
vi.mock('@/services/sync/providers/onedrive/onedriveConnect', () => ({
  runOneDriveConnect: vi.fn(),
  runOneDriveDisconnect: vi.fn(async () => Promise.reject(keychainError)),
}));
vi.mock('@/services/sync/providers/dropbox/dropboxConnect', () => ({
  runDropboxConnect: vi.fn(),
  runDropboxDisconnect: vi.fn(async () => Promise.reject(keychainError)),
}));

import GoogleDriveForm from '@/components/settings/integrations/GoogleDriveForm';
import OneDriveForm from '@/components/settings/integrations/OneDriveForm';
import DropboxForm from '@/components/settings/integrations/DropboxForm';

const connected = {
  version: 1,
  googleDrive: { enabled: true, accountLabel: 'reader@example.com' },
  onedrive: { enabled: true, accountLabel: 'reader@example.com' },
  dropbox: { enabled: true, accountLabel: 'reader@example.com' },
} as unknown as SystemSettings;

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  useSettingsStore.setState({ settings: connected } as never);
  useLibraryStore.setState({ library: [], libraryLoaded: true } as never);
  useFileSyncStore.setState({ byKind: {}, activeKind: null, lastErrorByKind: {} });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe.each([
  { name: 'Google Drive', Form: GoogleDriveForm, key: 'googleDrive' as const },
  { name: 'OneDrive', Form: OneDriveForm, key: 'onedrive' as const },
  { name: 'Dropbox', Form: DropboxForm, key: 'dropbox' as const },
])('$name Disconnect when the keychain keeps the token', ({ Form, key }) => {
  test('stays connected and says the disconnect failed', async () => {
    const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
    render(<Form />);

    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));

    await waitFor(() =>
      expect(dispatch).toHaveBeenCalledWith('toast', {
        type: 'error',
        message: 'Failed to disconnect',
      }),
    );
    expect(dispatch).not.toHaveBeenCalledWith('toast', expect.objectContaining({ type: 'info' }));
    expect(useSettingsStore.getState().settings[key]).toEqual(connected[key]);
  });
});
