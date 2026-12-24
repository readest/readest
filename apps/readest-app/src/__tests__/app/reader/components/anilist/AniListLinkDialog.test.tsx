// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Book } from '@/types/book';
import type { SystemSettings } from '@/types/settings';

const h = vi.hoisted(() => ({ search: vi.fn(), book: undefined as unknown }));
vi.mock('@/components/Dialog', () => ({
  default: ({ children }: { children: ReactNode }) => <div role='dialog'>{children}</div>,
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, values?: Record<string, string | number>) =>
    key.replace(/{{(\w+)}}/g, (_, name) => String(values?.[name])),
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: { getAppService: async () => ({ saveSettings: async () => {} }) } }),
}));
vi.mock('@/utils/settingsSync', () => ({ broadcastGlobalSettings: vi.fn() }));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: (selector: (state: unknown) => unknown) =>
    selector({ getBookData: () => ({ book: h.book }) }),
}));
vi.mock('@/services/anilist', async (original) => ({
  ...(await original<typeof import('@/services/anilist')>()),
  AniListClient: class {
    searchManga = h.search;
  },
}));

import AniListLinkDialog from '@/app/reader/components/anilist/AniListLinkDialog';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { eventDispatcher } from '@/utils/event';

const chapter = (position: number, readingStatus?: Book['readingStatus']) =>
  ({
    hash: `h${position}`,
    format: 'CBZ',
    title: `Chapter ${position}`,
    originalFilename: `Vinland Saga c00${position}.cbz`,
    readingStatus,
    metadata: { series: 'Vinland Saga', seriesIndex: position },
  }) as unknown as Book;
const links = () => useSettingsStore.getState().settings.anilist.series;
const push = vi.fn();
const toast = vi.fn();
const onClose = vi.fn();

const open = async (library: Book[]) => {
  h.book = library[0];
  useLibraryStore.getState().setLibrary(library);
  render(<AniListLinkDialog bookKey='h1-1' onClose={onClose} />);
  await screen.findByText('Makoto Yukimura · 2005');
};

beforeEach(() => {
  h.search.mockReset().mockResolvedValue([
    { id: 30642, title: 'VINLAND SAGA', details: 'Makoto Yukimura · 2005', coverUrl: null },
    { id: 125307, title: 'Valhalla x Vinland Saga', details: '2020', coverUrl: null },
  ]);
  const other = { mediaId: 1, title: 'Other', progress: 3 };
  useSettingsStore.setState({
    settings: {
      anilist: { accessToken: 't', series: { Other: other } },
    } as unknown as SystemSettings,
  });
  eventDispatcher.on('anilist-push-progress', push);
  eventDispatcher.on('toast', toast);
});
afterEach(() => {
  cleanup();
  eventDispatcher.off('anilist-push-progress', push);
  eventDispatcher.off('toast', toast);
  vi.clearAllMocks();
});

test('says which chapter linking sends, and sends it only once a manga is picked', async () => {
  // Chapter 2 isn't on the shelf: it was opened from a file, or removed since.
  await open([chapter(1, 'finished'), { ...chapter(2, 'finished'), deletedAt: 1 }, chapter(3)]);
  expect(h.search).toHaveBeenCalledWith('Vinland Saga');
  expect(screen.getByText(/updated to chapter 2, the last one you finished/)).toBeTruthy();
  expect(push).not.toHaveBeenCalled();
  expect(links()).not.toHaveProperty('Vinland Saga');

  await act(async () => void fireEvent.click(screen.getByText('VINLAND SAGA')));
  expect(links()).toEqual({
    Other: { mediaId: 1, title: 'Other', progress: 3 },
    'Vinland Saga': { mediaId: 30642, title: 'VINLAND SAGA', progress: 0 },
  });
  expect(push.mock.calls[0]![0].detail).toEqual({ bookKey: 'h1-1' });
  expect(onClose).toHaveBeenCalled();
});

test('sends nothing yet when no chapter is finished', async () => {
  await open([chapter(1)]);
  expect(screen.getByText(/updated to each chapter you finish\./)).toBeTruthy();
  await act(async () => void fireEvent.click(screen.getByText('VINLAND SAGA')));
  expect(push).not.toHaveBeenCalled();
  expect(toast.mock.calls[0]![0].detail.message).toBe('Linked to “VINLAND SAGA”');
});

test('shows the linked manga and unlinks only this series', async () => {
  await open([chapter(1)]);
  await act(async () => void fireEvent.click(screen.getByText('VINLAND SAGA')));
  expect(screen.getByRole('button', { pressed: true }).textContent).toContain('VINLAND SAGA');
  await act(async () => void fireEvent.click(screen.getByText('Unlink')));
  expect(Object.keys(links())).toEqual(['Other']);
  expect(screen.queryByText('Currently linked')).toBeNull();
});

test('searches for another title and shows what went wrong', async () => {
  await open([chapter(1)]);
  h.search.mockRejectedValue(new Error('AniList is busy. Try again in a minute.'));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: ' ヴィンランド・サガ ' } });
  await act(async () => void fireEvent.click(screen.getByText('Search')));
  expect(h.search).toHaveBeenLastCalledWith('ヴィンランド・サガ');
  expect(screen.getByRole('alert').textContent).toContain('AniList is busy');
});
