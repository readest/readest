// @vitest-environment happy-dom
import { cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import StorageManager from '@/app/user/components/StorageManager';
import type { ListFilesParams } from '@/libs/storage';
import { eventDispatcher } from '@/utils/event';

const h = vi.hoisted(() => ({
  listFiles: vi.fn(),
  getStorageStats: vi.fn(),
  purgeFiles: vi.fn(),
  appService: { saveLibraryBooks: vi.fn() },
  // Stable identity: the real useTranslation memoizes, and StorageManager's
  // loaders depend on it.
  translate: (value: string, params?: Record<string, string | number>) =>
    Object.entries(params ?? {}).reduce(
      (result: string, [key, replacement]) => result.replace(`{{${key}}}`, String(replacement)),
      value,
    ),
}));

vi.mock('@/libs/storage', () => ({
  listFiles: h.listFiles,
  getStorageStats: h.getStorageStats,
  purgeFiles: h.purgeFiles,
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => h.translate,
}));

vi.mock('@/hooks/useLibrary', () => ({
  useLibrary: () => ({ libraryLoaded: true }),
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: h.appService, envConfig: {} }),
}));

vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 } }),
}));

vi.mock('@/store/libraryStore', () => ({
  useLibraryStore: { getState: () => ({ library: [], setLibrary: vi.fn() }) },
}));

const searchParams = () =>
  h.listFiles.mock.calls.map((call) => (call[0] as ListFilesParams).search);

describe('StorageManager search', () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    h.listFiles.mockReset();
    h.listFiles.mockResolvedValue({ files: [], totalPages: 1 });
    h.getStorageStats.mockReset();
    h.getStorageStats.mockResolvedValue({
      totalFiles: 0,
      totalSize: 0,
      quota: 100,
      usagePercentage: 0,
    });
  });

  it('does not search while the user is still typing', async () => {
    render(<StorageManager />);
    await waitFor(() => expect(h.listFiles).toHaveBeenCalledTimes(1));

    const input = screen.getByPlaceholderText('Search files...');
    fireEvent.change(input, { target: { value: '中文' } });

    await new Promise((resolve) => setTimeout(resolve, 1200));

    expect(h.listFiles).toHaveBeenCalledTimes(1);
    expect(searchParams()).toEqual([undefined]);
  });

  it('searches when the search button is pressed', async () => {
    render(<StorageManager />);
    await waitFor(() => expect(h.listFiles).toHaveBeenCalledTimes(1));

    const input = screen.getByPlaceholderText('Search files...');
    fireEvent.change(input, { target: { value: ' novel ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));

    await waitFor(() => expect(h.listFiles).toHaveBeenCalledTimes(2));
    expect(searchParams()).toEqual([undefined, 'novel']);
    // The totals cover every file, whatever the search
    expect(h.getStorageStats).toHaveBeenCalledTimes(1);
  });

  it('ignores Enter while an IME composition is active', async () => {
    render(<StorageManager />);
    await waitFor(() => expect(h.listFiles).toHaveBeenCalledTimes(1));

    const input = screen.getByPlaceholderText('Search files...');
    fireEvent.change(input, { target: { value: 'zhong' } });

    const composing = createEvent.keyDown(input, { key: 'Enter', isComposing: true });
    fireEvent(input, composing);
    expect(composing.defaultPrevented).toBe(true);

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(h.listFiles).toHaveBeenCalledTimes(1);

    const committed = createEvent.keyDown(input, { key: 'Enter' });
    fireEvent(input, committed);
    expect(committed.defaultPrevented).toBe(false);
  });

  it('keeps the search box editable while files are loading', async () => {
    let resolveList: (value: { files: never[]; totalPages: number }) => void = () => {};
    h.listFiles.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveList = resolve;
        }),
    );

    render(<StorageManager />);
    const input = screen.getByPlaceholderText('Search files...');
    expect((input as HTMLInputElement).disabled).toBe(false);

    fireEvent.change(input, { target: { value: 'keep typing' } });
    expect((input as HTMLInputElement).value).toBe('keep typing');

    resolveList({ files: [], totalPages: 1 });
    await waitFor(() => expect(h.listFiles).toHaveBeenCalledTimes(1));
  });
});

describe('StorageManager labels', () => {
  const row = (file_key: string, book_title?: string) => ({
    file_key,
    file_size: 10,
    book_hash: 'abc123',
    replica_kind: null,
    replica_id: null,
    created_at: '2026-12-15T00:00:00Z',
    updated_at: null,
    book_title,
  });

  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    h.getStorageStats.mockReset().mockResolvedValue({
      totalFiles: 2,
      totalSize: 20,
      quota: 100,
      usagePercentage: 20,
    });
  });

  // The KOReader and calibre plugins upload a book as <hash>/<hash>.<ext>.
  it('labels a book by the title the listing returns, not its file name', async () => {
    h.listFiles.mockReset().mockResolvedValue({
      files: [
        row('u1/Readest/Books/abc123/abc123.epub', 'Moby-Dick'),
        row('u1/Readest/Books/abc123/cover.png', 'Moby-Dick'),
      ],
      totalPages: 1,
    });
    render(<StorageManager />);
    await waitFor(() => expect(screen.getByText('Moby-Dick')).toBeTruthy());
    expect(screen.queryByText('abc123.epub')).toBeNull();
  });

  it('falls back to the file name when the listing has no title', async () => {
    h.listFiles.mockReset().mockResolvedValue({
      files: [row('u1/Readest/Books/abc123/abc123.epub'), row('u1/Readest/Books/abc123/cover.png')],
      totalPages: 1,
    });
    render(<StorageManager />);
    await waitFor(() => expect(screen.getByText('abc123.epub')).toBeTruthy());
  });
});

describe('StorageManager when a request fails', () => {
  const page = (name: string) => ({
    files: [
      {
        file_key: `u1/Readest/Books/${name}/${name}.epub`,
        file_size: 10,
        book_hash: name,
        replica_kind: null,
        replica_id: null,
        created_at: '2026-12-15T00:00:00Z',
        updated_at: null,
      },
    ],
    totalPages: 2,
  });
  const stats = { totalFiles: 7, totalSize: 20, quota: 100, usagePercentage: 20 };
  const deferred = <T,>() => {
    let resolve!: (value: T) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<T>((ok, fail) => {
      resolve = ok;
      reject = fail;
    });
    return { promise, resolve, reject };
  };
  const skeletons = (container: HTMLElement) => container.querySelectorAll('.skeleton').length;
  const toast = vi.fn();

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    toast.mockReset();
    eventDispatcher.on('toast', toast);
    h.listFiles.mockReset().mockResolvedValue(page('first'));
    h.getStorageStats.mockReset().mockResolvedValue(stats);
  });

  afterEach(() => {
    cleanup();
    eventDispatcher.off('toast', toast);
    vi.restoreAllMocks();
  });

  it('offers a retry that loads both the files and the usage', async () => {
    h.listFiles.mockRejectedValueOnce(new Error('timed out'));
    h.getStorageStats.mockRejectedValueOnce(new Error('timed out'));
    const { container } = render(<StorageManager />);

    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(2));
    expect(screen.getByRole('alert').textContent).toContain('Failed to load files');
    expect(skeletons(container)).toBe(0);

    fireEvent.click(screen.getAllByRole('button', { name: 'Retry' })[0]!);
    await waitFor(() => expect(screen.getByText('first.epub')).toBeTruthy());
    await waitFor(() => expect(screen.getByText('7')).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('stays quiet when a request gives up after the page was left', async () => {
    const list = deferred<never>();
    h.listFiles.mockReturnValueOnce(list.promise);
    const { unmount } = render(<StorageManager />);
    await waitFor(() => expect(h.listFiles).toHaveBeenCalledTimes(1));

    unmount();
    list.reject(new Error('timed out'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(toast).not.toHaveBeenCalled();
  });

  it('keeps the newer list when an older request gives up later', async () => {
    const older = deferred<never>();
    h.listFiles.mockReturnValueOnce(older.promise).mockResolvedValueOnce(page('second'));
    h.getStorageStats.mockRejectedValueOnce(new Error('offline'));
    render(<StorageManager />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('second.epub')).toBeTruthy());

    older.reject(new Error('timed out'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(toast).not.toHaveBeenCalled();
  });

  it('does not show the old rows for a page that failed to load', async () => {
    render(<StorageManager />);
    await waitFor(() => expect(screen.getByText('first.epub')).toBeTruthy());
    h.listFiles.mockRejectedValueOnce(new Error('timed out')).mockResolvedValue(page('second'));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));

    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(screen.getByText('Page 2 of 2')).toBeTruthy();
    expect(screen.queryByText('first.epub')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('second.epub')).toBeTruthy());
  });

  it('keeps waiting for the usage when an older request gives up', async () => {
    const older = deferred<never>();
    const newer = deferred<typeof stats>();
    h.listFiles.mockRejectedValueOnce(new Error('offline'));
    h.getStorageStats.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    render(<StorageManager />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('first.epub')).toBeTruthy());

    older.reject(new Error('timed out'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    newer.resolve(stats);
    await waitFor(() => expect(screen.getByText('7')).toBeTruthy());
  });

  it('asks for the usage again on the next list change after it failed', async () => {
    h.getStorageStats.mockRejectedValueOnce(new Error('offline'));
    render(<StorageManager />);
    await screen.findByRole('button', { name: 'Retry' });

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'file_size-desc' } });
    await waitFor(() => expect(screen.getByText('7')).toBeTruthy());
  });

  const deleteFirst = async () => {
    fireEvent.click((await screen.findByText('first.epub')).closest('tr')!.querySelector('input')!);
    fireEvent.click(screen.getByText('Delete Selected'));
    fireEvent.click(screen.getByText('Confirm'));
  };

  it('keeps the old usage and a new selection until the usage after a delete arrives', async () => {
    const newer = deferred<typeof stats>();
    h.getStorageStats.mockResolvedValueOnce(stats).mockReturnValueOnce(newer.promise);
    h.listFiles.mockResolvedValueOnce(page('first')).mockResolvedValueOnce(page('second'));
    h.purgeFiles.mockReset().mockResolvedValue({ deletedCount: 1, failedCount: 0 });
    render(<StorageManager />);
    await deleteFirst();

    const second = (await screen.findByText('second.epub')).closest('tr')!.querySelector('input')!;
    expect(screen.getByText('7')).toBeTruthy();
    await waitFor(() => expect(second.disabled).toBe(false));
    fireEvent.click(second);
    fireEvent.click(screen.getByText('Delete Selected'));

    newer.resolve({ ...stats, totalFiles: 6 });
    await waitFor(() => expect(screen.getByText('6')).toBeTruthy());
    expect(screen.getByText('1 selected')).toBeTruthy();
    expect(screen.getByText('Confirm Deletion')).toBeTruthy();
  });

  // The server can remove the files and its answer still not arrive.
  it('asks for the usage again when a delete gives up', async () => {
    h.getStorageStats
      .mockResolvedValueOnce(stats)
      .mockResolvedValueOnce({ ...stats, totalFiles: 6 });
    h.purgeFiles.mockReset().mockRejectedValue(new Error('timed out'));
    render(<StorageManager />);
    await deleteFirst();

    await waitFor(() => expect(screen.getByText('6')).toBeTruthy());
  });
});
