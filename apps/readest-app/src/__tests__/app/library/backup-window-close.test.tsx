// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  restoreFromBackupZip: vi.fn(),
}));

vi.mock('@/hooks/useScreenWakeLock', () => ({ useScreenWakeLock: vi.fn() }));
vi.mock('@/services/backupService', () => ({
  saveBackupFile: vi.fn(),
  restoreFromBackupZip: mocks.restoreFromBackupZip,
}));
vi.mock('@/hooks/useFileSelector', () => ({
  useFileSelector: () => ({
    selectFiles: async () => ({ files: [{ path: '/backup.zip' }] }),
  }),
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/context/EnvContext', () => {
  const appService = {
    isMobile: false,
    openFile: async () => new File([], 'backup.zip'),
    loadLibraryBooks: async () => [],
  };
  return { useEnv: () => ({ appService, envConfig: {} }) };
});

import { BackupWindow, setBackupDialogVisible } from '@/app/library/components/BackupWindow';
import { eventDispatcher } from '@/utils/event';

const pressEscape = () => fireEvent.keyDown(window, { key: 'Escape' });
const pressBack = () =>
  act(() => {
    eventDispatcher.dispatchSync('native-key-down', { keyName: 'Back' });
  });

afterEach(cleanup);

// The real Dialog binds its key listeners once per open, while the window is
// still idle (#9543).
describe('BackupWindow while a restore runs', () => {
  it.each([
    ['Escape', pressEscape],
    ['Back', pressBack],
  ])('stays open on %s, and closes once it is done', async (_name, press) => {
    let finish!: (result: { booksAdded: number; booksUpdated: number }) => void;
    mocks.restoreFromBackupZip.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    render(<BackupWindow onPullLibrary={vi.fn()} />);
    await act(async () => setBackupDialogVisible(true));
    fireEvent.click(await screen.findByText('Restore from Backup'));
    await screen.findByText('Restoring library...');

    press();
    expect(document.querySelector('#backup_window')!.hasAttribute('open')).toBe(true);
    expect(screen.queryByText('Restoring library...')).not.toBeNull();

    await act(async () => finish({ booksAdded: 0, booksUpdated: 0 }));
    press();
    expect(document.querySelector('#backup_window')!.hasAttribute('open')).toBe(false);
  });
});
