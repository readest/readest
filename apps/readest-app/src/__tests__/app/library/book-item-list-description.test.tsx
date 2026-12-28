import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { Book } from '@/types/book';
import BookItem from '@/app/library/components/BookItem';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (size: number) => size }));
vi.mock('@/hooks/useMedianPageDurationSecs', () => ({
  useMedianPageDurationSecs: () => undefined,
}));
vi.mock('@/components/BookCover', () => ({ default: () => null }));

const renderDescription = (description: string) => {
  const book = {
    hash: 'described',
    title: 'Described',
    author: 'Author',
    format: 'EPUB',
    createdAt: 1,
    updatedAt: 1,
    metadata: { title: 'Described', author: 'Author', language: 'en', description },
  } as Book;
  render(
    <BookItem
      book={book}
      mode='list'
      coverFit='crop'
      isSelectMode={false}
      bookSelected={false}
      transferProgress={null}
      handleBookUpload={vi.fn()}
      handleBookDownload={vi.fn()}
      showBookDetailsModal={vi.fn()}
      showTimeRemaining={false}
    />,
  );
};
afterEach(cleanup);

describe('book description in the library list view', () => {
  it('shows the letters and signs written as HTML entities', () => {
    renderDescription('<p>Don&#8217;t miss it: the story of Rock &amp; Roll.</p>');
    expect(screen.getByText('Don’t miss it: the story of Rock & Roll.')).toBeTruthy();
  });

  it('shows escaped markup as text, never as an element', () => {
    renderDescription('Before &lt;img src=x onerror=alert(1)&gt; after');
    const shown = screen.getByText('Before <img src=x onerror=alert(1)> after');
    expect(shown.childElementCount).toBe(0);
  });
});
