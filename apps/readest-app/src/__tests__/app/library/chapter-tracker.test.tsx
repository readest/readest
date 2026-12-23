// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import ChapterTracker from '@/app/library/components/ChapterTracker';
import type { Book } from '@/types/book';

const ask = vi.hoisted(() => vi.fn());
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: { ask } }) }));
vi.mock('@/components/Dialog', () => ({
  default: ({ children }: React.PropsWithChildren) => children,
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, values?: Record<string, string | number>) =>
    key.replace(/{{(\w+)}}/g, (_, name) => String(values?.[name])),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('remembers a checked series, asks before skipping an extra and forgets it on disconnect', async () => {
  const series = 'Vinland Saga';
  const chapter = (title: string, position: string): Book => ({
    title,
    author: 'Makoto Yukimura',
    hash: position,
    format: 'CBZ',
    createdAt: 1,
    updatedAt: 1,
    originalFilename: `Vinland Saga c00${position}.cbz`,
    readingStatus: position === '6' ? 'finished' : 'unread',
    metadata: {
      title,
      author: 'Makoto Yukimura',
      language: 'en',
      series,
      seriesIndex: parseFloat(position),
      belongsTo: { series: { name: series, position } },
    },
  });
  const books = [
    chapter('Vinland Saga Map', '5x1'),
    chapter('Messenger from the Battlefield', '6'),
  ];
  const updates: number[] = [];
  let pending: Promise<void> | undefined;
  vi.stubGlobal('fetch', async (_url: string, { body }: RequestInit) => {
    const { progress } = JSON.parse(String(body)).variables;
    if (progress) updates.push(progress);
    else if (pending) await pending;
    const item = { id: 12, status: 'CURRENT', progress: updates.at(-1) ?? 5 };
    return Response.json({
      data: {
        Viewer: { id: 1 },
        Media: { title: { userPreferred: series }, mediaListEntry: item },
        SaveMediaListEntry: item,
      },
    });
  });
  const open = (shelf = books) => {
    const view = render(<ChapterTracker books={shelf} edition='English' />);
    fireEvent.click(screen.getByRole('button', { name: 'Track Chapters' }));
    return view;
  };
  const view = open();
  fireEvent.change(screen.getByLabelText('Manga ID'), { target: { value: '30642' } });
  fireEvent.change(screen.getByLabelText(/Access token/), { target: { value: 'session' } });
  fireEvent.click(screen.getByText('Check reading list'));
  await screen.findByText('5 chapters on AniList');
  view.unmount();

  // A preview or preload reaching the last page is not a finished chapter.
  const reopened = open([{ ...books[1]!, progress: [23, 23], readingStatus: 'unread' }]);
  expect(screen.getByText('5 chapters on AniList')).toBeTruthy();
  expect(screen.queryByText('Update to chapter 6')).toBeNull();
  reopened.rerender(<ChapterTracker books={books.slice(1)} edition='English' />);
  const toggle = screen.getByRole('checkbox') as HTMLInputElement;
  ask.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await act(async () => void fireEvent.click(toggle));
  expect(ask).toHaveBeenCalledWith(expect.stringContaining('chapter 6'));
  expect(toggle.checked).toBe(false);
  expect(updates).toEqual([]);

  // An extra arrives during the automatic check for chapter 6.
  const check = Promise.withResolvers<void>();
  pending = check.promise;
  await act(async () => void fireEvent.click(toggle));
  expect(toggle.checked).toBe(true);
  expect(screen.getByText('Checking…')).toBeTruthy();
  reopened.rerender(<ChapterTracker books={books} edition='English' />);
  await act(async () => check.resolve());
  expect(updates).toEqual([]);
  ask.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await act(async () => void fireEvent.click(screen.getByText('Review chapter 6')));
  expect(ask).toHaveBeenCalledWith(expect.stringContaining('Vinland Saga Map'));
  expect(updates).toEqual([]);
  fireEvent.click(screen.getByText('Review chapter 6'));
  await screen.findByText('6 chapters on AniList');
  expect(updates).toEqual([6]);

  const key = 'comic-tracker:' + JSON.stringify([series, 'English']);
  const link = JSON.parse(localStorage.getItem(key)!);
  const sync = (change: { progress?: number; viewer?: number }) => {
    localStorage.setItem(key, JSON.stringify({ ...link, ...change }));
    fireEvent(window, new StorageEvent('storage', { key }));
  };
  sync({ progress: 7 });
  expect(screen.getByText('7 chapters on AniList')).toBeTruthy();
  expect(screen.queryByLabelText(/Access token/)).toBeNull();
  expect(toggle.disabled).toBe(false);
  sync({ viewer: 2 });
  expect((screen.getByLabelText(/Access token/) as HTMLInputElement).value).toBe('');
  expect(toggle.disabled).toBe(true);
  fireEvent.click(screen.getByText('Disconnect'));
  reopened.unmount();
  open();
  expect(screen.queryByText(/chapters on AniList/)).toBeNull();
  expect((screen.getByLabelText(/Access token/) as HTMLInputElement).value).toBe('');
});
