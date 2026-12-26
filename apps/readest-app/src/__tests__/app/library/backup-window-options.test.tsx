// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  useScreenWakeLock: vi.fn(),
  saveBackupFile: vi.fn(),
  restoreFromBackupZip: vi.fn(),
  selectFiles: vi.fn(),
  flushSettingsPublish: vi.fn(async () => {}),
}));

vi.mock('@/hooks/useScreenWakeLock', () => ({ useScreenWakeLock: mocks.useScreenWakeLock }));
vi.mock('@/services/backupService', () => ({
  saveBackupFile: mocks.saveBackupFile,
  restoreFromBackupZip: mocks.restoreFromBackupZip,
}));
vi.mock('@/services/sync/replicaSettingsSync', () => ({
  flushSettingsPublish: mocks.flushSettingsPublish,
}));
vi.mock('@/hooks/useFileSelector', () => ({
  useFileSelector: () => ({ selectFiles: mocks.selectFiles }),
}));
vi.mock('@/store/libraryStore', () => ({
  useLibraryStore: (select: (s: { setLibrary: () => void }) => unknown) =>
    select({ setLibrary: vi.fn() }),
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, options?: Record<string, string | number>) => {
    if (!options) return key;
    return key.replace(/{{(\w+)}}/g, (_match, name) => String(options[name] ?? ''));
  },
}));

const appService = {
  isMobile: true,
  hasWindow: false,
  isIOSApp: false,
  openFile: vi.fn(async () => new File([], 'backup.zip')),
  loadLibraryBooks: vi.fn(async () => []),
  loadSettings: vi.fn(),
};

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService, envConfig: {} }),
}));

// Preserve the dialog id so the component's getElementById event wiring works.
vi.mock('@/components/Dialog', () => ({
  __esModule: true,
  default: ({
    id,
    title,
    children,
  }: {
    id?: string;
    title?: string;
    children: React.ReactNode;
  }) => (
    <div id={id} role='dialog' aria-label={title}>
      {children}
    </div>
  ),
}));

import { BackupWindow, setBackupDialogVisible } from '@/app/library/components/BackupWindow';
import { useSettingsStore } from '@/store/settingsStore';
import type { SystemSettings } from '@/types/settings';

/**
 * #7752: the backup can leave out the library or the settings. Both are
 * included by default, credentials are not, and credentials only apply to
 * the settings.
 */

const open = async () => {
  render(<BackupWindow onPullLibrary={vi.fn()} />);
  await act(async () => {
    setBackupDialogVisible(true);
  });
};

const checkbox = (name: string) => screen.getByRole('checkbox', { name }) as HTMLInputElement;
const CREDENTIALS =
  'Include account credentials (sync tokens, passwords). The backup file is not encrypted.';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

// Half past midnight is still the day before in UTC: the unit tests run in
// Asia/Tokyo (vitest.config.mts).
const localNov23 = new Date(2026, 10, 23, 0, 30);

describe('BackupWindow backup file name', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('names the backup by the local date', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(localNov23);
    mocks.saveBackupFile.mockResolvedValue(true);
    await open();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create Backup' }));
    });
    expect(mocks.saveBackupFile.mock.lastCall?.[1]).toBe('readest-backup-2026-11-23.zip');
  });
});

describe('BackupWindow backup options (#7752)', () => {
  it('backs up the library and settings without credentials by default', async () => {
    mocks.saveBackupFile.mockResolvedValue(true);
    await open();
    expect(checkbox('Library').checked).toBe(true);
    expect(checkbox('Settings').checked).toBe(true);
    expect(checkbox(CREDENTIALS).checked).toBe(false);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create Backup' }));
    });
    expect(mocks.saveBackupFile.mock.lastCall?.[2]).toEqual({
      includeLibrary: true,
      includeSettings: true,
      includeCredentials: false,
    });
  });

  it('drops credentials along with the settings', async () => {
    mocks.saveBackupFile.mockResolvedValue(true);
    await open();
    fireEvent.click(checkbox(CREDENTIALS));
    fireEvent.click(checkbox('Settings'));
    expect(checkbox(CREDENTIALS).disabled).toBe(true);
    expect(checkbox(CREDENTIALS).checked).toBe(false);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create Backup' }));
    });
    expect(mocks.saveBackupFile.mock.lastCall?.[2]).toEqual({
      includeLibrary: true,
      includeSettings: false,
      includeCredentials: false,
    });
  });

  it('cannot back up with nothing selected', async () => {
    await open();
    fireEvent.click(checkbox('Library'));
    fireEvent.click(checkbox('Settings'));
    expect(screen.getByRole('button', { name: 'Create Backup' })).toHaveProperty('disabled', true);
  });

  it('reports a settings-only restore without book counts', async () => {
    appService.loadSettings.mockResolvedValue({ globalViewSettings: {} } as SystemSettings);
    mocks.selectFiles.mockResolvedValue({ files: [{ path: '/backup.zip' }] });
    mocks.restoreFromBackupZip.mockResolvedValue({
      booksAdded: 0,
      booksUpdated: 0,
      libraryRestored: false,
      settingsRestored: true,
    });
    await open();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Restore from Backup' }));
    });
    expect(await screen.findByText('Settings have been restored.')).toBeTruthy();
    expect(screen.queryByText(/books added/)).toBeNull();
  });

  it.each([
    [2, 'Damaged files left out: 2'],
    [0, null],
  ])('says how many damaged files a restore left out (%i)', async (filesSkipped, text) => {
    mocks.selectFiles.mockResolvedValue({ files: [{ path: '/backup.zip' }] });
    mocks.restoreFromBackupZip.mockResolvedValue({
      booksAdded: 1,
      booksUpdated: 0,
      filesSkipped,
      libraryRestored: true,
      settingsRestored: false,
    });
    await open();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Restore from Backup' }));
    });
    expect(await screen.findByText(/books added/)).toBeTruthy();
    expect(screen.queryByText(/Damaged files/)?.textContent ?? null).toBe(text);
  });

  it('puts the restored settings into the running app', async () => {
    // The restore writes settings.json; without a reload the app keeps the old
    // settings in memory and its next save writes them back over the restore.
    const restored = {
      globalViewSettings: { serifFont: 'Noto Serif' },
    } as unknown as SystemSettings;
    useSettingsStore.setState({ settings: {} as SystemSettings });
    appService.loadSettings.mockResolvedValue(restored);
    mocks.selectFiles.mockResolvedValue({ files: [{ path: '/backup.zip' }] });
    mocks.restoreFromBackupZip.mockResolvedValue({
      booksAdded: 0,
      booksUpdated: 0,
      libraryRestored: false,
      settingsRestored: true,
    });
    await open();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Restore from Backup' }));
    });
    expect(await screen.findByText('Settings have been restored.')).toBeTruthy();
    expect(useSettingsStore.getState().settings).toBe(restored);
  });
});

describe('BackupWindow restored UI language', () => {
  const restoreUILanguage = async (current: string, restored: string) => {
    const applyUILanguage = vi.fn();
    useSettingsStore.setState({
      settings: { globalViewSettings: { uiLanguage: current } } as unknown as SystemSettings,
      applyUILanguage,
    });
    appService.loadSettings.mockResolvedValue({
      globalViewSettings: { uiLanguage: restored },
    } as unknown as SystemSettings);
    mocks.selectFiles.mockResolvedValue({ files: [{ path: '/backup.zip' }] });
    mocks.restoreFromBackupZip.mockResolvedValue({
      booksAdded: 0,
      booksUpdated: 0,
      libraryRestored: false,
      settingsRestored: true,
    });
    await open();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Restore from Backup' }));
    });
    expect(await screen.findByText('Settings have been restored.')).toBeTruthy();
    return applyUILanguage;
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('switches the app to the restored UI language', async () => {
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
    const applyUILanguage = await restoreUILanguage('en', 'es');
    expect(applyUILanguage).toHaveBeenCalledWith('es');
    expect(reload).not.toHaveBeenCalled();
  });

  it('leaves the UI language alone when the backup has the same one', async () => {
    const applyUILanguage = await restoreUILanguage('en', 'en');
    expect(applyUILanguage).not.toHaveBeenCalled();
  });

  it('reloads when the restored UI language flips the text direction', async () => {
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
    const applyUILanguage = await restoreUILanguage('en', 'ar');
    expect(applyUILanguage).toHaveBeenCalledWith('ar');
    expect(reload).toHaveBeenCalledOnce();
  });

  it('pushes the restored settings to the cloud before that reload', async () => {
    const order: string[] = [];
    mocks.flushSettingsPublish.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      order.push('pushed');
    });
    vi.spyOn(window.location, 'reload').mockImplementation(() => {
      order.push('reload');
    });
    await restoreUILanguage('en', 'ar');
    await vi.waitFor(() => expect(order).toContain('reload'));
    expect(order).toEqual(['pushed', 'reload']);
  });
});

describe('BackupWindow restored e-ink mode', () => {
  const restoreEink = async (current: boolean, restored: boolean) => {
    document.documentElement.setAttribute('data-eink', String(current));
    document.body.classList.toggle('no-transitions', current);
    useSettingsStore.setState({
      settings: { globalViewSettings: { isEink: current } } as unknown as SystemSettings,
    });
    appService.loadSettings.mockResolvedValue({
      globalViewSettings: { isEink: restored },
    } as unknown as SystemSettings);
    mocks.selectFiles.mockResolvedValue({ files: [{ path: '/backup.zip' }] });
    mocks.restoreFromBackupZip.mockResolvedValue({
      booksAdded: 0,
      booksUpdated: 0,
      libraryRestored: false,
      settingsRestored: true,
    });
    await open();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Restore from Backup' }));
    });
    expect(await screen.findByText('Settings have been restored.')).toBeTruthy();
  };

  it('turns on e-ink mode restored from the backup', async () => {
    await restoreEink(false, true);
    expect(document.documentElement.getAttribute('data-eink')).toBe('true');
    expect(document.body.classList.contains('no-transitions')).toBe(true);
  });

  it('turns off e-ink mode when the backup has it off', async () => {
    await restoreEink(true, false);
    expect(document.documentElement.getAttribute('data-eink')).toBe('false');
    expect(document.body.classList.contains('no-transitions')).toBe(false);
  });
});
