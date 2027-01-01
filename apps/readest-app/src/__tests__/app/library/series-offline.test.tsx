// @vitest-environment happy-dom
// The Offline sheet of a series (#9253, #9254).
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Book } from '@/types/book';
import type { SystemSettings } from '@/types/settings';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, values?: Record<string, string | number>) =>
    key.replace(/{{(\w+)}}/g, (_, name) => String(values?.[name])),
}));
vi.mock('@/components/Dialog', () => ({
  default: ({ isOpen, title, children }: React.PropsWithChildren<Record<string, unknown>>) =>
    isOpen ? <div aria-label={title as string}>{children}</div> : null,
}));
const app = {
  ask: vi.fn(async () => true),
  getBookFileSize: vi.fn(async () => 1024 * 1024),
};
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {}, appService: app }) }));
const save = vi.hoisted(() => vi.fn());
vi.mock('@/helpers/settings', () => ({ saveSysSettings: save }));

import SeriesOffline from '@/app/library/components/SeriesOffline';
import { useSettingsStore } from '@/store/settingsStore';

const book = (n: number, overrides: Partial<Book> = {}): Book => ({
  hash: `${n}`,
  format: 'CBZ',
  title: `#${n}`,
  author: '',
  createdAt: 1,
  updatedAt: 1,
  uploadedAt: 1,
  downloadedAt: 1,
  metadata: { title: '', author: '', language: 'en', series: 'Harbour', seriesIndex: n },
  ...overrides,
});
const finished = { readingStatus: 'finished' as const };
const open = async (books: Book[], onRemove = vi.fn(async () => {})) => {
  render(<SeriesOffline series='Harbour' books={books} onRemoveCopies={onRemove} />);
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Offline' })));
  return onRemove;
};

describe('SeriesOffline', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    app.ask.mockResolvedValue(true);
    useSettingsStore.setState({
      settings: { keepOffline: { Other: 5 } } as unknown as SystemSettings,
    });
  });
  afterEach(cleanup);

  it('saves how many books to keep for this series only', async () => {
    await open([book(1), book(2)]);
    const select = screen.getByRole('combobox', { name: 'Keep next unread' });
    expect((select as HTMLSelectElement).value).toBe('0');
    fireEvent.change(select, { target: { value: '3' } });
    expect(save).toHaveBeenCalledWith({}, 'keepOffline', { Other: 5, Harbour: 3 });
    fireEvent.change(select, { target: { value: '0' } });
    expect(save).toHaveBeenLastCalledWith({}, 'keepOffline', { Other: 5 });
  });

  it('removes only the finished books that can be downloaded again, once confirmed', async () => {
    const books = [
      book(1, finished),
      book(2, finished),
      book(3, { ...finished, uploadedAt: null }),
      book(4, { ...finished, downloadedAt: null }),
      book(5),
    ];
    const onRemove = await open(books);
    await waitFor(() => screen.getByText(/2 on this device/));
    expect(screen.getByText(/2 MB/)).toBeTruthy();

    app.ask.mockResolvedValue(false);
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Remove' })));
    expect(onRemove).not.toHaveBeenCalled();

    app.ask.mockResolvedValue(true);
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Remove' })));
    expect(onRemove).toHaveBeenCalledExactlyOnceWith([books[0], books[1]]);
  });

  it('has nothing to remove while no finished book is on this device', async () => {
    await open([book(1, { ...finished, downloadedAt: null }), book(2)]);
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
  });

  it.each([
    { bookOrbitSource: 'bookorbit:ebook:1:2' },
    { grimmorySource: 'grimmory:book:1' },
  ])('still removes finished books that only their own server can give again: %o', async (source) => {
    const served = book(1, { ...finished, uploadedAt: null });
    Object.assign(served.metadata!, source);
    await open([served]);
    expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Keep next unread' })).toBeNull();
  });

  it('leaves audio kept offline from a media server alone', () => {
    const audio = book(1, { ...finished, format: 'ABS', uploadedAt: null, downloadedAt: null });
    render(
      <SeriesOffline
        series='Harbour'
        books={[{ ...audio, absDownloadedAt: 1 }]}
        onRemoveCopies={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Offline' })).toBeNull();
  });

  it('is left out when no book of the series is saved anywhere else', () => {
    render(
      <SeriesOffline
        series='Harbour'
        books={[book(1, { uploadedAt: null })]}
        onRemoveCopies={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Offline' })).toBeNull();
  });
});
