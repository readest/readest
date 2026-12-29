// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Book } from '@/types/book';
import BookItem from '@/app/library/components/BookItem';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (size: number) => size }));
vi.mock('@/hooks/useMedianPageDurationSecs', () => ({ useMedianPageDurationSecs: () => null }));
vi.mock('@/components/BookCover', () => ({ default: () => null }));

const handleBookDownload = vi.fn();

const show = (downloadedAt: number | null, bookOrbitUpdate?: boolean) => {
  const book: Book = {
    hash: 'a-book',
    title: 'Dune',
    author: 'Frank Herbert',
    format: 'EPUB',
    createdAt: 1,
    updatedAt: 1,
    downloadedAt,
    metadata: {
      title: 'Dune',
      author: 'Frank Herbert',
      language: 'en',
      bookOrbitSource: 'bookorbit:ebook:42:101',
      bookOrbitUpdate,
    },
  };
  render(
    <BookItem
      book={book}
      mode='grid'
      coverFit='crop'
      isSelectMode={false}
      bookSelected={false}
      transferProgress={null}
      handleBookUpload={vi.fn()}
      handleBookDownload={handleBookDownload}
      showBookDetailsModal={vi.fn()}
      showTimeRemaining={false}
    />,
  );
  return book;
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('a BookOrbit book with a newer file on the server (#9996)', () => {
  // One for phones, on the cover, and one for wider screens, under the title.
  it('offers the update on the shelf', () => {
    const book = show(100, true);
    const buttons = screen.getAllByRole('button', { name: 'Update Book' });
    expect(buttons).toHaveLength(2);
    for (const button of buttons) {
      expect(button.title).toBe('Update Available');
      fireEvent.click(button);
      expect(handleBookDownload).toHaveBeenLastCalledWith(book, { queued: false });
    }
  });

  it('offers nothing for a copy that is up to date', () => {
    show(100);
    expect(screen.queryByRole('button', { name: /Book$/ })).toBeNull();
  });

  it('offers the download, which has the newer file, for a book without a copy here', () => {
    show(null, true);
    expect(screen.queryByRole('button', { name: 'Update Book' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Download Book' })).toHaveLength(2);
  });
});
