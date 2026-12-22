import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { makeComicBook } from 'foliate-js/comic-book.js';

import type { Book } from '@/types/book';

const loadPage = vi.hoisted(() => vi.fn<(name: string) => Promise<Blob>>());

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { loadBookConfig: async () => ({}) } }),
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/services/opds/pseStream', () => ({
  isPseStreamFileName: () => true,
  parsePseStreamFileName: (name: string) => name,
  openPseStreamBook: async () => ({
    book: await makeComicBook(
      {
        entries: ['1.svg', '2.svg'].map((filename) => ({ filename })),
        loadBlob: loadPage,
        getSize: () => 0,
        getComment: async () => null,
      },
      { name: 'Ink Harbor' },
    ),
  }),
}));

const { default: ComicPreview } = await import('@/app/library/components/ComicPreview');

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="120"/>';
const comic = { hash: 'c1', format: 'CBZ', title: 'Ink Harbor', url: 'pse://comic' } as Book;
const open = () => {
  render(<ComicPreview book={comic} onClose={vi.fn()} />);
  screen.getByText('Preview').click();
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('shows the first page of a streamed comic (#9257)', async () => {
  loadPage.mockImplementation(async () => new Blob([svg], { type: 'image/svg+xml' }));
  open();
  expect(await screen.findByText('1 / 2', undefined, { timeout: 10_000 })).toBeTruthy();
});

it('says so when the first page does not load (#9257)', async () => {
  for (const method of ['warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation(() => {});
  }
  loadPage.mockRejectedValue(new Error('server is down'));
  open();
  expect(
    await screen.findByText('Unable to open book', undefined, { timeout: 10_000 }),
  ).toBeTruthy();
  expect(screen.queryByText('Read from Here')).toBeNull();
});
