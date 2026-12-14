// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import type { SystemSettings } from '@/types/settings';
import { useSettingsStore } from '@/store/settingsStore';
import { eventDispatcher } from '@/utils/event';

const mockGetLibraries = vi.hoisted(() => vi.fn());
const mockSyncBookOrbitLibrary = vi.hoisted(() => vi.fn());
const mockRemoveBookOrbitLibraryBooks = vi.hoisted(() => vi.fn());
const mockCancelBookOrbitLibrarySync = vi.hoisted(() => vi.fn());
const mockAppService = vi.hoisted(() => ({ saveLibraryBooks: vi.fn(), saveSettings: vi.fn() }));

vi.mock('@tauri-apps/plugin-os', () => ({ type: vi.fn(async () => 'linux') }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: mockAppService }),
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, opts?: Record<string, unknown>) =>
    opts?.['count'] !== undefined ? key.replace('{{count}}', String(opts['count'])) : key,
}));
vi.mock('@/services/bookorbit/createClient', () => ({
  createBookOrbitClient: () => ({ getLibraries: mockGetLibraries }),
}));
vi.mock('@/services/bookorbit/librarySync', () => ({
  syncBookOrbitLibrary: (...args: unknown[]) => mockSyncBookOrbitLibrary(...args),
  removeBookOrbitLibraryBooks: (...args: unknown[]) => mockRemoveBookOrbitLibraryBooks(...args),
  cancelBookOrbitLibrarySync: (...args: unknown[]) => mockCancelBookOrbitLibrarySync(...args),
}));

import BookOrbitForm from '@/components/settings/integrations/BookOrbitForm';

const makeSettings = (overrides: Record<string, unknown> = {}) =>
  ({
    bookorbit: {
      enabled: true,
      serverUrl: 'https://books.example.com',
      username: 'alice',
      userkey: 'uk',
      password: 'secret',
      apiKey: '',
      deviceName: 'Readest',
      strategy: 'prompt',
      syncProgress: true,
      syncNotes: true,
      syncStats: true,
      syncBookStates: true,
      syncLibrary: true,
      ...overrides,
    },
  }) as unknown as SystemSettings;

beforeEach(() => {
  mockGetLibraries.mockReset();
  mockSyncBookOrbitLibrary.mockReset().mockResolvedValue(3);
  mockRemoveBookOrbitLibraryBooks.mockReset().mockResolvedValue(undefined);
  mockCancelBookOrbitLibrarySync.mockReset();
  useSettingsStore.setState({
    settings: makeSettings(),
    saveSettings: vi.fn(async () => {}),
  } as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('BookOrbitForm library sync controls', () => {
  test('loads libraries, allows deselecting all into libraryIds: [], and triggers Sync Now', async () => {
    mockGetLibraries.mockResolvedValue([{ id: 1, name: 'Main', bookCount: 12 }]);
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');

    render(<BookOrbitForm onBack={vi.fn()} />);

    const libCheckbox = await screen.findByLabelText('Main (12)');
    expect((libCheckbox as HTMLInputElement).checked).toBe(true);

    fireEvent.click(libCheckbox);
    await waitFor(() =>
      expect(useSettingsStore.getState().settings.bookorbit.libraryIds).toEqual([]),
    );

    const syncBtn = screen.getByRole('button', { name: 'Sync Now' });
    fireEvent.click(syncBtn);
    await waitFor(() => {
      expect(mockSyncBookOrbitLibrary).toHaveBeenCalledWith(mockAppService);
      expect(dispatchSpy).toHaveBeenCalledWith(
        'toast',
        expect.objectContaining({ message: '3 book(s) synced', type: 'info' }),
      );
    });
  });

  test('shows Retry button on library fetch error and empty state when 0 libraries returned', async () => {
    mockGetLibraries.mockRejectedValueOnce(new Error('Network down'));
    mockGetLibraries.mockResolvedValueOnce([]);

    render(<BookOrbitForm onBack={vi.fn()} />);

    expect(await screen.findByText('Failed to load libraries from the server.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('No libraries found on this server.')).toBeTruthy();
  });

  test('clears settings before detaching downloaded books on Disconnect', async () => {
    mockGetLibraries.mockResolvedValue([]);
    const callOrder: string[] = [];
    const saveSettings = vi.fn(async () => {
      callOrder.push('saveSettings');
    });
    mockRemoveBookOrbitLibraryBooks.mockImplementation(async () => {
      callOrder.push('removeBookOrbitLibraryBooks');
    });
    useSettingsStore.setState({ settings: makeSettings(), saveSettings } as never);

    render(<BookOrbitForm onBack={vi.fn()} />);
    await screen.findByText('No libraries found on this server.');

    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));

    await waitFor(() => expect(mockRemoveBookOrbitLibraryBooks).toHaveBeenCalledTimes(1));
    expect(mockCancelBookOrbitLibrarySync).toHaveBeenCalledTimes(1);
    expect(callOrder).toEqual(['saveSettings', 'removeBookOrbitLibraryBooks']);
    expect(mockRemoveBookOrbitLibraryBooks).toHaveBeenCalledWith(mockAppService, {
      detachDownloaded: true,
    });
    expect(useSettingsStore.getState().settings.bookorbit.syncLibrary).toBe(false);
    expect(useSettingsStore.getState().settings.bookorbit.userkey).toBe('');
  });

  test('toggling Sync Library to Bookshelf off removes books and toggling on dispatches sync', async () => {
    mockGetLibraries.mockResolvedValue([{ id: 1, name: 'Main', bookCount: 5 }]);
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');

    render(<BookOrbitForm onBack={vi.fn()} />);
    await screen.findByLabelText('Main (5)');

    const syncToggle = screen.getByLabelText('Sync Library to Bookshelf');
    fireEvent.click(syncToggle);

    await waitFor(() => expect(mockRemoveBookOrbitLibraryBooks).toHaveBeenCalledTimes(1));
    expect(mockCancelBookOrbitLibrarySync).toHaveBeenCalledTimes(1);
    expect(mockRemoveBookOrbitLibraryBooks).toHaveBeenCalledWith(mockAppService, {
      detachDownloaded: false,
    });

    fireEvent.click(syncToggle);
    await waitFor(() => expect(dispatchSpy).toHaveBeenCalledWith('sync-bookorbit-library'));
  });

  test('re-selecting all libraries resets libraryIds to undefined and Sync Now error shows error toast', async () => {
    mockGetLibraries.mockResolvedValue([{ id: 1, name: 'Main', bookCount: 5 }]);
    mockSyncBookOrbitLibrary.mockRejectedValueOnce(new Error('Server timeout'));
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');

    render(<BookOrbitForm onBack={vi.fn()} />);
    const libCheckbox = await screen.findByLabelText('Main (5)');

    fireEvent.click(libCheckbox);
    await waitFor(() =>
      expect(useSettingsStore.getState().settings.bookorbit.libraryIds).toEqual([]),
    );

    fireEvent.click(libCheckbox);
    await waitFor(() =>
      expect(useSettingsStore.getState().settings.bookorbit.libraryIds).toBeUndefined(),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Sync Now' }));
    await waitFor(() =>
      expect(dispatchSpy).toHaveBeenCalledWith(
        'toast',
        expect.objectContaining({ message: 'Sync failed: Connection error', type: 'error' }),
      ),
    );
  });

  test('suppresses completion toast if libraryIds change while Sync Now is in flight and disables Sync Now without REST credentials', async () => {
    mockGetLibraries.mockResolvedValue([{ id: 1, name: 'Main', bookCount: 5 }]);
    let resolveSync!: (n: number) => void;
    mockSyncBookOrbitLibrary.mockReturnValueOnce(
      new Promise<number>((r) => {
        resolveSync = r;
      }),
    );
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');

    render(<BookOrbitForm onBack={vi.fn()} />);
    await screen.findByLabelText('Main (5)');

    fireEvent.click(screen.getByRole('button', { name: 'Sync Now' }));
    useSettingsStore.setState((s) => ({
      settings: {
        ...s.settings,
        bookorbit: { ...s.settings.bookorbit, libraryIds: [1] },
      },
    }));
    resolveSync(3);

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Sync Now' })).not.toHaveProperty('disabled', true),
    );
    expect(dispatchSpy).not.toHaveBeenCalledWith('toast', expect.anything());

    // Without REST credentials, warning banner is shown and Sync Now is disabled
    useSettingsStore.setState((s) => ({
      settings: {
        ...s.settings,
        bookorbit: { ...s.settings.bookorbit, username: '', password: '' },
      },
    }));
    await waitFor(() => {
      expect(
        screen.getByText(
          'Reconnect with your BookOrbit password or an API key to sync your library into the bookshelf.',
        ),
      ).toBeTruthy();
      expect((screen.getByRole('button', { name: 'Sync Now' }) as HTMLButtonElement).disabled).toBe(
        true,
      );
    });
  });

  test('disables Sync Now when bookorbit.enabled is false and suppresses stale toast on Disconnect', async () => {
    mockGetLibraries.mockResolvedValue([{ id: 1, name: 'Main', bookCount: 5 }]);
    useSettingsStore.setState((s) => ({
      settings: {
        ...s.settings,
        bookorbit: { ...s.settings.bookorbit, enabled: false },
      },
    }));

    const { rerender } = render(<BookOrbitForm onBack={vi.fn()} />);
    await screen.findByLabelText('Main (5)');
    expect((screen.getByRole('button', { name: 'Sync Now' }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    useSettingsStore.setState((s) => ({
      settings: {
        ...s.settings,
        bookorbit: { ...s.settings.bookorbit, enabled: true },
      },
    }));
    rerender(<BookOrbitForm onBack={vi.fn()} />);

    let resolveSync!: (n: number) => void;
    mockSyncBookOrbitLibrary.mockReturnValueOnce(
      new Promise<number>((r) => {
        resolveSync = r;
      }),
    );
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');

    fireEvent.click(screen.getByRole('button', { name: 'Sync Now' }));
    await waitFor(() => {
      expect((screen.getByLabelText('Main (5)') as HTMLInputElement).disabled).toBe(true);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    resolveSync(4);

    await waitFor(() => expect(mockRemoveBookOrbitLibraryBooks).toHaveBeenCalled());
    expect(dispatchSpy).not.toHaveBeenCalledWith(
      'toast',
      expect.objectContaining({ message: '4 book(s) synced' }),
    );
  });

  test('suppresses Sync failed error toast when in-flight Sync Now rejects after Disconnect', async () => {
    mockGetLibraries.mockResolvedValue([{ id: 1, name: 'Main', bookCount: 5 }]);
    render(<BookOrbitForm onBack={vi.fn()} />);
    await screen.findByLabelText('Main (5)');

    let rejectSync!: (err: Error) => void;
    mockSyncBookOrbitLibrary.mockReturnValueOnce(
      new Promise<number>((_, rej) => {
        rejectSync = rej;
      }),
    );
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');

    fireEvent.click(screen.getByRole('button', { name: 'Sync Now' }));
    await waitFor(() => {
      expect((screen.getByLabelText('Main (5)') as HTMLInputElement).disabled).toBe(true);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    rejectSync(new Error('aborted'));

    await waitFor(() => expect(mockRemoveBookOrbitLibraryBooks).toHaveBeenCalled());
    expect(dispatchSpy).not.toHaveBeenCalledWith(
      'toast',
      expect.objectContaining({ type: 'error' }),
    );
  });

  test('dispatches an error toast when connecting with an invalid serverUrl', async () => {
    useSettingsStore.setState((s) => ({
      settings: {
        ...s.settings,
        bookorbit: { ...s.settings.bookorbit, serverUrl: '', userkey: '' },
      },
    }));
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatch');
    render(<BookOrbitForm onBack={vi.fn()} />);

    const urlInput = screen.getByPlaceholderText('https://books.example.com');
    const passwordInput = screen.getByPlaceholderText('Your Password');
    fireEvent.change(urlInput, { target: { value: 'not-a-valid-url' } });
    fireEvent.change(passwordInput, { target: { value: 'secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));

    await waitFor(() => {
      expect(dispatchSpy).toHaveBeenCalledWith('toast', expect.objectContaining({ type: 'error' }));
    });
  });
});
