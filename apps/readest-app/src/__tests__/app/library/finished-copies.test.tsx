import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Book } from '@/types/book';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { getBookFileSize: async () => 1000 } }),
}));
vi.mock('@/utils/network', () => ({ isMetered: () => false }));
vi.mock('@/services/comicCopies', () => ({
  receiptKey: (book: Book) => `receipt:${book.hash}`,
  verifyCloudCopy: async () => true,
}));

import FinishedCopies from '@/app/library/components/FinishedCopies';
import { useLibraryStore } from '@/store/libraryStore';

const books = ['1', '2'].map((n) => ({
  hash: n,
  title: `Chapter ${n}`,
  format: 'CBZ',
  readingStatus: 'finished',
  uploadedAt: 1,
  downloadedAt: 1,
  updatedAt: 1,
  syncedAt: 1,
})) as Book[];

beforeEach(() => {
  useLibraryStore.setState({ getBookByHash: (hash) => books.find((b) => b.hash === hash) });
  for (const book of books) localStorage.setItem(`receipt:${book.hash}`, JSON.stringify([1, 1]));
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

const selectAll = async (removeLocal: (book: Book) => Promise<boolean>) => {
  render(<FinishedCopies books={books} removeLocal={removeLocal} />);
  fireEvent.click(screen.getByText('Review Finished Copies'));
  for (const box of await screen.findAllByRole('checkbox')) fireEvent.click(box);
  fireEvent.click(await screen.findByText(/^Remove ·/));
};

it('removes the chosen copies and closes', async () => {
  const removeLocal = vi.fn(async (_: Book) => true);
  await selectAll(removeLocal);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(removeLocal.mock.calls.map(([book]) => book.hash)).toEqual(['1', '2']);
});

it('leaves the remaining copies alone once the dialog is closed', async () => {
  let finish = (_: boolean) => {};
  const removeLocal = vi.fn((_: Book) => new Promise<boolean>((resolve) => (finish = resolve)));
  await selectAll(removeLocal);
  await waitFor(() => expect(removeLocal).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByText('Close'));
  finish(true);
  await waitFor(() => expect(localStorage.getItem('receipt:1')).toBeNull());
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(removeLocal).toHaveBeenCalledTimes(1);
});
