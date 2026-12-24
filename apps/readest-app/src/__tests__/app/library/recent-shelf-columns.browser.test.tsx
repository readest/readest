/**
 * The recent shelf sizes its covers with CSS breakpoints, the grid below it
 * with bookshelfColumns(). Both must give the same count at every width.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { page } from 'vitest/browser';

import type { Book } from '@/types/book';

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {}, appService: {} }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/app/library/components/BookItem', () => ({
  default: ({ book }: { book: Book }) => <div data-testid='cover'>{book.title}</div>,
}));

const { default: RecentShelf } = await import('@/app/library/components/RecentShelf');
const { bookshelfColumns } = await import('@/app/library/components/BookshelfStream');
await import('@/styles/globals.css');

const book: Book = {
  hash: 'alpha',
  format: 'EPUB',
  title: 'Alpha',
  author: 'Author',
  createdAt: 0,
  updatedAt: 0,
  downloadedAt: 1,
};

afterEach(cleanup);

describe('automatic columns in the recent shelf', () => {
  it.each([320, 350, 360, 393, 640, 768, 1280, 1536])('match the grid at %i px', async (width) => {
    await page.viewport(width, 800);
    const { getByTestId } = render(
      <RecentShelf
        books={[book]}
        coverFit='crop'
        autoColumns
        fixedColumns={6}
        handleBookUpload={() => {}}
        handleBookDownload={() => {}}
        showBookDetailsModal={() => {}}
        showTimeRemaining={false}
        isSelectMode={false}
        selectedBooks={new Set<string>()}
        toggleSelection={() => {}}
        handleSetSelectMode={() => {}}
        transferProgress={{}}
        onOpenBook={async () => true}
      />,
    );
    const columns = getComputedStyle(getByTestId('cover')).getPropertyValue('--rs-cols');
    expect(Number(columns)).toBe(bookshelfColumns(width, true, 6));
  });
});
