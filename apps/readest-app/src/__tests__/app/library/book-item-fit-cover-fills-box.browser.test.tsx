import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { Book } from '@/types/book';
import BookItem from '@/app/library/components/BookItem';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/hooks/useMedianPageDurationSecs', () => ({
  useMedianPageDurationSecs: () => undefined,
}));
await import('@/styles/globals.css');

afterEach(() => cleanup());

// The box takes the cover's shape and the tile's size. An app's shelf thumbnail
// is 341px wide, and a wide tile showed it small in the box's corner.
it.each([
  ['2:3', 40, 60, false],
  ['square', 40, 40, false],
  ['wide', 80, 40, false],
  ['strip', 10, 80, false],
  ['larger than the tile', 800, 1200, false],
  ['2:3 in a masonry shelf', 40, 60, true],
])('a %s cover fills its box in a Grid (Fit) tile', async (_, width, height, masonry) => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const book = {
    hash: `cover-${width}x${height}`,
    title: 'A Book',
    author: 'Author',
    format: 'EPUB',
    coverImageUrl: canvas.toDataURL(),
    createdAt: 1,
    updatedAt: 1,
  } as Book;
  const { container } = render(
    <div style={{ width: 300 }}>
      <BookItem
        book={book}
        mode='grid'
        masonry={masonry}
        coverFit='fit'
        isSelectMode={false}
        bookSelected={false}
        transferProgress={null}
        handleBookUpload={vi.fn()}
        handleBookDownload={vi.fn()}
        showBookDetailsModal={vi.fn()}
        showTimeRemaining={false}
      />
    </div>,
  );
  const box = () => container.querySelector('.bookitem-main')!.getBoundingClientRect();
  const image = container.querySelector<HTMLImageElement>('img.cover-image')!;
  await expect.poll(() => image.naturalWidth).toBe(width);
  await expect.poll(() => box().width / box().height).toBeCloseTo(width / height, 2);

  const { width: drawnWidth, height: drawnHeight } = image.getBoundingClientRect();
  expect(drawnWidth, 'width').toBeCloseTo(box().width, 0);
  expect(drawnHeight, 'height').toBeCloseTo(box().height, 0);
});
